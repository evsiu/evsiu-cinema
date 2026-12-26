// "Wanted" list + daily sweeper. A person may press Play / Get on a title that is NOT released yet (cinema-only, announced, a future air
// date). That must not burn indexer budget, blocklist anything or be flagged unavailable (research.ts / findable.ts skip it), and it must be
// tried again once a source can exist. RSS sync is 0 in Radarr / Sonarr on this install, so nothing else would ever pick a new release up:
// this is the "later" half.
//
//   · WantedList (kv namespace 'wanted'): titles the app saw while unreleased (the Researcher notes them on every title-page poll)
//   · WantedSweeper: once a day (a pass that could not finish — budget refused, a person waiting, the pipeline down — is retried hourly),
//     for each entry that is monitored, has no file and can exist now (Radarr isAvailable / release dates, a Sonarr air date that has passed),
//     issues ONE MoviesSearch / EpisodeSearch through sharedIndexerBudget().take('research'), at most WANTED_MAX_PER_DAY (default 10) in any
//     rolling 24 h, WANTED_SPACING_SEC (default 60) apart, at most WANTED_MAX_SEARCHES (default 5) per title, Usenet-only indexers (fail
//     closed, like the Researcher). It never monitors, unmonitors, blocklists or deletes anything.
//   · a title whose day has come does not wait for the daily pass: the hourly check runs one as soon as an entry is due. An episode is looked for
//     every few hours from the start of its air day until a day after its usual hour (those looks don't count towards WANTED_MAX_SEARCHES).
//   · WANTED_SWEEP=off disables it (server/src/app.ts starts it outside NODE_ENV=test)
import { arrCall } from '../arr/arrhttp';
import { envNumber } from '../envparse';
import type { BlocklistArr } from './blocklist-audit';
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';
import { pipelineDown, type ArrHealth } from '../../../shared/prepare-stage';
import type { RadarrMovieDates, SonarrEpisodeDates } from '../../../shared/release-gate';
import { sharedReleaseBook } from '../arr/release-book';

export interface WantedEntry {
  /** `movie:<tmdb>` or `ep:<sonarr episode id>` */
  key: string;
  kind: 'movie' | 'episode';
  tmdbId?: number;
  /** Radarr movie id / Sonarr episode id */
  arrId: number;
  seriesId?: number;
  /** the day it can exist, when known */
  date?: string;
  /** when the app last saw it unreleased */
  at?: number;
  /** sweeper searches issued, and when the last one went out */
  n?: number;
  searchedAt?: number;
  /** when the next look is due (ms), set for an episode around its air day */
  nextAt?: number;
}

export interface WantedStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}

const MAX_ENTRIES = 500;
const DAY = 86_400_000;
/** around an episode's air day: one look every three hours */
const FRESH_GAP = 3 * 3_600_000;

export class WantedList {
  private m = new Map<string, WantedEntry>();
  /** called for every title noted as unreleased (catalog.ts tells Findable) */
  onNote?: (e: WantedEntry) => void;
  constructor(private store?: WantedStore, private now: () => number = Date.now) {
    try {
      for (const r of store?.load() ?? []) {
        if (!r.value || r.key.startsWith('~')) continue;
        const v = JSON.parse(r.value) as WantedEntry;
        if (v && typeof v.key === 'string') this.m.set(v.key, v);
      }
    } catch { /* a bad row is not worth failing for */ }
  }

  /** remember (or refresh) a title seen unreleased; the sweeper's own counters survive a refresh */
  note(e: Omit<WantedEntry, 'at' | 'n' | 'searchedAt'> & Partial<WantedEntry>): void {
    const prev = this.m.get(e.key);
    if (!prev && this.m.size >= MAX_ENTRIES) this.m.delete(this.m.keys().next().value as string);
    const searchedAt = e.searchedAt ?? prev?.searchedAt;
    this.put({ ...prev, ...e, at: this.now(), n: prev?.n ?? 0, searchedAt, nextAt: e.searchedAt !== undefined ? e.searchedAt + FRESH_GAP : prev?.nextAt });
    try { this.onNote?.(this.m.get(e.key)!); } catch { /* best effort */ }
  }

  put(e: WantedEntry): void {
    this.m.set(e.key, e);
    try { this.store?.save(e.key, JSON.stringify(e), this.now()); } catch { /* best effort */ }
  }

  remove(key: string): void {
    this.m.delete(key);
    try { this.store?.save(key, '', 0); } catch { /* best effort */ }
  }

  all(): WantedEntry[] {
    return [...this.m.values()];
  }
  get(key: string): WantedEntry | undefined {
    return this.m.get(key);
  }
}

export interface WantedConfig {
  enabled: boolean;
  maxPerDay: number;
  spacingMs: number;
  maxSearches: number;
  checkEveryMs: number;
}

export const wantedConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): WantedConfig => ({
  enabled: (env.WANTED_SWEEP ?? 'on').toLowerCase() !== 'off',
  maxPerDay: envNumber(env.WANTED_MAX_PER_DAY, 10),
  spacingMs: envNumber(env.WANTED_SPACING_SEC, 60) * 1000,
  maxSearches: envNumber(env.WANTED_MAX_SEARCHES, 5),
  checkEveryMs: envNumber(env.WANTED_CHECK_MIN, 60) * 60_000,
});

export interface WantedDeps {
  list: WantedList;
  radarr?: BlocklistArr;
  sonarr?: BlocklistArr;
  fetchImpl: typeof fetch;
  budget?: SharedIndexerBudget;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** persists when the last complete pass ran (kv) */
  last?: { get(): number; set(at: number): void };
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

export interface WantedResult {
  searched: string[];
  dropped: string[];
  waiting: string[];
  /** the pass stopped early (budget refused, a person is waiting, the pipeline is down, the day's cap): it is retried within the hour */
  incomplete?: string;
}

export class WantedSweeper {
  private timer?: NodeJS.Timeout;
  private running?: Promise<WantedResult>;
  private now: () => number;
  private pending = false;
  lastRun: { at: number; result: WantedResult } | null = null;

  constructor(private cfg: WantedConfig, private d: WantedDeps) {
    this.now = d.now ?? Date.now;
  }

  start(): void {
    if (!this.cfg.enabled || this.timer) return;
    this.timer = setInterval(() => void this.maybeRun().catch(() => undefined), this.cfg.checkEveryMs);
    this.timer.unref?.();
    setTimeout(() => void this.maybeRun().catch(() => undefined), 10 * 60_000).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** its day has come and nobody looked since, or its next look around the air day is due */
  private due(e: WantedEntry): boolean {
    const t = this.now();
    if (e.nextAt !== undefined) return e.nextAt <= t;
    return e.searchedAt === undefined && !!e.date && Date.parse(e.date) <= t;
  }

  /** a pass when 24 h have gone by since the last complete one (or the last one was cut short), or when a title is due now */
  async maybeRun(): Promise<WantedResult | null> {
    if (!this.cfg.enabled) return null;
    const last = this.d.last?.get() ?? 0;
    if (!this.pending && this.now() - last < DAY && !this.d.list.all().some((e) => this.due(e))) return null;
    return this.run();
  }

  run(): Promise<WantedResult> {
    if (this.running) return this.running;
    this.running = this.pass().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private searchedInLastDay(): number {
    const t = this.now();
    return this.d.list.all().filter((e) => e.searchedAt !== undefined && t - e.searchedAt < DAY).length;
  }

  private async usenetOnly(inst: BlocklistArr): Promise<boolean> {
    try {
      const list = await arrCall<{ protocol?: string; enableAutomaticSearch?: boolean; enableInteractiveSearch?: boolean }[]>(this.d.fetchImpl, inst.e, 'GET', '/api/v3/indexer');
      return Array.isArray(list) && !list.some((i) => i.protocol !== 'usenet' && (i.enableAutomaticSearch || i.enableInteractiveSearch));
    } catch {
      return false;
    }
  }

  private async pass(): Promise<WantedResult> {
    const out: WantedResult = { searched: [], dropped: [], waiting: [] };
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const call = <T>(inst: BlocklistArr, m: 'GET' | 'POST', p: string, body?: unknown) => arrCall<T>(this.d.fetchImpl, inst.e, m, p, {}, body, 20_000);
    const ok = new Map<string, boolean>();
    const usable = async (inst?: BlocklistArr): Promise<boolean> => {
      if (!inst) return false;
      if (!ok.has(inst.name)) {
        let good = await this.usenetOnly(inst);
        if (good) good = !pipelineDown(await call<ArrHealth[]>(inst, 'GET', '/api/v3/health').catch(() => [] as ArrHealth[]));
        ok.set(inst.name, good);
      }
      return ok.get(inst.name)!;
    };
    let first = true;
    for (const e of this.d.list.all()) {
      const inst = e.kind === 'movie' ? this.d.radarr : this.d.sonarr;
      if (!inst) continue;
      try {
        // what the arr says now: gone / has a file / unmonitored → the sweeper has nothing to do (and forgets it); not released → waits
        let wanted = false;
        let unreleased = false;
        let date: string | undefined;
        let fresh = false;
        if (e.kind === 'movie') {
          const m = e.tmdbId ? (await call<({ id: number; monitored?: boolean } & RadarrMovieDates)[]>(inst, 'GET', `/api/v3/movie?tmdbId=${e.tmdbId}`))[0] : undefined;
          if (!m || m.hasFile || !m.monitored) { this.d.list.remove(e.key); out.dropped.push(e.key); continue; }
          await sharedReleaseBook().refresh(e.tmdbId);
          const g = sharedReleaseBook().film(e.tmdbId, m, this.now());
          if (g.unreleased) sharedReleaseBook().refused(e.key, 'sweep', g);
          unreleased = g.unreleased;
          date = g.date;
          wanted = true;
          e.arrId = m.id;
        } else {
          const rows = await call<({ id: number; monitored?: boolean } & SonarrEpisodeDates)[]>(inst, 'GET', `/api/v3/episode?episodeIds=${e.arrId}`);
          const x = Array.isArray(rows) ? rows.find((r) => r.id === e.arrId) : undefined;
          if (!x || x.hasFile || !x.monitored) { this.d.list.remove(e.key); out.dropped.push(e.key); continue; }
          const g = sharedReleaseBook().episode(x, this.now());
          unreleased = g.unreleased;
          date = g.date;
          fresh = !unreleased && this.now() < (Date.parse(x.airDateUtc ?? '') || 0) + DAY;
          wanted = true;
        }
        if (!wanted) continue;
        if (unreleased) {
          this.d.list.put({ ...e, date, nextAt: undefined });
          out.waiting.push(e.key);
          continue;
        }
        if (!fresh && (e.n ?? 0) >= this.cfg.maxSearches) { this.d.list.remove(e.key); out.dropped.push(e.key); continue; }
        if (e.searchedAt !== undefined && this.now() - e.searchedAt < (fresh ? FRESH_GAP : DAY - 3_600_000)) {
          // the air day is behind it: back to the daily pass (a due time left in place would start a pass every hour)
          if (!fresh && e.nextAt !== undefined) this.d.list.put({ ...e, nextAt: undefined });
          continue;
        }
        if (this.searchedInLastDay() >= this.cfg.maxPerDay) { out.incomplete = 'daily cap'; break; }
        if (!(await usable(inst))) { out.incomplete = `${inst.name}: indexers or downloader down, or not Usenet-only`; continue; }
        if (!first) await sleep(this.cfg.spacingMs);
        first = false;
        if (!(this.d.budget ?? sharedIndexerBudget()).take('research').ok) { out.incomplete = 'shared indexer budget refused'; break; }
        await call(inst, 'POST', '/api/v3/command', e.kind === 'movie' ? { name: 'MoviesSearch', movieIds: [e.arrId] } : { name: 'EpisodeSearch', episodeIds: [e.arrId] });
        this.d.list.put({ ...e, n: (e.n ?? 0) + (fresh ? 0 : 1), searchedAt: this.now(), nextAt: fresh ? this.now() + FRESH_GAP : undefined });
        out.searched.push(e.key);
      } catch (err) {
        out.incomplete = `error: ${(err as Error).message}`;
      }
    }
    this.pending = !!out.incomplete;
    if (!out.incomplete) this.d.last?.set(this.now());
    this.lastRun = { at: this.now(), result: out };
    if (out.searched.length || out.dropped.length) this.d.log?.('wanted sweep', { ...out });
    return out;
  }
}
