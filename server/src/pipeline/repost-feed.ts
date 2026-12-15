// Re-post watch from the indexers' own "newest releases" feed.
//
// Why (15 Dec 2026): a taken-down title (Clayface, Street Fighter, Dune: Part Two) is searched again every 6 h for 30 days (search-ladder.ts
// TAKEDOWN_WATCH_GAP). A re-post usually lands on NZBgeek first, so it could sit unseen for up to 6 h, and the arrs' own RSS sync is off on
// purpose (rssSyncInterval 0: the app owns every search). NZBgeek's feed of the 100 newest films covers ~3 h and the 100 newest episodes
// ~70 min (measured 15 Dec 05:01Z), so one feed page every 10-30 min sees every new listing for a fraction of one search per hour.
//
// What it does: only while at least one title is watched for a re-post, reads each usenet indexer's newest-releases feed through Prowlarr
// (/{id}/api?t=search&cat=2000|5000, one page of 100, more pages only when the gap since the last read is larger than a page), keeps the
// listings it has not seen yet, and matches them against the watched titles with the same title rules as every search (matchReleaseTitles).
// A match starts the normal vetted search for that title right away (the caller's onMatch): no copy is grabbed from the feed itself, so the
// usual triage, ranking, language and quality rules all still apply. Each page read is paid from its own slice of the shared indexer budget
// ('repost', INDEXER_CAP_REPOST). REPOST_FEED=off disables it.
import { envNumber } from '../envparse';
import { matchReleaseTitles } from '../usenet/spotnet';
import type { HedgeQuery } from './hedged-search';

export interface RepostFeedConfig {
  enabled: boolean;
  /** shortest / longest gap between two reads of one indexer's feed */
  minGapMs: number;
  maxGapMs: number;
  /** most pages (100 listings each) read per feed per round */
  pages: number;
  tickMs: number;
}

export function repostFeedConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RepostFeedConfig {
  return {
    enabled: (env.REPOST_FEED ?? 'on').toLowerCase() !== 'off',
    minGapMs: Math.min(86_400, Math.max(60, envNumber(env.REPOST_FEED_MIN_SEC, 600))) * 1000,
    maxGapMs: Math.min(86_400, Math.max(60, envNumber(env.REPOST_FEED_MAX_SEC, 1800))) * 1000,
    pages: Math.min(10, Math.max(1, Math.floor(envNumber(env.REPOST_FEED_PAGES, 3)))),
    tickMs: 60_000,
  };
}

export interface FeedRow {
  title: string;
  guid: string;
  /** publish time, ms */
  at: number;
  indexer: string;
}

export interface WatchItem {
  key: string;
  kind: 'movie' | 'tv';
  q: HedgeQuery;
  /** listings published before this were already seen by the title's last search */
  since: number;
}

export interface RepostFeedDeps {
  prowlarr: { url: string; apiKey: string };
  fetchImpl?: typeof fetch;
  indexers: () => Promise<{ id: number; name: string }[]>;
  /** the budget allows one more feed page */
  take?: () => boolean;
  watched: () => WatchItem[];
  onMatch: (item: WatchItem, rows: FeedRow[]) => void;
  now?: () => number;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s: string): string =>
  s
    .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] ?? m))
    .trim();

/** a newznab feed page: its listings (title, guid, publish time), or an error the indexer answered with */
export function parseFeed(xml: string, indexer: string): { rows: FeedRow[]; error?: string } {
  const err = /<error\b([^>]*)>/i.exec(xml);
  if (err) {
    const code = /\bcode="(\d+)"/i.exec(err[1])?.[1] ?? '?';
    const desc = /\bdescription="([^"]*)"/i.exec(err[1])?.[1] ?? '';
    return { rows: [], error: `${code} ${unxml(desc)}`.trim() };
  }
  const rows: FeedRow[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const body = m[1];
    const title = unxml(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '');
    const guid = unxml(/<guid\b[^>]*>([\s\S]*?)<\/guid>/i.exec(body)?.[1] ?? '') || unxml(/<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(body)?.[1] ?? '');
    const at = Date.parse(unxml(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i.exec(body)?.[1] ?? ''));
    if (title && guid && Number.isFinite(at)) rows.push({ title, guid, at, indexer });
  }
  return { rows };
}

interface FeedState {
  newest: number;
  guids: Set<string>;
  next: number;
}

export class RepostFeed {
  private st = new Map<string, FeedState>();
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  counters = { rounds: 0, pages: 0, listings: 0, matches: 0, errors: 0, budget: 0 };
  private now: () => number;

  constructor(readonly cfg: RepostFeedConfig, private d: RepostFeedDeps) {
    this.now = d.now ?? Date.now;
  }

  start(): void {
    if (!this.cfg.enabled || this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.cfg.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** one round: every feed that is due, for the kinds being watched (nothing watched = no request at all) */
  async tick(): Promise<void> {
    if (this.busy) return;
    const watched = this.d.watched();
    if (!watched.length) return;
    this.busy = true;
    try {
      this.counters.rounds++;
      const kinds = new Set(watched.map((w) => w.kind));
      const list = await this.d.indexers().catch(() => []);
      for (const ix of list) {
        for (const kind of kinds) {
          const k = `${ix.id}:${kind}`;
          const s = this.st.get(k);
          if (s && this.now() < s.next) continue;
          const fresh = await this.read(ix, kind, s);
          if (!fresh.length) continue;
          for (const w of watched) {
            if (w.kind !== kind) continue;
            // a listing published a little before the last search may not have been indexed yet then: 15 min of overlap
            const hits = matchReleaseTitles(w.q, fresh.filter((r) => r.at > w.since - 15 * 60_000));
            if (!hits.length) continue;
            this.counters.matches++;
            try { this.d.onMatch(w, hits); } catch { /* the caller logs */ }
          }
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** the listings of one feed not seen before (pages until the last read is reached); schedules the next read */
  private async read(ix: { id: number; name: string }, kind: 'movie' | 'tv', s: FeedState | undefined): Promise<FeedRow[]> {
    const cat = kind === 'movie' ? '2000' : '5000';
    const got: FeedRow[] = [];
    let firstSpan = 0;
    let failed = false;
    for (let page = 0; page < this.cfg.pages; page++) {
      if (this.d.take && !this.d.take()) { this.counters.budget++; break; }
      const p = new URLSearchParams({ t: 'search', cat, limit: '100', offset: String(page * 100), extended: '1', apikey: this.d.prowlarr.apiKey });
      let rows: FeedRow[];
      try {
        const r = await (this.d.fetchImpl ?? fetch)(`${this.d.prowlarr.url}/${ix.id}/api?${p}`, { headers: { accept: 'application/rss+xml, application/xml' }, signal: AbortSignal.timeout(20_000) });
        const body = await r.text();
        const f = parseFeed(body, ix.name);
        if (!r.ok || f.error) throw new Error(f.error ?? `HTTP ${r.status}`);
        rows = f.rows;
      } catch (e) {
        this.counters.errors++;
        this.d.log?.('repost feed read failed', { indexer: ix.name, kind, err: e instanceof Error ? e.message : String(e) });
        failed = true;
        break;
      }
      this.counters.pages++;
      if (page === 0 && rows.length > 1) firstSpan = Math.max(...rows.map((x) => x.at)) - Math.min(...rows.map((x) => x.at));
      got.push(...rows);
      // stop at the last read (a known listing, or nothing newer than it) or at the feed's end
      if (!s || rows.length < 100 || rows.some((x) => s.guids.has(x.guid) || x.at <= s.newest)) break;
    }
    const now = this.now();
    // read again before the feed can scroll past a page: half the time one page covered, within the min/max gap
    const gap = failed && !got.length ? this.cfg.maxGapMs : Math.min(this.cfg.maxGapMs, Math.max(this.cfg.minGapMs, firstSpan ? firstSpan / 2 : this.cfg.maxGapMs));
    const fresh = got.filter((x) => !s?.guids.has(x.guid));
    const guids = new Set([...(s?.guids ?? []), ...got.map((x) => x.guid)]);
    // keep only the newest ~1,000 guids
    if (guids.size > 1000) for (const g of [...guids].slice(0, guids.size - 1000)) guids.delete(g);
    this.st.set(`${ix.id}:${kind}`, { newest: Math.max(s?.newest ?? 0, ...got.map((x) => x.at)), guids, next: now + gap });
    this.counters.listings += fresh.length;
    return fresh;
  }

  summary(): Record<string, unknown> {
    return { ...this.counters, feeds: [...this.st.entries()].map(([k, v]) => ({ feed: k, nextInSec: Math.max(0, Math.round((v.next - this.now()) / 1000)) })) };
  }
}
