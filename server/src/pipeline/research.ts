// Re-search for a title that is stuck "Searching": Radarr / Sonarr search once when a title is added, and a release that
// AltMount refuses (validation: missing articles, import blocked) is dropped by the arr — after that nothing asks the
// indexers again until the person does. While someone's title page is polling the status of such a title, the BFF
// asks the arr to search again:
//   · at most once per RESEARCH_MIN_SEC (default 600 s = 10 min) per title / episode,
//   · at most RESEARCH_MAX_TRIES (default 6) times per RESEARCH_WINDOW_H (default 24 h), then it stops until the window ends,
//   · never while the arr is already downloading it (a queue row that is not failed),
//   · a queue row that failed validation is first blocklisted and removed (so the same release is not picked again),
//   · never while the arr's indexers or its download client are down (health): such a search finds nothing and must not use up a try;
//     the title is remembered as skipped and searched as soon as the pipeline is healthy again (resume())
//   · never while the title is NOT RELEASED yet (Radarr isAvailable=false / a Sonarr air day ahead, shared/release-gate.ts): no try is reserved,
//     no budget is taken, nothing is blocklisted; the title goes into the wanted list (wanted.ts) and the daily sweeper searches it once it can exist
//   · tries and skipped titles survive a restart (kv store)
//   · only when every enabled indexer of that arr is Usenet (a torrent indexer anywhere → no search, fail closed).
// It only calls the arr's own search command (MoviesSearch / EpisodeSearch): the indexers, quotas and rate limits stay the arr's.
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall, type ArrQuery } from '../arr/arrhttp';
import { pipelineDown, type ArrHealth } from '../../../shared/prepare-stage';
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';
import type { RadarrMovieDates, ReleaseGate, SonarrEpisodeDates } from '../../../shared/release-gate';
import { sharedReleaseBook } from '../arr/release-book';
import type { WantedList } from './wanted';
import { ThrownGrabs } from './cancel-book';

export interface ResearchConfig {
  radarr?: ArrEndpoint;
  sonarr?: ArrEndpoint;
  minGapMs: number;
  maxTries: number;
  windowMs: number;
}

export function researchConfigFromEnv(env: NodeJS.ProcessEnv, radarr?: ArrEndpoint, sonarr?: ArrEndpoint): ResearchConfig {
  return {
    radarr,
    sonarr,
    minGapMs: Number(env.RESEARCH_MIN_SEC ?? 600) * 1000,
    maxTries: Number(env.RESEARCH_MAX_TRIES ?? 6),
    windowMs: Number(env.RESEARCH_WINDOW_H ?? 24) * 3_600_000,
  };
}

/** persistence for tries / skipped titles (a kv namespace; the caller prunes old rows) */
export interface ResearchStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}

const MAX_SKIPPED = 200;
const SKIP_TTL_MS = 24 * 3_600_000;
const RECENT_GRAB_MS = 10 * 60_000;

export type ResearchOutcome = 'pipeline-down' | 'searched' | 'downloading' | 'rate-limited' | 'gave-up' | 'not-wanted' | 'not-usenet' | 'unknown' | 'off' | 'error' | 'budget-deferred' | 'not-released' | 'search-running';

interface QueueRow {
  id: number;
  /** the download client's id for the item (AltMount's nzo_id) */
  downloadId?: string;
  movieId?: number;
  seriesId?: number;
  episodeId?: number;
  status?: string;
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  errorMessage?: string;
}

/** a queue row the arr (or AltMount, which reports to the arr as the download client) has given up on */
export function queueRowFailed(r: QueueRow): boolean {
  if (r.status === 'failed') return true;
  const st = r.trackedDownloadState ?? '';
  if (st === 'failed' || st === 'failedPending' || st === 'importFailed') return true;
  if (st === 'importBlocked' || r.trackedDownloadStatus === 'error') return /validat|missing|article|incomplete|corrupt|par2|unpack|no files/i.test(r.errorMessage ?? '') || st === 'importBlocked';
  return false;
}

export class Researcher {
  private tries = new Map<string, { first: number; last: number; n: number }>();
  private usenet = new Map<string, { at: number; ok: boolean }>();
  /** titles whose search was skipped because the pipeline was down: key → when (searched again once it is healthy) */
  private skipped = new Map<string, number>();
  private health = new Map<string, { at: number; down?: 'indexers-down' | 'downloader-down' }>();
  /** show(): last time a show passed the cheap gate (before any arr request) */
  private showGate = new Map<string, number>();
  /** titles found not released yet: key → when it was checked (re-checked at most every 5 minutes while a title page polls) and the day it can exist */
  private unreleased = new Map<string, { at: number; date?: string }>();
  private timer?: NodeJS.Timeout;
  searches = 0;
  /**
   * When set, a film's re-search runs through the app's own checked pick (search, health check of each copy, grab, then failover to the next
   * live copy) instead of Radarr's MoviesSearch, which grabs Radarr's top-scored copy unchecked. 11 Dec 2026, Clayface: every re-search
   * grabbed a taken-down copy within seconds, and nothing tried the next one. Set by the catalog when the app owns movie search.
   */
  movieSearch?: (tmdbId: number, arrId: number) => Promise<void>;
  /**
   * The same for episodes: the re-search of episodes stuck in "Searching" runs the app's checked pick per episode (search, health check,
   * grab, failover) instead of Sonarr's EpisodeSearch, which grabs its top-scored copy unchecked. Set by the catalog when the pre-filter is on.
   */
  episodeSearch?: (seriesId: number, episodeIds: number[]) => Promise<void>;

  constructor(private cfg: ResearchConfig, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now, private store?: ResearchStore, private budget?: SharedIndexerBudget, private wanted?: WantedList) {
    try {
      for (const r of store?.load() ?? []) {
        if (r.key.startsWith('try:')) {
          const v = JSON.parse(r.value) as { first: number; last: number; n: number };
          if (this.now() - v.first <= cfg.windowMs) this.tries.set(r.key.slice(4), v);
        } else if (r.key.startsWith('skip:') && this.now() - r.at <= SKIP_TTL_MS) this.skipped.set(r.key.slice(5), r.at);
      }
    } catch { /* a bad row is not worth failing for */ }
  }

  private save(key: string, value: string): void {
    try { this.store?.save(key, value, this.now()); } catch { /* best effort */ }
  }

  /** periodic: when the pipeline is healthy again, search the titles that were skipped meanwhile */
  start(): void {
    if (this.timer || !this.store) return;
    this.timer = setInterval(() => void this.resume().catch(() => undefined), 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** the arr's indexers / download client are down right now (health cached 30 s; unreadable health → not known to be down) */
  private async down(e: ArrEndpoint): Promise<'indexers-down' | 'downloader-down' | undefined> {
    const hit = this.health.get(e.url);
    if (hit && this.now() - hit.at < 30_000) return hit.down;
    let down: 'indexers-down' | 'downloader-down' | undefined;
    try {
      const h = await this.call<ArrHealth[]>(e, 'GET', '/api/v3/health');
      down = Array.isArray(h) ? pipelineDown(h) : undefined;
    } catch {
      down = undefined;
    }
    this.health.set(e.url, { at: this.now(), down });
    return down;
  }

  private skip(key: string): void {
    if (!this.skipped.has(key) && this.skipped.size >= MAX_SKIPPED) this.skipped.delete(this.skipped.keys().next().value as string);
    this.skipped.set(key, this.now());
    this.save(`skip:${key}`, '1');
  }

  /** titles waiting for the pipeline to recover (diagnostics) */
  skippedKeys(): string[] {
    return [...this.skipped.keys()];
  }

  /** search the skipped titles whose arr is healthy now (at most 3 per call, so a recovery does not stampede the indexers) */
  async resume(): Promise<number> {
    let n = 0;
    for (const [key, at] of [...this.skipped]) {
      if (n >= 3) break;
      const e = key.startsWith('movie:') ? this.cfg.radarr : this.cfg.sonarr;
      if (!e || this.now() - at > SKIP_TTL_MS) {
        this.drop(key);
        continue;
      }
      if (await this.down(e)) continue;
      this.drop(key);
      const parts = key.split(':');
      const out = key.startsWith('movie:') ? await this.movie(Number(parts[1])) : key.startsWith('show:') ? await this.show(Number(parts[1])) : await this.episodes(Number(parts[1]), (parts[2] ?? '').split(',').map(Number).filter(Boolean));
      if (out === 'searched') n++;
    }
    return n;
  }

  /** a title that cannot exist on any indexer yet: remembered for 5 minutes (a polling page costs no request), and handed to the wanted list */
  private noteUnreleased(key: string, g: ReleaseGate, entry: Parameters<WantedList['note']>[0]): 'not-released' {
    if (this.unreleased.size > 2000) this.unreleased.delete(this.unreleased.keys().next().value as string);
    this.unreleased.set(key, { at: this.now(), date: g.date });
    try { this.wanted?.note({ ...entry, date: g.date }); } catch { /* best effort */ }
    return 'not-released';
  }

  /** a person marked something as out: nothing waits out the 5 minutes */
  forgetUnreleased(): void {
    this.unreleased.clear();
  }

  private recentlyUnreleased(key: string): boolean {
    const u = this.unreleased.get(key);
    return !!u && this.now() - u.at < 300_000;
  }

  private drop(key: string): void {
    this.skipped.delete(key);
    try { this.store?.save(`skip:${key}`, '', 0); } catch { /* best effort */ } // at 0: the next load ignores it and the prune removes it
  }

  get enabled(): boolean {
    return !!(this.cfg.radarr || this.cfg.sonarr) && this.cfg.maxTries > 0;
  }

  private call<T>(e: ArrEndpoint, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, query: ArrQuery = {}, body?: unknown): Promise<T> {
    return arrCall<T>(this.fetchImpl, e, method, path, query, body, 10_000);
  }

  /** every enabled indexer of this arr is Usenet (cached 10 min; unreadable → false) */
  private async usenetOnly(e: ArrEndpoint): Promise<boolean> {
    const hit = this.usenet.get(e.url);
    if (hit && this.now() - hit.at < 600_000) return hit.ok;
    let ok = false;
    try {
      const list = await this.call<{ protocol?: string; enableAutomaticSearch?: boolean; enableInteractiveSearch?: boolean; enableRss?: boolean }[]>(e, 'GET', '/api/v3/indexer');
      ok = Array.isArray(list) && !list.some((i) => i.protocol !== 'usenet' && (i.enableAutomaticSearch || i.enableInteractiveSearch));
    } catch {
      ok = false;
    }
    this.usenet.set(e.url, { at: this.now(), ok });
    return ok;
  }

  /**
   * A search for this item went out from somewhere else (the person's Get, the pre-filter's grab): count it as a try. The first status
   * poll two seconds later used to find "no try yet" and start a SECOND EpisodeSearch while the first was still walking the same
   * releases: the same dead release was grabbed and blocklisted twice (4 Nov, Sonarr blocklist ids 98/104, 107/110).
   */
  noteSearched(kind: 'movie' | 'episodes', id: number | { seriesId: number; episodeIds: number[] }): void {
    const key = kind === 'movie' ? `movie:${id as number}` : `series:${(id as { seriesId: number }).seriesId}:${[...new Set((id as { episodeIds: number[] }).episodeIds)].slice(0, 5).sort((a, b) => a - b).join(',')}`;
    this.reserve(key);
  }

  /**
   * is this arr already running (or has queued) a search command for these items? For episodes, a whole-series or whole-season search of
   * the same show counts too: Seerr adds a show with "search for missing episodes" (SeriesSearch), and an EpisodeSearch sent next to it
   * walked the same releases and grabbed a second copy.
   */
  private async searchRunning(e: ArrEndpoint, name: 'MoviesSearch' | 'EpisodeSearch', field: 'movieIds' | 'episodeIds', ids: number[], seriesId?: number, seasons?: Set<number>): Promise<boolean> {
    try {
      const cmds = await this.call<{ name?: string; status?: string; body?: Record<string, unknown> }[]>(e, 'GET', '/api/v3/command');
      return (Array.isArray(cmds) ? cmds : []).some((c) => {
        if (!['queued', 'started'].includes(c.status ?? '')) return false;
        if (c.name === name && Array.isArray(c.body?.[field]) && (c.body![field] as number[]).some((x) => ids.includes(Number(x)))) return true;
        if (seriesId === undefined || Number(c.body?.seriesId) !== seriesId) return false;
        // a season search covers only its own season (when the episodes' seasons are known)
        return c.name === 'SeriesSearch' || (c.name === 'SeasonSearch' && (!seasons?.size || seasons.has(Number(c.body?.seasonNumber))));
      });
    } catch {
      return false;
    }
  }

  /**
   * did anything grab a release for these items in the last few minutes? The arr's queue lags the download client, and AltMount imports in
   * seconds, so neither the queue nor hasFile shows a grab made moments ago by the arr's own search, Seerr's search-on-add or the
   * pre-filter. A search sent then grabbed the same release again (Spider-Man: Into the Spider-Verse, 8 Dec: three grabs in 7 s).
   */
  private async grabbedRecently(e: ArrEndpoint, path: string, query: ArrQuery, ids?: number[]): Promise<boolean> {
    try {
      type H = { eventType?: string; date?: string; episodeId?: number; downloadId?: string };
      const rows = await this.call<H[] | { records?: H[] }>(e, 'GET', path, query);
      const list = Array.isArray(rows) ? rows : (rows.records ?? []);
      const t = this.now();
      // a grab that already failed (AltMount rejected it, the queue row was blocklisted) is not one to wait for
      const failed = new Set(list.filter((h) => h.eventType === 'downloadFailed' && h.downloadId).map((h) => h.downloadId));
      return list.some((h) => h.eventType === 'grabbed' && !(h.downloadId && failed.has(h.downloadId)) && t - (Date.parse(h.date ?? '') || 0) < RECENT_GRAB_MS && (!ids || h.episodeId === undefined || ids.includes(h.episodeId)));
    } catch {
      return false;
    }
  }

  /** reserve a try for `key`; false when it was searched less than minGap ago or the window's tries are used up */
  private reserve(key: string): 'ok' | 'rate-limited' | 'gave-up' {
    const t = this.now();
    let s = this.tries.get(key);
    if (s && t - s.first > this.cfg.windowMs) s = undefined;
    if (s && t - s.last < this.cfg.minGapMs) return 'rate-limited';
    if (s && s.n >= this.cfg.maxTries) return 'gave-up';
    if (this.tries.size > 5000) this.tries.delete(this.tries.keys().next().value as string);
    const v = { first: s?.first ?? t, last: t, n: (s?.n ?? 0) + 1 };
    this.tries.set(key, v);
    this.save(`try:${key}`, JSON.stringify(v));
    return 'ok';
  }

  /** one search costs one request of the shared indexer budget ('research'); a refusal spends no try and the title is retried by resume() */
  private takeBudget(key: string): boolean {
    if ((this.budget ?? sharedIndexerBudget()).take('research').ok) return true;
    this.skip(key);
    return false;
  }

  /** would a search be allowed right now (no reservation); for tests and diagnostics */
  peek(key: string): 'ok' | 'rate-limited' | 'gave-up' {
    const s = this.tries.get(key);
    const t = this.now();
    if (!s || t - s.first > this.cfg.windowMs) return 'ok';
    if (t - s.last < this.cfg.minGapMs) return 'rate-limited';
    return s.n >= this.cfg.maxTries ? 'gave-up' : 'ok';
  }

  /** drop the arr's failed queue rows (blocklisted, so they are not grabbed again); returns the rows still downloading */
  private async cleanQueue(e: ArrEndpoint, idsQuery: Record<string, number>, belongs: (r: QueueRow) => boolean): Promise<{ live: number; dropped: number }> {
    const q = await this.call<{ records?: QueueRow[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 100, ...idsQuery });
    let live = 0;
    let dropped = 0;
    for (const r of (q.records ?? []).filter(belongs)) {
      if (queueRowFailed(r) && dropped < 5) {
        await this.call(e, 'DELETE', `/api/v3/queue/${r.id}`, { removeFromClient: true, blocklist: true, skipRedownload: true }).then(() => dropped++, () => undefined);
      } else if (!queueRowFailed(r)) live++;
    }
    return { live, dropped };
  }

  /**
   * "Cancel" on the Preparing screen, for a film: un-monitor it, stop an unfinished search, drop its queue row (removed from the
   * downloader, not blocklisted) and — only when the caller says the library does not hold it — delete the imported file.
   */
  /** copies our own cancel threw away (cancel-book.ts), and who is told */
  onThrown?: (radarrId: number) => void;
  readonly thrown = new ThrownGrabs((id) => this.onThrown?.(id));
  async cancelMovie(tmdbId: number, deleteFile: boolean): Promise<{ found: boolean; unmonitored: boolean; queueRemoved: number; commandsCancelled: number; fileDeleted: boolean; downloadIds: string[] }> {
    const out = { found: false, unmonitored: false, queueRemoved: 0, commandsCancelled: 0, fileDeleted: false, downloadIds: [] as string[] };
    const e = this.cfg.radarr;
    if (!e) return out;
    const m = (await this.call<{ id: number; monitored?: boolean; hasFile?: boolean; movieFile?: { id?: number } }[]>(e, 'GET', '/api/v3/movie', { tmdbId }))[0];
    if (!m) return out;
    out.found = true;
    if (m.monitored) {
      await this.call(e, 'PUT', '/api/v3/movie/editor', {}, { movieIds: [m.id], monitored: false });
      out.unmonitored = true;
    }
    const cmds = await this.call<{ id: number; name?: string; status?: string; body?: { movieIds?: number[] } }[]>(e, 'GET', '/api/v3/command').catch(() => []);
    for (const c of cmds) {
      if (c.name !== 'MoviesSearch' || !['queued', 'started'].includes(c.status ?? '') || !c.body?.movieIds?.includes(m.id)) continue;
      await this.call(e, 'DELETE', `/api/v3/command/${c.id}`).then(() => out.commandsCancelled++, () => undefined);
    }
    const q = await this.call<{ records?: QueueRow[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 200 }).catch(() => ({ records: [] as QueueRow[] }));
    for (const r of (q.records ?? []).filter((x) => x.movieId === m.id)) {
      if (r.downloadId) { out.downloadIds.push(r.downloadId); this.thrown.saw(r.downloadId, m.id); }
      await this.call(e, 'DELETE', `/api/v3/queue/${r.id}`, { removeFromClient: true, blocklist: false, skipRedownload: true }).then(() => { out.queueRemoved++; if (r.downloadId) this.thrown.throw([r.downloadId]); }, () => undefined);
    }
    // a grab the arr has not queued yet (its queue lags the client by seconds): the grabbed history names the download client's id too
    const hist = await this.call<{ eventType?: string; date?: string; downloadId?: string }[]>(e, 'GET', '/api/v3/history/movie', { movieId: m.id }).catch(() => []);
    for (const h of Array.isArray(hist) ? hist : []) if (h.eventType === 'grabbed' && h.downloadId && this.now() - (Date.parse(h.date ?? '') || 0) < 30 * 60_000) { out.downloadIds.push(h.downloadId); this.thrown.saw(h.downloadId, m.id); }
    out.downloadIds = [...new Set(out.downloadIds)];
    if (deleteFile && m.hasFile && m.movieFile?.id) await this.call(e, 'DELETE', `/api/v3/moviefile/${m.movieFile.id}`).then(() => (out.fileDeleted = true), () => undefined);
    return out;
  }

  /** a film that is wanted and has no file: search again (Radarr's MoviesSearch) */
  async movie(tmdbId: number): Promise<ResearchOutcome> {
    const e = this.cfg.radarr;
    if (!e || !this.enabled) return 'off';
    const key = `movie:${tmdbId}`;
    if (this.recentlyUnreleased(key)) return 'not-released';
    const pk = this.peek(key);
    if (pk !== 'ok') return pk;
    if (await this.down(e)) return this.skip(key), 'pipeline-down';
    try {
      const m = (await this.call<({ id: number; monitored?: boolean; hasFile?: boolean } & RadarrMovieDates)[]>(e, 'GET', '/api/v3/movie', { tmdbId }))[0];
      if (!m) return 'unknown';
      if (!m.monitored || m.hasFile) return 'not-wanted';
      // not released yet: no try, no budget, no blocklist; the wanted sweeper searches it once it can exist
      await sharedReleaseBook().refresh(tmdbId);
      const g = sharedReleaseBook().film(tmdbId, m, this.now());
      if (g.unreleased) {
        sharedReleaseBook().refused(key, 'search', g);
        return this.noteUnreleased(key, g, { key, kind: 'movie', tmdbId, arrId: m.id });
      }
      this.unreleased.delete(key);
      const { live } = await this.cleanQueue(e, { movieIds: m.id }, (r) => r.movieId === m.id);
      if (live) return 'downloading';
      if (!(await this.usenetOnly(e))) return 'not-usenet';
      if (await this.searchRunning(e, 'MoviesSearch', 'movieIds', [m.id])) return 'search-running';
      if (await this.grabbedRecently(e, '/api/v3/history/movie', { movieId: m.id })) return 'downloading';
      const pk2 = this.peek(key);
      if (pk2 !== 'ok') return pk2;
      if (!this.takeBudget(key)) return 'budget-deferred';
      const gate = this.reserve(key);
      if (gate !== 'ok') return gate;
      if (this.movieSearch) void this.movieSearch(tmdbId, m.id).catch(() => undefined);
      else await this.call(e, 'POST', '/api/v3/command', {}, { name: 'MoviesSearch', movieIds: [m.id] });
      this.searches++;
      return 'searched';
    } catch {
      return 'error';
    }
  }

  /** episodes (Sonarr ids) of one series that are wanted and have no file: search again (EpisodeSearch, at most 5 at once) */
  async episodes(seriesId: number, episodeIds: number[]): Promise<ResearchOutcome> {
    const e = this.cfg.sonarr;
    if (!e || !this.enabled) return 'off';
    const ids = [...new Set(episodeIds)].slice(0, 5);
    if (!ids.length) return 'not-wanted';
    const key = `series:${seriesId}:${[...ids].sort((a, b) => a - b).join(',')}`;
    if (this.recentlyUnreleased(key)) return 'not-released';
    const pk = this.peek(key);
    if (pk !== 'ok') return pk;
    if (await this.down(e)) return this.skip(key), 'pipeline-down';
    try {
      // episodes that have not aired yet cannot be found: drop them from the search; when none is left, no try and no budget are spent
      const rows = await this.call<({ id: number; monitored?: boolean } & SonarrEpisodeDates)[]>(e, 'GET', `/api/v3/episode?${ids.map((i) => `episodeIds=${i}`).join('&')}`);
      const future = (Array.isArray(rows) ? rows : []).filter((x) => sharedReleaseBook().episode(x, this.now()).unreleased);
      if (future.length) {
        const first = future.map((x) => sharedReleaseBook().episode(x, this.now())).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))[0]!;
        for (const x of future) try { this.wanted?.note({ key: `ep:${x.id}`, kind: 'episode', seriesId, arrId: x.id, date: sharedReleaseBook().episode(x, this.now()).date }); } catch { /* best effort */ }
        const futureIds = new Set(future.map((x) => x.id));
        ids.splice(0, ids.length, ...ids.filter((i) => !futureIds.has(i)));
        if (!ids.length) return this.noteUnreleased(key, first, { key: `ep:${future[0]!.id}`, kind: 'episode', seriesId, arrId: future[0]!.id });
      } else this.unreleased.delete(key);
      const { live } = await this.cleanQueue(e, { seriesIds: seriesId }, (r) => r.seriesId === seriesId && (r.episodeId === undefined || ids.includes(r.episodeId)));
      if (live) return 'downloading';
      if (!(await this.usenetOnly(e))) return 'not-usenet';
      const seasons = new Set((Array.isArray(rows) ? rows : []).filter((x) => ids.includes(x.id) && typeof (x as { seasonNumber?: number }).seasonNumber === 'number').map((x) => (x as { seasonNumber?: number }).seasonNumber!));
      if (await this.searchRunning(e, 'EpisodeSearch', 'episodeIds', ids, seriesId, seasons)) return 'search-running';
      if (await this.grabbedRecently(e, '/api/v3/history/series', { seriesId }, ids)) return 'downloading';
      const pk2 = this.peek(key);
      if (pk2 !== 'ok') return pk2;
      if (!this.takeBudget(key)) return 'budget-deferred';
      const gate = this.reserve(key);
      if (gate !== 'ok') return gate;
      if (this.episodeSearch) void this.episodeSearch(seriesId, [...ids]).catch(() => undefined);
      else await this.call(e, 'POST', '/api/v3/command', {}, { name: 'EpisodeSearch', episodeIds: ids });
      this.searches++;
      return 'searched';
    } catch {
      return 'error';
    }
  }

  /** a show's wanted, aired episodes without a file (looked up by TMDB id), then searched like `episodes` */
  async show(tmdbId: number): Promise<ResearchOutcome> {
    const e = this.cfg.sonarr;
    if (!e || !this.enabled) return 'off';
    const sk = `show:${tmdbId}`;
    // a title page polls with heal=1 every few seconds: the gate (and the health check, cached) come before any series / episode fetch
    if (await this.down(e)) return this.skip(sk), 'pipeline-down';
    const t0 = this.now();
    const last = this.showGate.get(sk);
    if (last !== undefined && t0 - last < this.cfg.minGapMs) return 'rate-limited';
    if (this.showGate.size > 5000) this.showGate.delete(this.showGate.keys().next().value as string);
    this.showGate.set(sk, t0);
    try {
      const s = (await this.call<{ id: number; tmdbId?: number; monitored?: boolean }[]>(e, 'GET', '/api/v3/series')).find((x) => x.tmdbId === tmdbId);
      if (!s || s.monitored === false) return 'unknown';
      const eps = await this.call<({ id: number; monitored?: boolean; hasFile?: boolean } & SonarrEpisodeDates)[]>(e, 'GET', '/api/v3/episode', { seriesId: s.id });
      const t = this.now();
      const wanted = eps.filter((x) => x.monitored && !x.hasFile && !sharedReleaseBook().episode(x, t).unreleased).map((x) => x.id);
      if (!wanted.length && eps.some((x) => x.monitored && sharedReleaseBook().episode(x, t).unreleased)) return 'not-released';
      return await this.episodes(s.id, wanted);
    } catch {
      return 'error';
    }
  }
}
