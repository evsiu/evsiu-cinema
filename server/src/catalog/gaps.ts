// Settings > Can't get: every title that was looked for and had no usable copy, why, and who else might have it.
//
// The app shows the whole TMDB catalogue (Edison, 11 Dec 2026). Some of it cannot be fetched. This book keeps those titles honest:
//
//   where from  tried    a person pressed Play / Get and the search ended "not found" (release-prefilter.ts notFoundOutcome)
//               sampled  Settings > Stats' random sample asked an indexer and nothing matched (reach.ts)
//   cause       indexer  no indexer we use lists a copy (a better / second indexer is what would help)
//               provider copies are listed, every good one is gone from the Usenet provider (DMCA takedown: a provider on another
//                        backbone is what would help)
//               lq-only  the only copies left are from groups on the low-quality list, which are never fetched (Edison, 12 Dec 2026)
//   elsewhere   for an indexer gap: a public Usenet search engine (binsearch, free, no account) is asked whether the title was posted at
//               all. Posted + complete there = an indexer that lists it would fill the gap; nothing there = nobody has posted it in the
//               open (obfuscated posts are invisible to it, so this is a hint, never proof).
//   re-check    every entry is searched again (search + NZB triage on the provider, nothing is ever grabbed) on a schedule: a tried title
//               every 6 h for its first week then daily, a sampled one weekly. When the enabled indexers or the provider change, every
//               entry is due at once (spread over the day's allowance), so the list flips to "available now" as soon as something new
//               can supply it. Paid from its own slice of the shared indexer budget (INDEXER_CAP_GAPS, lowest priority, yields to people).
//   roll-up     counts per cause and one sentence: which kind of source (indexer or provider) would fill the most gaps.
// Nothing here downloads, grabs, signs up or pays for anything.
import type { CantGet, CantGetCause, CantGetEntry } from '../../../shared/types';
import { releaseMatches } from './findable';

export type GapKind = 'movie' | 'show' | 'episode';

/** what a re-check searches by (hedged-search.ts HedgeQuery fields) */
export interface GapQuery {
  kind: 'movie' | 'tv';
  tmdbId?: number;
  tvdbId?: number;
  imdbId?: string;
  season?: number;
  episode?: number;
  title?: string;
  year?: number;
  alt?: string[];
  names?: string[];
  byName?: boolean;
}

export interface GapRecord {
  key: string;
  kind: GapKind;
  title: string;
  year?: number;
  tmdbId?: number;
  origin: 'tried' | 'sampled';
  cause: CantGetCause | 'checking';
  detail?: string;
  q: GapQuery;
  since: number;
  checkedAt?: number;
  /** when the next re-check is due */
  dueAt: number;
  checks: number;
  /** the sources signature this entry was last checked against */
  sig?: string;
  /** became available (kept a while so the list can say so) */
  availableAt?: number;
  elsewhere?: { at: number; posts: number; complete: number; sample?: string; source: string };
}

export type ProbeAnswer = { result: 'available'; detail?: string } | { result: CantGetCause; detail?: string };

export interface GapDeps {
  /** search + triage, nothing grabbed. undefined = could not ask now (budget, indexers down, provider trouble): asked again later */
  probe(r: GapRecord): Promise<ProbeAnswer | undefined>;
  /** a public Usenet search engine: posts of this title (undefined = could not ask) */
  elsewhere?(r: GapRecord): Promise<GapRecord['elsewhere'] | undefined>;
  /** the enabled indexers and the provider(s), by name: a change re-checks everything */
  sources(): Promise<{ indexers: string[]; providers: string[] } | undefined>;
  store: { load(): { key: string; value: string; at: number }[]; save(key: string, value: string, at: number): void; remove?(key: string): void };
  now?: () => number;
  log?: (m: string, d?: unknown) => void;
}

const H = 3_600_000;
const DAY = 24 * H;
/** a tried title: re-checked every 6 h for a week (re-posts come within days), then daily */
const TRIED_GAP = 6 * H;
const TRIED_FAST_MS = 7 * DAY;
const SAMPLED_GAP = 7 * DAY;
/** the public search engine is asked about one entry at most weekly */
const ELSEWHERE_GAP = 7 * DAY;
/** "available now" stays on the list this long, then the entry is dropped */
const AVAILABLE_KEEP = 14 * DAY;
/** a sampled entry nobody tried is forgotten after this (the sample itself keeps 120 days) */
const SAMPLED_KEEP = 120 * DAY;
const MAX_ENTRIES = 600;
const MAX_SAMPLED = 400;

export const sourcesSig = (s: { indexers: string[]; providers: string[] }): string => [...s.indexers].map((x) => x.toLowerCase()).sort().join(',') + '|' + [...s.providers].map((x) => x.toLowerCase()).sort().join(',');

export class GapBook {
  private m = new Map<string, GapRecord>();
  private sig: { at: number; value: string; sources: { indexers: string[]; providers: string[] } } | null = null;
  private changedAt: number | undefined;
  private busy = false;
  private readonly now: () => number;

  constructor(private d: GapDeps) {
    this.now = d.now ?? Date.now;
    for (const r of d.store.load()) {
      try {
        if (r.key === '~sig') {
          const v = JSON.parse(r.value) as { value: string; sources: { indexers: string[]; providers: string[] }; changedAt?: number };
          this.sig = { at: r.at, value: v.value, sources: v.sources };
          this.changedAt = v.changedAt;
          continue;
        }
        const v = JSON.parse(r.value) as GapRecord;
        if (v?.key && !this.expired(v)) this.m.set(v.key, v);
      } catch { /* a damaged row is forgotten */ }
    }
  }

  private expired(r: GapRecord): boolean {
    const t = this.now();
    if (r.availableAt) return t - r.availableAt > AVAILABLE_KEEP;
    return r.origin === 'sampled' && t - r.since > SAMPLED_KEEP;
  }

  private save(r: GapRecord): void {
    try { this.d.store.save(r.key, JSON.stringify(r), this.now()); } catch { /* best effort */ }
  }
  private drop(key: string): void {
    this.m.delete(key);
    try { this.d.store.remove?.(key); } catch { /* best effort */ }
  }

  private nextGap(r: GapRecord): number {
    if (r.origin === 'tried') return this.now() - r.since < TRIED_FAST_MS ? TRIED_GAP : DAY;
    return SAMPLED_GAP;
  }

  /** a title could not be got. A person's try outranks a sample; a known cause is kept until a re-check says otherwise */
  note(x: { key: string; kind: GapKind; title: string; year?: number; tmdbId?: number; origin: 'tried' | 'sampled'; cause?: CantGetCause; detail?: string; q: GapQuery }): GapRecord {
    const t = this.now();
    const prev = this.m.get(x.key);
    const r: GapRecord = prev && !prev.availableAt
      ? { ...prev, origin: prev.origin === 'tried' || x.origin === 'tried' ? 'tried' : 'sampled', title: x.title || prev.title, q: { ...prev.q, ...x.q } }
      : { key: x.key, kind: x.kind, title: x.title, year: x.year, tmdbId: x.tmdbId, origin: x.origin, cause: 'checking', q: x.q, since: t, dueAt: t, checks: 0 };
    if (x.cause) {
      r.cause = x.cause;
      r.detail = x.detail;
      r.checkedAt = t;
      r.sig = this.sig?.value;
      r.dueAt = t + this.nextGap(r);
    }
    this.m.set(r.key, r);
    this.save(r);
    this.trim();
    return r;
  }

  /** the title was fetched or turned out to be findable: it leaves the list (shown as "available now" for a while if it was on it) */
  found(key: string): void {
    const r = this.m.get(key);
    if (!r || r.availableAt) return;
    if (r.cause === 'checking' && r.origin === 'sampled') return this.drop(key);
    r.availableAt = this.now();
    r.detail = undefined;
    this.save(r);
  }

  has(key: string): boolean {
    const r = this.m.get(key);
    return !!r && !r.availableAt;
  }

  private trim(): void {
    if (this.m.size <= MAX_ENTRIES) {
      const sampled = [...this.m.values()].filter((r) => r.origin === 'sampled');
      if (sampled.length <= MAX_SAMPLED) return;
    }
    // oldest sampled entries go first, then the oldest "available now"
    const order = [...this.m.values()].sort((a, b) => Number(!!b.availableAt) - Number(!!a.availableAt) || Number(a.origin === 'tried') - Number(b.origin === 'tried') || a.since - b.since);
    while (this.m.size > MAX_ENTRIES || [...this.m.values()].filter((r) => r.origin === 'sampled').length > MAX_SAMPLED) {
      const v = order.shift();
      if (!v) break;
      if (v.origin === 'tried' && !v.availableAt && this.m.size <= MAX_ENTRIES) break;
      this.drop(v.key);
    }
  }

  /** read the sources; a change makes every open entry due now. Asked at most every 10 minutes */
  async refreshSources(force = false): Promise<void> {
    if (!force && this.sig && this.now() - this.sig.at < 10 * 60_000) return;
    const s = await this.d.sources().catch(() => undefined);
    if (!s) return;
    const value = sourcesSig(s);
    const changed = !!this.sig && this.sig.value !== value;
    if (changed) {
      this.changedAt = this.now();
      for (const r of this.m.values()) if (!r.availableAt) { r.dueAt = this.now(); this.save(r); }
      this.d.log?.('cant-get sources changed', { was: this.sig?.sources, now: s, open: this.open().length });
    }
    this.sig = { at: this.now(), value, sources: s };
    try { this.d.store.save('~sig', JSON.stringify({ value, sources: s, changedAt: this.changedAt }), this.now()); } catch { /* best effort */ }
  }

  private open(): GapRecord[] {
    return [...this.m.values()].filter((r) => !r.availableAt);
  }

  /** the entry to check next: due, a person's try first, then the longest waiting */
  private next(): GapRecord | undefined {
    const t = this.now();
    return this.open().filter((r) => r.dueAt <= t).sort((a, b) => Number(b.origin === 'tried') - Number(a.origin === 'tried') || Number(b.cause === 'checking') - Number(a.cause === 'checking') || a.dueAt - b.dueAt)[0];
  }

  /** one re-check (called on a timer). 'checked' | 'idle' (nothing due) | 'skipped' (could not ask now) */
  async step(): Promise<'checked' | 'idle' | 'skipped'> {
    if (this.busy) return 'idle';
    this.busy = true;
    try {
      await this.refreshSources();
      for (const r of [...this.m.values()]) if (this.expired(r)) this.drop(r.key);
      const r = this.next();
      if (!r) return this.stepElsewhere();
      const a = await this.d.probe(r).catch((e) => { this.d.log?.('cant-get probe failed', String(e)); return undefined; });
      if (!a) {
        // could not ask now: try another entry first (a short back-off, not a verdict)
        r.dueAt = this.now() + 30 * 60_000;
        this.save(r);
        return 'skipped';
      }
      r.checks++;
      r.checkedAt = this.now();
      r.sig = this.sig?.value;
      if (a.result === 'available') {
        r.availableAt = this.now();
        r.detail = a.detail;
        this.d.log?.('cant-get available now', { key: r.key, title: r.title, detail: a.detail });
      } else {
        if (r.cause !== a.result) r.elsewhere = undefined; // a new cause: the outside check is asked again
        r.cause = a.result;
        r.detail = a.detail;
        r.dueAt = this.now() + this.nextGap(r);
      }
      this.save(r);
      return 'checked';
    } finally {
      this.busy = false;
    }
  }

  /** with nothing due: ask the public search engine about one indexer gap it has not been asked about lately */
  private async stepElsewhere(): Promise<'checked' | 'idle' | 'skipped'> {
    if (!this.d.elsewhere) return 'idle';
    const t = this.now();
    const r = this.open().filter((x) => x.cause === 'indexer' && (!x.elsewhere || t - x.elsewhere.at > ELSEWHERE_GAP)).sort((a, b) => Number(b.origin === 'tried') - Number(a.origin === 'tried') || (a.elsewhere?.at ?? 0) - (b.elsewhere?.at ?? 0))[0];
    if (!r) return 'idle';
    const e = await this.d.elsewhere(r).catch(() => undefined);
    if (!e) return 'skipped';
    r.elsewhere = { ...e, at: this.now() };
    this.save(r);
    return 'checked';
  }

  /** delay before the next step: quick while entries are due (one a minute at most), else every 20 minutes */
  nextDelayMs(): number {
    const t = this.now();
    return this.open().some((r) => r.dueAt <= t) ? 60_000 : 20 * 60_000;
  }

  /** the Settings view (from memory: never asks anything) */
  view(limit = 200): CantGet {
    const t = this.now();
    const all = [...this.m.values()].filter((r) => !this.expired(r));
    const open = all.filter((r) => !r.availableAt && r.cause !== 'checking');
    const count = (c: CantGetCause) => open.filter((r) => r.cause === c).length;
    const counts = { indexer: count('indexer'), provider: count('provider'), lqOnly: count('lq-only'), checking: all.filter((r) => !r.availableAt && r.cause === 'checking').length, availableNow: all.filter((r) => r.availableAt).length };
    const postedElsewhere = open.filter((r) => r.cause === 'indexer' && (r.elsewhere?.complete ?? 0) > 0).length;
    const entry = (r: GapRecord): CantGetEntry => ({
      key: r.key,
      kind: r.kind,
      title: r.title,
      ...(r.year ? { year: r.year } : {}),
      ...(r.tmdbId ? { tmdbId: r.tmdbId } : {}),
      origin: r.origin,
      status: r.availableAt ? 'available' : r.cause === 'checking' ? 'checking' : r.cause,
      ...(r.detail ? { detail: r.detail } : {}),
      since: new Date(r.since).toISOString(),
      ...(r.checkedAt ? { checkedAt: new Date(r.checkedAt).toISOString() } : {}),
      ...(r.availableAt ? { availableAt: new Date(r.availableAt).toISOString() } : {}),
      ...(r.elsewhere ? { elsewhere: { posts: r.elsewhere.posts, complete: r.elsewhere.complete, source: r.elsewhere.source, ...(r.elsewhere.sample ? { sample: r.elsewhere.sample } : {}) } } : {}),
    });
    const order = (r: GapRecord) => (r.availableAt ? 0 : r.origin === 'tried' ? 1 : 2);
    const entries = all.sort((a, b) => order(a) - order(b) || (b.availableAt ?? b.checkedAt ?? b.since) - (a.availableAt ?? a.checkedAt ?? a.since)).slice(0, limit).map(entry);
    return {
      at: new Date(t).toISOString(),
      counts,
      postedElsewhere,
      recommendation: recommend(counts, postedElsewhere),
      sources: this.sig?.sources ?? null,
      ...(this.changedAt ? { sourcesChangedAt: new Date(this.changedAt).toISOString() } : {}),
      entries,
    };
  }
}

/** one plain sentence: what would fill the most gaps (never a time estimate, never a price we have not checked) */
export function recommend(c: CantGet['counts'], postedElsewhere: number): CantGet['recommendation'] {
  if (!c.indexer && !c.provider && !c.lqOnly) return { pick: 'none', text: c.checking ? 'Still checking.' : 'Nothing missing right now.' };
  // an indexer gap with a complete post in the open is a gap an indexer would certainly fill; one with no trace may need both
  const indexerSure = postedElsewhere;
  const providerUpTo = c.provider;
  if (indexerSure >= providerUpTo && indexerSure > 0)
    return { pick: 'indexer', text: `Another indexer would fill the most: ${indexerSure} ${indexerSure === 1 ? 'title is' : 'titles are'} posted to Usenet but not listed by ours.` };
  if (providerUpTo > 0 && providerUpTo >= c.indexer)
    return { pick: 'provider', text: `A second Usenet provider on a different backbone would fill the most: up to ${providerUpTo} ${providerUpTo === 1 ? 'title was' : 'titles were'} taken down on ours. Providers cost money; none was checked.` };
  if (c.indexer > 0) return { pick: 'indexer', text: `Another indexer would fill the most: ours list no copy of ${c.indexer} ${c.indexer === 1 ? 'title' : 'titles'}.` };
  return { pick: 'none', text: 'Only copies from low-quality groups exist for these. Nothing to add.' };
}

// ------------------------------------------------------------------ a public Usenet search engine (binsearch.info: free, no account)

const unescape = (s: string): string => s.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#160;|&nbsp;/g, ' ').trim();

/** the result rows of a binsearch search page: subject, size in bytes, complete or not */
export function parseBinsearch(html: string): { subject: string; bytes?: number; complete: boolean }[] {
  const out: { subject: string; bytes?: number; complete: boolean }[] = [];
  for (const row of html.split(/<tr\b/i).slice(1)) {
    const a = /href="\/details\/[^"]+"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    if (!a) continue;
    const subject = unescape(a[1]!);
    if (!subject) continue;
    const sz = />\s*([\d.]+)\s*(GB|MB|KB)\s*</i.exec(row);
    const bytes = sz ? Math.round(Number(sz[1]) * (sz[2]!.toUpperCase() === 'GB' ? 1024 ** 3 : sz[2]!.toUpperCase() === 'MB' ? 1024 ** 2 : 1024)) : undefined;
    const complete = /\bcomplete\b/.test(row.replace(/incomplete/gi, '')) && !/\bincomplete\b/i.test(row);
    out.push({ subject, ...(bytes ? { bytes } : {}), complete });
  }
  return out;
}

/** video-sized posts that belong to this title (a film: title + year; a show: the name and, for an episode, its SxxEyy) */
export function matchPosts(rows: ReturnType<typeof parseBinsearch>, r: Pick<GapRecord, 'kind' | 'title' | 'year' | 'q'>): ReturnType<typeof parseBinsearch> {
  const names = [r.title, ...(r.q.alt ?? []), ...(r.q.names ?? [])].filter(Boolean);
  const tag = r.kind === 'episode' && r.q.season !== undefined && r.q.episode !== undefined ? `s${String(r.q.season).padStart(2, '0')}e${String(r.q.episode).padStart(2, '0')}` : '';
  return rows.filter((p) => {
    if (p.bytes !== undefined && p.bytes < 150 * 1024 ** 2) return false; // samples, nfo, subtitles, books
    if (/\.(pdf|cb[rz]|epub|mobi|mp3|flac)\b/i.test(p.subject)) return false;
    if (tag && !p.subject.toLowerCase().replace(/[^a-z0-9]/g, '').includes(tag)) return false;
    return names.some((n) => releaseMatches(p.subject, n, r.kind === 'movie' ? r.year : undefined, r.kind === 'movie' ? 'movie' : 'show'));
  });
}

export function binsearchQuery(r: Pick<GapRecord, 'kind' | 'title' | 'year' | 'q'>): string {
  const base = r.title.replace(/['’`]/g, '').replace(/[^\p{L}\p{N}\s-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (r.kind === 'movie') return r.year ? `${base} ${r.year}` : base;
  if (r.kind === 'episode' && r.q.season !== undefined && r.q.episode !== undefined) return `${base} S${String(r.q.season).padStart(2, '0')}E${String(r.q.episode).padStart(2, '0')}`;
  return base;
}

/** ask binsearch (one page, 15 s). undefined when it can't be asked */
export async function binsearchLookup(r: GapRecord, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<GapRecord['elsewhere'] | undefined> {
  const url = `https://www.binsearch.info/search?q=${encodeURIComponent(binsearchQuery(r))}`;
  try {
    const res = await fetchImpl(url, { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36', accept: 'text/html' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const posts = matchPosts(parseBinsearch(await res.text()), r);
    const best = posts.find((p) => p.complete) ?? posts[0];
    return { at: now(), posts: posts.length, complete: posts.filter((p) => p.complete).length, source: 'binsearch', ...(best ? { sample: best.subject.replace(/^\[\d+\/\d+\]\s*-\s*/, '').slice(0, 120) } : {}) };
  } catch {
    return undefined;
  }
}
