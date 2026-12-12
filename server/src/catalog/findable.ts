// Round 19 · "available" means FINDABLE, not "on the NAS". A title is shown on the streaming surfaces (Home, brand, service,
// collection and genre rows) when it is on the NAS or when an indexer can actually supply it — asked through Prowlarr's
// search (GET /api/v3 is Radarr's; Prowlarr is /api/v1/search?query=…&type=movie|tvsearch&categories=2000|5000).
// Results are cached (found: 24 h, nothing found: 3 h, indexers failing: not cached) and asked at most `concurrency` at a time.
// When Prowlarr isn't configured or can't be reached the answer is "unknown" and the title is shown (never hide on a failure).
import type { TitleSummary } from '../../../shared/types';
import { sharedIndexerBudget, type SharedIndexerBudget } from '../pipeline/indexer-budget';

export interface ProwlarrEndpoint {
  url: string;
  apiKey: string;
}
type Fetch = typeof fetch;
interface Hit {
  title?: string;
  indexer?: string;
}

// apostrophes vanish ("A Bug's Life" is released as "A.Bugs.Life"), everything else punctuation becomes a space
const norm = (s: string) => s.toLowerCase().replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** what an indexer's search is given: no commas / periods / colons ("Monsters, Inc." finds nothing on a usenet index, "Monsters Inc" finds 90 releases) */
export const searchName = (title: string): string => title.replace(/['’`]/g, '').replace(/[^\p{L}\p{N}&\s-]+/gu, ' ').replace(/\s+/g, ' ').trim() || title;

/**
 * can an indexer's text search find this title at all? Newznab drops words under 2-3 characters, so "9-1-1" or "24" reaches
 * NZBgeek as an empty query and comes back as the newest uploads: "nothing matched" would then hide a show every indexer has
 * (9-1-1 was hidden from its own search, 10 Dec). Such a title is never judged by a text search: unknown, so shown.
 */
export const textSearchable = (title: string): boolean => norm(title).split(' ').some((w) => w.length >= 3 || /[a-z]{2}/.test(w));

/** does a release name belong to this title (and year, for films)? */
export function releaseMatches(release: string, title: string, year: number | undefined, kind: 'movie' | 'show'): boolean {
  const r = ` ${norm(release)} `;
  const t = norm(title);
  if (!t) return false;
  // a long title also matches with its spaces run together or dropped ("WALL·E" / "WALLE", "Spider-Man" / "SpiderMan")
  const squeezed = t.replace(/ /g, '');
  if (!r.includes(` ${t} `) && !(squeezed.length >= 5 && r.replace(/ /g, '').includes(squeezed))) return false;
  if (kind === 'movie' && year && !r.includes(` ${year} `) && !r.includes(` ${year - 1} `) && !r.includes(` ${year + 1} `)) return false;
  return true;
}

/** where answers survive a restart (the state DB's kv_cache) */
export interface FindableStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}

// "found" barely changes (3 days); "nobody has it" is re-asked every 6 hours so new releases show up
const FOUND_MS = 3 * 86_400_000;
const MISSING_MS = 6 * 3_600_000;
/** a title released this recently may not have a web release yet */
const RECENT_MS = 75 * 86_400_000;
/** public, quota-free indexers first: availability checks must never burn a paid indexer's API limit (NZBgeek, NZBFinder…) */
const PREFERRED = /pirate ?bay|knaben|iptorrents|torrentdownload|torrentscsv|limetorrents|1337x|eztv|yts/i;
const envNum = (k: string, d: number) => (Number(process.env[k]) > 0 ? Number(process.env[k]) : d);

export class Findable {
  private cache = new Map<string, { at: number; ok: boolean }>();
  private indexers: { at: number; enabled: number; ask: number[]; known: boolean } | undefined;
  /** every search is paid from the shared indexer budget (indexer-budget.ts): findable is its lowest priority, keeps 30 % in reserve and yields to anything a person is waiting for */
  private budget: SharedIndexerBudget;
  private inflight = new Map<string, Promise<boolean | undefined>>();
  private active = 0;
  private waiting: (() => void)[] = [];
  /** the only enabled indexers are Usenet ones (a paid API quota, one request queue shared with Radarr/Sonarr's real searches) */
  private usenetOnly = false;
  /** no availability queries before this time: a title is being fetched right now and its search must not queue behind ours */
  private holdUntil = 0;
  private lastAsk = 0;
  private turn: Promise<void> = Promise.resolve();
  private queued = 0;
  /** titles known to be NOT RELEASED yet (Radarr isAvailable=false, via the wanted list): key → until. No indexer can have them: never asked, never cached "unavailable", always shown */
  private unreleased = new Map<string, number>();

  constructor(private cfg: ProwlarrEndpoint | undefined, private fetchImpl: Fetch = fetch, private concurrency = 8, private now: () => number = Date.now, private store?: FindableStore, budget?: SharedIndexerBudget) {
    this.budget = budget ?? sharedIndexerBudget();
    for (const r of store?.load() ?? []) {
      // spends recorded by older versions in this store still count against today's shared budget (once: seeded by key)
      if (r.key.startsWith('~spent:')) this.budget.seed(r.key, 'findable', r.at);
      else if (this.now() - r.at < (r.value === '1' ? FOUND_MS : MISSING_MS)) this.cache.set(r.key, { at: r.at, ok: r.value === '1' });
    }
  }

  /**
   * Which indexers Prowlarr has enabled right now (≤ 60 s old) and the few this check asks: torrent indexers that aren't
   * auto-disabled, the public quota-free ones first, at most FINDABLE_INDEXERS (default 3). Usenet indexers are asked
   * only when there is no torrent indexer at all. undefined when Prowlarr can't be asked.
   */
  private async enabledIndexers(): Promise<number | undefined> {
    if (this.indexers && this.now() - this.indexers.at < 60_000) return this.indexers.enabled;
    try {
      const h = { headers: { 'X-Api-Key': this.cfg!.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(8000) };
      const r = await this.fetchImpl(`${this.cfg!.url}/api/v1/indexer`, h);
      if (!r.ok) return undefined;
      const list = (await r.json()) as { id?: number; name?: string; enable?: boolean; protocol?: string; priority?: number }[];
      if (!Array.isArray(list)) return undefined;
      const on = list.filter((i) => i.enable !== false);
      const down = new Set<number>();
      try {
        const st = await this.fetchImpl(`${this.cfg!.url}/api/v1/indexerstatus`, { ...h, signal: AbortSignal.timeout(5000) });
        const rows = st.ok ? ((await st.json()) as { indexerId?: number; disabledTill?: string }[]) : [];
        for (const x of Array.isArray(rows) ? rows : []) if (typeof x.indexerId === 'number' && x.disabledTill && Date.parse(x.disabledTill) > this.now()) down.add(x.indexerId);
      } catch { /* status unknown: ask anyway */ }
      const usable = on.filter((i) => typeof i.id === 'number' && !down.has(i.id));
      // torrent (public, quota-free) indexers only. With none, a Usenet indexer is asked ONLY under the shared budget's limits and only
      // unless FINDABLE_USENET=off (a paid API key: NZBgeek was disabled after 2044 searches in 8 hours)
      const pool = usable.some((i) => i.protocol === 'torrent') ? usable.filter((i) => i.protocol === 'torrent') : (process.env.FINDABLE_USENET ?? 'on').toLowerCase() === 'off' ? [] : usable;
      this.usenetOnly = pool.length > 0 && pool.every((i) => i.protocol !== 'torrent');
      const ask = pool
        .sort((a, b) => Number(PREFERRED.test(b.name ?? '')) - Number(PREFERRED.test(a.name ?? '')) || (a.priority ?? 25) - (b.priority ?? 25) || a.id! - b.id!)
        .slice(0, envNum('FINDABLE_INDEXERS', 3)).map((i) => i.id!);
      this.indexers = { at: this.now(), enabled: on.length, ask, known: on.every((i) => typeof i.id === 'number') };
      return this.indexers.enabled;
    } catch {
      return undefined;
    }
  }

  /** daily search budget (FINDABLE_DAILY, default 400; 400 when only Usenet indexers exist — measured 2026-10-31: ~330 searches in an hour did not trip NZBgeek): beyond it a title is shown rather than asked about */
  private cap(): number {
    return this.usenetOnly ? envNum('FINDABLE_DAILY_USENET', 250) : envNum('FINDABLE_DAILY', 400);
  }
  private budgetLeft(): boolean {
    return this.budget.peek('findable', 1, { cap: this.cap(), at: this.now() }).ok;
  }

  /**
   * `kind:tmdbId` cannot exist on any indexer before `until` (ms; default 3 days): the filter keeps it, check() neither asks nor answers, and a
   * "nobody has it" cached before is forgotten, so an unreleased title is never hidden for longer than the time it takes to look again.
   */
  markUnreleased(kind: 'movie' | 'show', tmdbId: number, until?: number): void {
    const key = `${kind}:${tmdbId}`;
    if (this.unreleased.size > 2000) this.unreleased.delete(this.unreleased.keys().next().value as string);
    this.unreleased.set(key, until ?? this.now() + 3 * 86_400_000);
    if (this.cache.get(key)?.ok === false) {
      this.cache.delete(key);
      try { this.store?.save(key, '', 0); } catch { /* best effort */ }
    }
  }
  isUnreleased(key: string): boolean {
    const u = this.unreleased.get(key);
    if (u === undefined) return false;
    if (u <= this.now()) {
      this.unreleased.delete(key);
      return false;
    }
    return true;
  }

  /** a real fetch (request / Get / next episode) is running: stay out of the indexers' way for `ms` */
  hold(ms = 120_000): void {
    this.holdUntil = Math.max(this.holdUntil, this.now() + ms);
    this.budget.noteUserActivity(ms, this.now());
  }

  /** what the cache holds, for the logs and the admin view */
  stats() {
    let found = 0;
    for (const v of this.cache.values()) if (v.ok) found++;
    return { cached: this.cache.size, found, notFound: this.cache.size - found, indexersEnabled: this.indexers?.enabled };
  }

  get enabled(): boolean {
    return !!this.cfg;
  }

  private async slot<T>(f: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await f();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /**
   * true: an indexer has it · false: none does · undefined: could not ask. `stats`: Settings > Stats' random sample (reach.ts) pays from
   * its own small allowance, so the rails' availability checks (often at their daily cap) never starve it and it never starves them.
   */
  async check(t: Pick<TitleSummary, 'kind' | 'title' | 'year' | 'tmdbId'>, payer: 'findable' | 'stats' = 'findable', statsCap?: number, alts: string[] = []): Promise<boolean | undefined> {
    if (!this.cfg) return undefined;
    const key = `${t.kind}:${t.tmdbId ?? t.title}`;
    if (this.isUnreleased(key)) return undefined; // not out yet: nothing to ask, nothing to cache
    // the names to ask by: the title, then any other name it may be released under (Settings > Stats passes the original title).
    // A name the indexer's text search cannot take is skipped (the indexer would get an empty query: no answer, no spend)
    const names: string[] = [];
    for (const n of [t.title, ...alts]) if (textSearchable(n) && !names.some((x) => norm(x) === norm(n))) names.push(n);
    if (!names.length) return undefined;
    const hit = this.cache.get(key);
    // a cached "not found" was asked by the title alone: with other names to try it is not the whole answer
    if (hit && this.now() - hit.at < (hit.ok ? FOUND_MS : MISSING_MS) && (hit.ok || names.length === 1)) return hit.ok;
    const running = this.inflight.get(key);
    if (running && names.length === 1) return running;
    const take = () => (payer === 'findable' ? this.budget.take('findable', 1, { cap: this.cap(), at: this.now() }) : this.budget.take('stats', 1, { cap: statsCap, at: this.now() })).ok;
    /** one search by `name`: true / false, or undefined when it could not be asked now */
    const ask = async (name: string): Promise<boolean | undefined> => {
      // a real search is in flight: unanswered (shown, not cached), asked again later
      if (this.now() < this.holdUntil) return undefined;
      // Usenet indexers: one query at a time, at least 4 s apart — Prowlarr queues per indexer, and a burst of 8 delayed
      // Sonarr's own episode search by ~22 s (measured 2026-10-29)
      if (this.usenetOnly) {
        if (this.queued >= 12) return undefined;
        this.queued++;
        const turn = this.turn.then(async () => {
          const wait = this.lastAsk + envNum('FINDABLE_GAP_MS', 4000) - this.now();
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          this.lastAsk = this.now();
        });
        this.turn = turn.catch(() => undefined);
        await turn.finally(() => this.queued--);
        if (this.now() < this.holdUntil) return undefined;
      }
      // every indexer that was asked is backed off or disabled: asking Prowlarr with no indexer ids would search ALL of them
      if (this.indexers && this.indexers.enabled > 0 && this.indexers.ask.length === 0 && this.indexers.known) return undefined;
      // the real spend: refused (and the title shown) when the shared budget is short, below its 30 % reserve, or a person is waiting
      if (!take()) return undefined;
      const qs = new URLSearchParams({ query: t.kind === 'movie' && t.year ? `${searchName(name)} ${t.year}` : searchName(name), type: t.kind === 'movie' ? 'movie' : 'tvsearch', categories: t.kind === 'movie' ? '2000' : '5000', limit: '60' });
      for (const id of this.indexers?.ask ?? []) qs.append('indexerIds', String(id));
      const r = await this.fetchImpl(`${this.cfg!.url}/api/v1/search?${qs}`, { headers: { 'X-Api-Key': this.cfg!.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`prowlarr ${r.status}`);
      const hits = (await r.json()) as Hit[];
      return Array.isArray(hits) && hits.some((h) => !!h.title && releaseMatches(h.title, name, t.year, t.kind));
    };
    const p = this.slot(async () => {
      // no enabled indexer = nobody to ask, which is not the same as "nobody has it": show the title
      if ((await this.enabledIndexers()) === 0) return undefined;
      if (payer === 'findable' ? !this.budgetLeft() : !this.budget.peek('stats', 1, { cap: statsCap, at: this.now() }).ok) return undefined;
      let ok = false;
      for (const name of names) {
        const a = await ask(name);
        // a name that could not be asked leaves the answer open: nothing cached, asked again later
        if (a === undefined) return undefined;
        if ((ok = a)) break;
      }
      this.cache.set(key, { at: this.now(), ok });
      this.store?.save(key, ok ? '1' : '0', this.now());
      if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value as string);
      return ok as boolean | undefined;
    })
      .catch(() => undefined)
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** ids of `list` that an indexer was ALREADY asked about and found nothing for (cache only: never asks, so a long list costs nothing) */
  knownMissing(list: TitleSummary[]): Set<string> {
    const out = new Set<string>();
    if (!this.cfg) return out;
    for (const t of list) {
      if (t.availability.state === 'ready' || t.availability.state === 'partial') continue;
      if (!textSearchable(t.title) || this.isUnreleased(`${t.kind}:${t.tmdbId ?? t.title}`) || t.releaseDate || (t.released && this.now() - Date.parse(t.released) < RECENT_MS)) continue;
      const hit = this.cache.get(`${t.kind}:${t.tmdbId ?? t.title}`);
      if (hit && !hit.ok && this.now() - hit.at < MISSING_MS) out.add(t.id);
    }
    return out;
  }

  /** how many of `list` an indexer has been asked about and has (cache only), for an honest "N confirmed" next to a catalogue's size */
  confirmed(list: TitleSummary[]): number {
    let n = 0;
    for (const t of list) {
      if (t.availability.state === 'ready' || t.availability.state === 'partial') { n++; continue; }
      const hit = this.cache.get(`${t.kind}:${t.tmdbId ?? t.title}`);
      if (hit?.ok && this.now() - hit.at < FOUND_MS) n++;
    }
    return n;
  }

  /** ask about the first `max` titles of `list` nobody has asked about yet, in the background, within the usual budget and pacing (the next view is filtered) */
  warm(list: TitleSummary[], max = 6): void {
    if (!this.cfg) return;
    let n = 0;
    for (const t of list) {
      if (n >= max) break;
      if (t.availability.state === 'ready' || t.availability.state === 'partial' || t.releaseDate) continue;
      if (this.cache.has(`${t.kind}:${t.tmdbId ?? t.title}`)) continue;
      n++;
      void this.check(t).catch(() => undefined);
    }
  }

  /**
   * The titles of `list` to show: on the NAS (ready / partial), found by an indexer, or unknown (Prowlarr off / failing /
   * not answered within `budgetMs` — those finish in the background and are in the cache next time).
   */
  async filter(list: TitleSummary[], budgetMs = 4000, hideUnanswered = true): Promise<Set<string>> {
    const keep = new Set<string>();
    const ask: TitleSummary[] = [];
    for (const t of list) {
      if (t.availability.state === 'ready' || t.availability.state === 'partial') keep.add(t.id);
      else if (!this.cfg) keep.add(t.id);
      // coming soon, or only just out (in cinemas, no web release yet): no indexer has it and that is expected — always shown
      else if (this.isUnreleased(`${t.kind}:${t.tmdbId ?? t.title}`)) keep.add(t.id);
      else if (t.releaseDate || (t.released && this.now() - Date.parse(t.released) < RECENT_MS)) keep.add(t.id);
      else ask.push(t);
    }
    if (!ask.length) return keep;
    const answers = new Map<string, boolean | undefined>();
    const all = Promise.all(ask.map(async (t) => answers.set(t.id, await this.check(t))));
    await Promise.race([all, new Promise((r) => setTimeout(r, budgetMs))]);
    // a cold cache (just started, or a page nobody has opened) must not empty the page: hide an unanswered title only
    // once most of this page's titles have answers; until then show it — it finishes in the background and is filtered next time
    const warm = answers.size >= ask.length * 0.6;
    for (const t of ask) {
      if (!answers.has(t.id)) {
        if (!hideUnanswered || !warm) keep.add(t.id);
      } else if (answers.get(t.id) !== false) keep.add(t.id); // true, or undefined (could not ask)
    }
    return keep;
  }
}
