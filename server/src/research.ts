// Re-search for a title that is stuck "Searching": Radarr / Sonarr search once when a title is added, and a release that
// AltMount refuses (validation: missing articles, import blocked) is dropped by the arr — after that nothing asks the
// indexers again until the person does. While someone's title page is polling the status of such a title, the BFF
// asks the arr to search again:
//   · at most once per RESEARCH_MIN_SEC (default 600 s = 10 min) per title / episode,
//   · at most RESEARCH_MAX_TRIES (default 6) times per RESEARCH_WINDOW_H (default 24 h), then it stops until the window ends,
//   · never while the arr is already downloading it (a queue row that is not failed),
//   · a queue row that failed validation is first blocklisted and removed (so the same release is not picked again),
//   · only when every enabled indexer of that arr is Usenet (a torrent indexer anywhere → no search, fail closed).
// It only calls the arr's own search command (MoviesSearch / EpisodeSearch): the indexers, quotas and rate limits stay the arr's.
import type { ArrEndpoint } from './arrstatus';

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

export type ResearchOutcome = 'searched' | 'downloading' | 'rate-limited' | 'gave-up' | 'not-wanted' | 'not-usenet' | 'unknown' | 'off' | 'error';

interface QueueRow {
  id: number;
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
  searches = 0;

  constructor(private cfg: ResearchConfig, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  get enabled(): boolean {
    return !!(this.cfg.radarr || this.cfg.sonarr) && this.cfg.maxTries > 0;
  }

  private async call<T>(e: ArrEndpoint, method: 'GET' | 'POST' | 'DELETE', path: string, query: Record<string, string | number | boolean> = {}, body?: unknown): Promise<T> {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    const r = await this.fetchImpl(`${e.url}${path}${qs.size ? `?${qs}` : ''}`, {
      method,
      headers: { 'X-Api-Key': e.apiKey, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`${method} ${path} → HTTP ${r.status}`);
    const text = await r.text();
    return (text ? JSON.parse(text) : undefined) as T;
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

  /** reserve a try for `key`; false when it was searched less than minGap ago or the window's tries are used up */
  private reserve(key: string): 'ok' | 'rate-limited' | 'gave-up' {
    const t = this.now();
    let s = this.tries.get(key);
    if (s && t - s.first > this.cfg.windowMs) s = undefined;
    if (s && t - s.last < this.cfg.minGapMs) return 'rate-limited';
    if (s && s.n >= this.cfg.maxTries) return 'gave-up';
    if (this.tries.size > 5000) this.tries.delete(this.tries.keys().next().value as string);
    this.tries.set(key, { first: s?.first ?? t, last: t, n: (s?.n ?? 0) + 1 });
    return 'ok';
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

  /** a film that is wanted and has no file: search again (Radarr's MoviesSearch) */
  async movie(tmdbId: number): Promise<ResearchOutcome> {
    const e = this.cfg.radarr;
    if (!e || !this.enabled) return 'off';
    const key = `movie:${tmdbId}`;
    const pk = this.peek(key);
    if (pk !== 'ok') return pk;
    try {
      const m = (await this.call<{ id: number; monitored?: boolean; hasFile?: boolean }[]>(e, 'GET', '/api/v3/movie', { tmdbId }))[0];
      if (!m) return 'unknown';
      if (!m.monitored || m.hasFile) return 'not-wanted';
      const { live } = await this.cleanQueue(e, { movieIds: m.id }, (r) => r.movieId === m.id);
      if (live) return 'downloading';
      if (!(await this.usenetOnly(e))) return 'not-usenet';
      const gate = this.reserve(key);
      if (gate !== 'ok') return gate;
      await this.call(e, 'POST', '/api/v3/command', {}, { name: 'MoviesSearch', movieIds: [m.id] });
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
    const pk = this.peek(key);
    if (pk !== 'ok') return pk;
    try {
      const { live } = await this.cleanQueue(e, { seriesIds: seriesId }, (r) => r.seriesId === seriesId && (r.episodeId === undefined || ids.includes(r.episodeId)));
      if (live) return 'downloading';
      if (!(await this.usenetOnly(e))) return 'not-usenet';
      const gate = this.reserve(key);
      if (gate !== 'ok') return gate;
      await this.call(e, 'POST', '/api/v3/command', {}, { name: 'EpisodeSearch', episodeIds: ids });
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
    try {
      const s = (await this.call<{ id: number; tmdbId?: number; monitored?: boolean }[]>(e, 'GET', '/api/v3/series')).find((x) => x.tmdbId === tmdbId);
      if (!s || s.monitored === false) return 'unknown';
      const eps = await this.call<{ id: number; monitored?: boolean; hasFile?: boolean; airDateUtc?: string | null }[]>(e, 'GET', '/api/v3/episode', { seriesId: s.id });
      const t = this.now();
      const wanted = eps.filter((x) => x.monitored && !x.hasFile && (!x.airDateUtc || Date.parse(x.airDateUtc) <= t)).map((x) => x.id);
      return await this.episodes(s.id, wanted);
    } catch {
      return 'error';
    }
  }
}
