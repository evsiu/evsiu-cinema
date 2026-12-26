// Round 9 · availability from the truth. Seerr keeps saying "processing" for a film you removed / unmonitored in
// Radarr, a series you deleted in Sonarr or a download you cancelled, so every "Preparing" / "Requested" the BFF shows
// is checked against what Radarr / Sonarr actually do right now:
//   GET /api/v3/movie   (Radarr: tmdbId, monitored, hasFile)            ┐ one call each, the index is rebuilt at
//   GET /api/v3/series  (Sonarr: tmdbId, monitored, statistics)         │ most every 30 s (ARR_TRUTH_SEC) and only
//   GET /api/v3/queue   (both: movieId / seriesId of what's downloading) ┘ while someone uses the app
// Rules (Seerr DELETED / BLOCKLISTED / declined are already handled by availabilityFromSeerr):
//   · not in the arr at all                          → "Get" again (removed / series deleted)
//   · in the arr, nothing queued, nothing wanted     → "Get" again (unmonitored; queue item deleted and unmonitored)
//     (film: not monitored and no file; show: no monitored episode without a file)
//   · monitored and missing, or queued               → keep Seerr's preparing / requested
// The arr wins over Seerr. When a title's verdict changes, `onChange` lets the BFF drop its cached pages.
import type { Availability } from '../../../shared/types';
import type { ArrEndpoint } from './arrstatus';
import type { RadarrMovieDates } from '../../../shared/release-gate';
import { badgesFromArr, showBadgesFromArr, type ArrMediaInfo } from '../catalog/map';

export type Verdict = 'active' | 'stopped' | 'unknown';

interface MovieRow extends RadarrMovieDates {
  id: number;
  tmdbId?: number;
  monitored?: boolean;
  hasFile?: boolean;
  movieFile?: { mediaInfo?: ArrMediaInfo };
}
interface SeriesRow {
  id: number;
  tmdbId?: number;
  monitored?: boolean;
  statistics?: { episodeCount?: number; episodeFileCount?: number };
}
interface QueueRow {
  movieId?: number;
  seriesId?: number;
}

export interface TruthIndex {
  at: number;
  movies: Map<number, Verdict> | null;
  shows: Map<number, Verdict> | null;
  /** tmdbId → Radarr has a file on disk (every movie Radarr knows about) */
  movieFiles?: Map<number, boolean> | null;
  /** tmdbId → episode files Sonarr has on disk */
  showFiles?: Map<number, number> | null;
  /** tmdbId → Radarr's release dates (the same /movie list: no extra call); only movies Radarr knows */
  movieDates?: Map<number, RadarrMovieDates> | null;
  /** tmdbId → labels from Radarr's read of the file (4K, Dolby Vision, Atmos ...), same /movie list: no extra call */
  movieBadges?: Map<number, string[]> | null;
  /** tmdbId → Sonarr series id (to read a show's episode files when its page opens) */
  seriesIds?: Map<number, number> | null;
}

export class ArrTruth {
  private idx: TruthIndex | null = null;
  private loading: Promise<TruthIndex> | null = null;
  /** titles whose verdict changed in the last rebuild ("movie:123") */
  onChange?: (keys: string[]) => void;
  rebuilds = 0;
  /** rebuilds where an app's read failed (timeout, 5xx): its previous verdicts were kept, so a blip never turns "active" into "Get again" */
  failedReads = 0;
  /** consecutive rebuilds with a failed read, and since when */
  private failRun = 0;
  private failSince?: number;

  constructor(private cfg: { radarr?: ArrEndpoint; sonarr?: ArrEndpoint }, private fetchImpl: typeof fetch = fetch, private ttlMs = 30_000, private now: () => number = Date.now) {}

  get enabled(): boolean {
    return !!(this.cfg.radarr || this.cfg.sonarr);
  }

  private async get<T>(e: ArrEndpoint, path: string, query: Record<string, string | number> = {}): Promise<T> {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    const r = await this.fetchImpl(`${e.url}${path}${qs.size ? `?${qs}` : ''}`, { headers: { 'X-Api-Key': e.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`${path} → HTTP ${r.status}`);
    return (await r.json()) as T;
  }

  private async queueIds(e: ArrEndpoint, field: 'movieId' | 'seriesId'): Promise<Set<number>> {
    const q = await this.get<{ records?: QueueRow[] }>(e, '/api/v3/queue', { page: 1, pageSize: 500 });
    return new Set((q.records ?? []).map((r) => r[field]).filter((x): x is number => typeof x === 'number'));
  }

  private async build(): Promise<TruthIndex> {
    const movieFiles = new Map<number, boolean>();
    const showFiles = new Map<number, number>();
    const movieDates = new Map<number, RadarrMovieDates>();
    const movieBadges = new Map<number, string[]>();
    const seriesIds = new Map<number, number>();
    const movies = this.cfg.radarr
      ? (async () => {
          const e = this.cfg.radarr!;
          const [list, queued] = await Promise.all([this.get<MovieRow[]>(e, '/api/v3/movie'), this.queueIds(e, 'movieId')]);
          const m = new Map<number, Verdict>();
          for (const x of list) if (x.tmdbId) m.set(x.tmdbId, x.hasFile || queued.has(x.id) || x.monitored ? 'active' : 'stopped');
          for (const x of list) if (x.tmdbId) movieFiles.set(x.tmdbId, !!x.hasFile);
          for (const x of list) if (x.tmdbId) movieDates.set(x.tmdbId, { isAvailable: x.isAvailable, minimumAvailability: x.minimumAvailability, status: x.status, inCinemas: x.inCinemas, digitalRelease: x.digitalRelease, physicalRelease: x.physicalRelease, hasFile: x.hasFile });
          for (const x of list) if (x.tmdbId && x.hasFile && x.movieFile?.mediaInfo) movieBadges.set(x.tmdbId, badgesFromArr(x.movieFile.mediaInfo));
          return m;
        })().catch(() => null)
      : Promise.resolve(null);
    const shows = this.cfg.sonarr
      ? (async () => {
          const e = this.cfg.sonarr!;
          const [list, queued] = await Promise.all([this.get<SeriesRow[]>(e, '/api/v3/series'), this.queueIds(e, 'seriesId')]);
          const m = new Map<number, Verdict>();
          for (const x of list) {
            if (!x.tmdbId) continue;
            seriesIds.set(x.tmdbId, x.id);
            // statistics.episodeCount = monitored episodes (aired); minus those with files = still wanted
            const wanted = (x.statistics?.episodeCount ?? 0) - (x.statistics?.episodeFileCount ?? 0);
            showFiles.set(x.tmdbId, x.statistics?.episodeFileCount ?? 0);
            m.set(x.tmdbId, queued.has(x.id) || (x.monitored !== false && wanted > 0) ? 'active' : 'stopped');
          }
          return m;
        })().catch(() => null)
      : Promise.resolve(null);
    const [mv, sh] = await Promise.all([movies, shows]);
    return { at: this.now(), movies: mv, shows: sh, movieFiles: mv ? movieFiles : null, movieDates: mv ? movieDates : null, movieBadges: mv ? movieBadges : null, showFiles: sh ? showFiles : null, seriesIds: sh ? seriesIds : null };
  }

  /** the last rebuild had a failed read (the verdicts are the previous good ones); since when */
  degraded(): { since: number; failedReads: number } | undefined {
    return this.failSince === undefined ? undefined : { since: this.failSince, failedReads: this.failRun };
  }

  /** the index (rebuilt when older than the TTL; concurrent readers share one rebuild) */
  async index(force = false): Promise<TruthIndex | null> {
    if (!this.enabled) return null;
    if (!force && this.idx && this.now() - this.idx.at < this.ttlMs) return this.idx;
    this.loading ??= this.build()
      .then((next) => {
        this.rebuilds++;
        const prev = this.idx;
        // a failed read keeps the previous answer for that app (and its files / gates), and the next attempt comes sooner than the full TTL, with a
        // backoff (2 s, 4 s, 8 s ... up to the TTL), instead of waiting 30 s with a stale answer or retrying on every poll
        const failed = (this.cfg.radarr && !next.movies) || (this.cfg.sonarr && !next.shows);
        if (!next.movies && prev?.movies) { next.movies = prev.movies; next.movieFiles = prev.movieFiles ?? null; next.movieDates = prev.movieDates ?? null; next.movieBadges = prev.movieBadges ?? null; }
        if (!next.shows && prev?.shows) { next.shows = prev.shows; next.showFiles = prev.showFiles ?? null; next.seriesIds = prev.seriesIds ?? null; }
        if (failed) {
          this.failedReads++;
          this.failRun++;
          this.failSince ??= this.now();
          next.at = this.now() - Math.max(0, this.ttlMs - Math.min(this.ttlMs, 2000 * 2 ** (this.failRun - 1)));
        } else {
          this.failRun = 0;
          this.failSince = undefined;
        }
        this.idx = next;
        if (prev) {
          const changed: string[] = [];
          for (const [kind, a, b] of [['movie', prev.movies, next.movies], ['tv', prev.shows, next.shows]] as const) {
            if (!a || !b) continue;
            for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) changed.push(`${kind}:${k}`);
          }
          if (changed.length) this.onChange?.(changed);
        }
        return next;
      })
      .finally(() => (this.loading = null));
    return this.loading;
  }

  /**
   * A title Jellyfin lists although its arr has no file for it: deleted (or never imported) and the library row is a
   * ghost — Jellyfin can't remove an entry whose file lives on the streaming mount. Titles the arr doesn't know pass.
   */
  ghost(idx: TruthIndex | null, kind: 'movie' | 'tv', tmdbId: number): boolean {
    if (kind === 'movie') return idx?.movieFiles?.get(tmdbId) === false;
    return idx?.showFiles?.get(tmdbId) === 0;
  }

  /** Radarr's release dates of a movie (undefined: Radarr does not know it / is not configured) */
  releaseDates(idx: TruthIndex | null, tmdbId: number): RadarrMovieDates | undefined {
    return idx?.movieDates?.get(tmdbId);
  }

  private showBadgeCache = new Map<number, { at: number; badges: string[] }>();

  /**
   * A title's quality labels from Radarr / Sonarr's read of its file(s) (the page's fallback when Jellyfin never probed the
   * copy). Movies come from the index; a show reads its episode files once (GET /api/v3/episodefile?seriesId=, cached 10 min).
   */
  async badges(kind: 'movie' | 'tv', tmdbId: number): Promise<string[] | undefined> {
    const idx = await this.index().catch(() => null);
    if (kind === 'movie') return idx?.movieBadges?.get(tmdbId);
    const sid = idx?.seriesIds?.get(tmdbId);
    if (!sid || !this.cfg.sonarr || !idx?.showFiles?.get(tmdbId)) return undefined;
    const hit = this.showBadgeCache.get(sid);
    if (hit && this.now() - hit.at < 600_000) return hit.badges;
    try {
      const files = await this.get<{ mediaInfo?: ArrMediaInfo }[]>(this.cfg.sonarr, '/api/v3/episodefile', { seriesId: sid });
      const badges = showBadgesFromArr(files.map((f) => f.mediaInfo));
      if (this.showBadgeCache.size > 500) this.showBadgeCache.clear();
      this.showBadgeCache.set(sid, { at: this.now(), badges });
      return badges;
    } catch {
      return hit?.badges;
    }
  }

  /** the last index without waiting (null before the first rebuild) */
  peek(): TruthIndex | null {
    return this.idx;
  }

  verdict(idx: TruthIndex | null, kind: 'movie' | 'tv', tmdbId: number): Verdict {
    const m = kind === 'movie' ? idx?.movies : idx?.shows;
    if (!m) return 'unknown'; // that app isn't configured / not reachable: Seerr's word stands
    return m.get(tmdbId) ?? 'stopped';
  }

  /**
   * Seerr-derived availability corrected by the arr: a "preparing" / "requested" title the arr isn't fetching any more
   * becomes "Get" (ondemand) again. Ready / partial / ondemand / unavailable pass through.
   */
  correct(idx: TruthIndex | null, kind: 'movie' | 'tv', tmdbId: number, av: Availability): Availability {
    if (av.state !== 'preparing' && av.state !== 'requested') return av;
    // a request still waiting for approval isn't in the arr yet: that is expected
    if (av.state === 'requested') return av;
    // "Adding to library" = Seerr says available and Jellyfin hasn't scanned. It is only true while the arr still holds the
    // file (verdict active); an arr that was cleared (or never had it) means Seerr's record is stale: the title is Get again.
    return this.verdict(idx, kind, tmdbId) === 'stopped' ? { state: 'ondemand' } : av;
  }
}
