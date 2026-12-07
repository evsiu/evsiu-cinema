// Radarr / Sonarr read-outs for honest "Preparing" states (shared/prepare-stage.ts). Read-only, X-Api-Key, 4 s
// timeout, short caches so a page polling every 2–10 s costs Radarr/Sonarr ~1 request per resource per 3 s.
// Endpoints and query parameters as in contracts/radarr-openapi.json / sonarr-openapi.json (tests/contract/arr.test.ts).
//
// Config: RADARR_URL / RADARR_API_KEY and SONARR_URL / SONARR_API_KEY (the same as the keep tag), plus optional
// RADARR_4K_URL / RADARR_4K_API_KEY and SONARR_4K_URL / SONARR_4K_API_KEY for the Best-quality lane's servers.
import { episodeGate, movieGate, type RadarrMovieDates, type SonarrEpisodeDates } from '../../../shared/release-gate';
import type { ArrCommand, ArrHealth, ArrHistoryItem, ArrQueueItem, ArrSnapshot } from '../../../shared/prepare-stage';

export interface ArrEndpoint {
  url: string;
  apiKey: string;
}
export interface ArrStatusConfig {
  radarr?: ArrEndpoint;
  sonarr?: ArrEndpoint;
  radarr4k?: ArrEndpoint;
  sonarr4k?: ArrEndpoint;
}

const ep = (url?: string, key?: string): ArrEndpoint | undefined => (url && key ? { url: url.replace(/\/$/, ''), apiKey: key } : undefined);

export function arrStatusConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ArrStatusConfig {
  return {
    radarr: ep(env.RADARR_URL, env.RADARR_API_KEY),
    sonarr: ep(env.SONARR_URL, env.SONARR_API_KEY),
    radarr4k: ep(env.RADARR_4K_URL, env.RADARR_4K_API_KEY),
    sonarr4k: ep(env.SONARR_4K_URL, env.SONARR_4K_API_KEY),
  };
}

const SEARCH_CMDS = new Set(['MoviesSearch', 'MissingMoviesSearch', 'SeriesSearch', 'SeasonSearch', 'EpisodeSearch', 'MissingEpisodeSearch']);

export class ArrStatus {
  private cache = new Map<string, { at: number; p: Promise<unknown> }>();
  constructor(readonly cfg: ArrStatusConfig, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  /** forget cached reads (tests; an admin "refresh") */
  flush(): void {
    this.cache.clear();
  }

  get enabled(): boolean {
    return !!(this.cfg.radarr || this.cfg.sonarr);
  }

  private get<T>(e: ArrEndpoint, path: string, query: Record<string, string | number | boolean | number[] | undefined> = {}, ttlMs = 3000): Promise<T> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue;
      // arrays as repeated keys (ASP.NET binds movieIds=1&movieIds=2)
      if (Array.isArray(v)) for (const x of v) qs.append(k, String(x));
      else qs.set(k, String(v));
    }
    const q = qs.toString();
    const url = `${e.url}${path}${q ? `?${q}` : ''}`;
    const hit = this.cache.get(url);
    if (hit && this.now() - hit.at < ttlMs) return hit.p as Promise<T>;
    const p = (async () => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4000);
      try {
        const r = await this.fetchImpl(url, { headers: { 'X-Api-Key': e.apiKey, accept: 'application/json' }, signal: ctl.signal });
        if (!r.ok) throw new Error(`${path} → HTTP ${r.status}`);
        return (await r.json()) as T;
      } finally {
        clearTimeout(timer);
      }
    })();
    this.cache.set(url, { at: this.now(), p });
    p.catch(() => this.cache.delete(url));
    if (this.cache.size > 500) for (const [k, v] of this.cache) if (this.now() - v.at > 60_000) this.cache.delete(k);
    return p;
  }

  private lastGood = new Map<string, { at: number; v: unknown }>();
  /**
   * A read that decorates the answer (health, running commands): on an error the previous good answer for the same URL is used for up to
   * `maxStaleMs` (a 503 blip must not turn "indexers down" into "all fine", or a running search into "no search"), else `fallback`.
   * The core reads (movie / series lookup, queue, history) are NOT soft: they throw, and the caller keeps the last good STATE instead.
   */
  private async soft<T>(e: ArrEndpoint, path: string, query: Record<string, string | number | boolean | number[] | undefined>, ttlMs: number, fallback: T, maxStaleMs = 5 * 60_000): Promise<T> {
    const key = `${e.url}${path}`;
    try {
      const v = await this.get<T>(e, path, query, ttlMs);
      this.lastGood.set(key, { at: this.now(), v });
      if (this.lastGood.size > 200) this.lastGood.delete(this.lastGood.keys().next().value as string);
      return v;
    } catch {
      this.counters.softErrors++;
      const g = this.lastGood.get(key);
      return g && this.now() - g.at < maxStaleMs ? (g.v as T) : fallback;
    }
  }

  /** read failures seen (admin / tests): `coreErrors` made snapshot() throw (the caller holds the last good state) */
  counters = { softErrors: 0, coreErrors: 0 };

  /**
   * what Radarr (movie) or Sonarr (tv) know about this TMDB id right now; null when that app isn't configured.
   * THROWS (ArrReadError) when a core read fails (timeout, network, 4xx/5xx): that is "not known right now", never an empty queue.
   */
  async snapshot(kind: 'movie' | 'tv', tmdbId: number, lane: 'now' | 'best' = 'now', episode?: { season: number; episode: number }): Promise<ArrSnapshot | null> {
    const e = kind === 'movie' ? (lane === 'best' ? this.cfg.radarr4k : undefined) ?? this.cfg.radarr : (lane === 'best' ? this.cfg.sonarr4k : undefined) ?? this.cfg.sonarr;
    if (!e) return null;
    const health = this.soft<ArrHealth[]>(e, '/api/v3/health', {}, 30_000, []);
    const commands = this.soft<(ArrCommand & { body?: Record<string, unknown> })[]>(e, '/api/v3/command', {}, 3000, []);
    try {
      return await this.snapshotCore(kind, tmdbId, episode, e, health, commands);
    } catch (err) {
      this.counters.coreErrors++;
      throw err instanceof ArrReadError ? err : new ArrReadError(e.url.includes('radarr') || kind === 'movie' ? 'Radarr' : 'Sonarr', err);
    }
  }

  private async snapshotCore(kind: 'movie' | 'tv', tmdbId: number, episode: { season: number; episode: number } | undefined, e: ArrEndpoint, health: Promise<ArrHealth[]>, commands: Promise<(ArrCommand & { body?: Record<string, unknown> })[]>): Promise<ArrSnapshot> {
    if (kind === 'movie') {
      const movies = await this.get<({ id: number; tmdbId: number } & RadarrMovieDates)[]>(e, '/api/v3/movie', { tmdbId }, 10_000);
      const m = movies.find((x) => x.tmdbId === tmdbId);
      if (!m) return { app: 'radarr', known: false, queue: [], history: [], health: await health, now: this.now() };
      const [queue, history, cmds] = await Promise.all([
        this.get<{ records?: ArrQueueItem[] }>(e, '/api/v3/queue', { movieIds: [m.id], pageSize: 20 }).then((r) => r.records ?? []),
        this.get<ArrHistoryItem[]>(e, '/api/v3/history/movie', { movieId: m.id }),
        commands,
      ]);
      const search = latest(cmds.filter((c) => SEARCH_CMDS.has(c.name ?? '') && ids(c.body?.movieIds).includes(m.id)));
      const gate = movieGate(m, this.now());
      return { app: 'radarr', known: true, hasFile: m.hasFile, queue, history, search, unreleased: gate.unreleased ? { date: gate.date } : undefined, health: await health, now: this.now() };
    }
    // Sonarr: series by TMDB id (v4 has tmdbId on SeriesResource; the list is cached for a minute)
    const all = await this.get<{ id: number; tmdbId?: number; tvdbId?: number }[]>(e, '/api/v3/series', {}, 60_000);
    const s = all.find((x) => x.tmdbId === tmdbId);
    if (!s) return { app: 'sonarr', known: false, queue: [], history: [], health: await health, now: this.now() };
    // one episode (Up Next / Play on an episode): its own queue items, history and EpisodeSearch — a series-wide view never sees
    // an EpisodeSearch (its body has episodeIds, not seriesId) and so sat on "Searching indexers" forever when nothing was found
    const epRow = episode ? await this.get<({ id: number; seasonNumber: number; episodeNumber: number } & SonarrEpisodeDates)[]>(e, '/api/v3/episode', { seriesId: s.id, seasonNumber: episode.season }, 10_000).then((r) => r.find((x) => x.episodeNumber === episode.episode)) : undefined;
    const [queue0, history0, cmds] = await Promise.all([
      this.get<{ records?: ArrQueueItem[] }>(e, '/api/v3/queue', { seriesIds: [s.id], pageSize: 50 }).then((r) => r.records ?? []),
      this.get<ArrHistoryItem[]>(e, '/api/v3/history/series', epRow ? { seriesId: s.id, seasonNumber: episode!.season } : { seriesId: s.id }),
      commands,
    ]);
    if (epRow) {
      const queue = queue0.filter((x) => x.episodeId === epRow.id);
      const history = history0.filter((x) => x.episodeId === epRow.id);
      const search = latest(cmds.filter((c) => SEARCH_CMDS.has(c.name ?? '') && (ids(c.body?.episodeIds).includes(epRow.id) || c.body?.seriesId === s.id || ids(c.body?.seriesIds).includes(s.id))));
      const gate = episodeGate(epRow, this.now());
      return { app: 'sonarr', known: true, queue, history, search, episodeScoped: true, unreleased: gate.unreleased ? { date: gate.date } : undefined, health: await health, now: this.now() };
    }
    const queue = queue0;
    const history = history0;
    const search = latest(cmds.filter((c) => SEARCH_CMDS.has(c.name ?? '') && (c.body?.seriesId === s.id || (Array.isArray(c.body?.seriesIds) && ids(c.body?.seriesIds).includes(s.id)))));
    return { app: 'sonarr', known: true, queue, history, search, health: await health, now: this.now() };
  }
}

/** a core read of Radarr / Sonarr failed (timeout, connection error, HTTP 4xx/5xx): the answer is unknown, not empty */
export class ArrReadError extends Error {
  constructor(readonly app: 'Radarr' | 'Sonarr', cause: unknown) {
    super(`${app} did not answer: ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 200));
    this.name = 'ArrReadError';
  }
  /** a plain-language reason for the screen */
  get reason(): string {
    const m = /HTTP (\d{3})/.exec(this.message);
    if (m) return `${this.app} answered ${m[1]}`;
    return /abort|timeout|timed out/i.test(this.message) ? `${this.app} timed out` : `${this.app} is not reachable`;
  }
}

const ids = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number) : []);
const latest = (cs: ArrCommand[]): ArrCommand | undefined => cs.sort((a, b) => (Date.parse(b.queued ?? '') || 0) - (Date.parse(a.queued ?? '') || 0))[0];
