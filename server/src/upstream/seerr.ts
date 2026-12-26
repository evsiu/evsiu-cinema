// Seerr (Overseerr-compatible API v1) client. Every path/param/body used here is checked against
// contracts/seerr-api.yml by tests/contract/seerr-spec.test.ts. Auth: X-Api-Key + X-Api-User (act as that user;
// supported by server/middleware/auth.ts but missing from the OpenAPI spec).
import type { SeerrMediaInfoLike } from '../../../shared/availability';
import { CircuitBreaker, envNum, limiter } from '../speed';

export interface SeerrMediaInfo extends SeerrMediaInfoLike {
  id?: number;
  tmdbId?: number;
  tvdbId?: number | null;
  mediaType?: 'movie' | 'tv';
  /** present in real responses (server/entity/Media.ts) though not in the OpenAPI schema */
  jellyfinMediaId?: string | null;
  jellyfinMediaId4k?: string | null;
  downloadStatus4k?: SeerrMediaInfoLike['downloadStatus'];
}

export interface SeerrMovieResult {
  id: number;
  mediaType: 'movie';
  title: string;
  originalTitle?: string;
  releaseDate?: string;
  overview?: string;
  posterPath?: string | null;
  backdropPath?: string | null;
  genreIds?: number[];
  popularity?: number;
  voteAverage?: number;
  voteCount?: number;
  originalLanguage?: string;
  adult?: boolean;
  mediaInfo?: SeerrMediaInfo;
}

export interface SeerrTvResult {
  id: number;
  mediaType: 'tv';
  name: string;
  originalName?: string;
  firstAirDate?: string;
  overview?: string;
  posterPath?: string | null;
  backdropPath?: string | null;
  genreIds?: number[];
  popularity?: number;
  voteAverage?: number;
  voteCount?: number;
  originalLanguage?: string;
  mediaInfo?: SeerrMediaInfo;
}

export interface SeerrPersonResult {
  id: number;
  mediaType: 'person';
  name: string;
  profilePath?: string | null;
  popularity?: number;
  knownForDepartment?: string;
  knownFor?: (SeerrMovieResult | SeerrTvResult)[];
}

export type SeerrResult = SeerrMovieResult | SeerrTvResult | SeerrPersonResult;

export interface SeerrPage<T> {
  page: number;
  totalPages: number;
  totalResults: number;
  results: T[];
}

export interface SeerrCast {
  id: number;
  name: string;
  character?: string;
  profilePath?: string | null;
  order?: number;
}
export interface SeerrCrew {
  id: number;
  name: string;
  job?: string;
  department?: string;
  profilePath?: string | null;
}

/** TMDB videos as Seerr maps them (server/models/common.ts mapVideos): no language, "official" or date fields */
export interface SeerrRelatedVideo {
  url?: string;
  key?: string;
  name?: string;
  size?: number;
  type?: 'Clip' | 'Teaser' | 'Trailer' | 'Featurette' | 'Opening Credits' | 'Behind the Scenes' | 'Bloopers' | string;
  site?: 'YouTube' | string;
}

/** the extra TMDB fields Seerr's movie / tv details carry (shared/facts.ts reads them) */
export interface SeerrDetailExtras {
  status?: string;
  originalTitle?: string;
  originalName?: string;
  homepage?: string;
  voteCount?: number;
  budget?: number;
  revenue?: number;
  keywords?: { id: number; name: string }[];
  productionCompanies?: { id: number; name: string }[];
  productionCountries?: { iso_3166_1?: string; name?: string }[];
  spokenLanguages?: { iso_639_1?: string; name?: string; englishName?: string }[];
  networks?: { id: number; name: string }[];
  nextEpisodeToAir?: { seasonNumber?: number; episodeNumber?: number; airDate?: string; name?: string } | null;
  lastEpisodeToAir?: { airDate?: string } | null;
  numberOfSeasons?: number;
  numberOfEpisodes?: number;
  inProduction?: boolean;
  type?: string;
}

export interface SeerrMovieDetails extends SeerrDetailExtras {
  relatedVideos?: SeerrRelatedVideo[];
  id: number;
  title: string;
  overview?: string;
  tagline?: string;
  releaseDate?: string;
  runtime?: number;
  posterPath?: string | null;
  backdropPath?: string | null;
  genres?: { id: number; name: string }[];
  voteAverage?: number;
  popularity?: number;
  originalLanguage?: string;
  releases?: { results?: { iso_3166_1?: string; release_dates?: { certification?: string; type?: number; release_date?: string }[] }[] };
  credits?: { cast?: SeerrCast[]; crew?: SeerrCrew[] };
  /** where it streams (TMDB / JustWatch), one row per country */
  watchProviders?: { iso_3166_1?: string; flatrate?: { name?: string }[] }[];
  collection?: { id: number; name: string } | null;
  externalIds?: { imdbId?: string; tvdbId?: number };
  mediaInfo?: SeerrMediaInfo;
}

export interface SeerrSeason {
  id?: number;
  seasonNumber: number;
  name?: string;
  overview?: string;
  episodeCount?: number;
  airDate?: string | null;
  posterPath?: string | null;
  episodes?: { id: number; episodeNumber: number; seasonNumber: number; name: string; overview?: string; stillPath?: string | null; airDate?: string | null }[];
}

export interface SeerrTvDetails extends SeerrDetailExtras {
  /** present in real responses (server/models/Tv.ts mapTvDetails) though not in the OpenAPI TvDetails schema */
  relatedVideos?: SeerrRelatedVideo[];
  id: number;
  name: string;
  overview?: string;
  tagline?: string;
  firstAirDate?: string;
  episodeRunTime?: number[];
  posterPath?: string | null;
  backdropPath?: string | null;
  genres?: { id: number; name: string }[];
  voteAverage?: number;
  popularity?: number;
  originalLanguage?: string;
  contentRatings?: { results?: { iso_3166_1?: string; rating?: string }[] };
  seasons?: SeerrSeason[];
  credits?: { cast?: SeerrCast[]; crew?: SeerrCrew[] };
  createdBy?: { id: number; name: string; profilePath?: string | null }[];
  externalIds?: { tvdbId?: number; imdbId?: string };
  mediaInfo?: SeerrMediaInfo;
}

export interface SeerrPersonDetails {
  id: number;
  name: string;
  biography?: string;
  birthday?: string;
  deathday?: string | null;
  placeOfBirth?: string;
  alsoKnownAs?: string[];
  imdbId?: string;
  homepage?: string;
  knownForDepartment?: string;
  profilePath?: string | null;
}

export interface SeerrCredit {
  id: number;
  mediaType: 'movie' | 'tv';
  title?: string;
  name?: string;
  releaseDate?: string;
  firstAirDate?: string;
  posterPath?: string | null;
  backdropPath?: string | null;
  genreIds?: number[];
  overview?: string;
  popularity?: number;
  voteAverage?: number;
  voteCount?: number;
  originalLanguage?: string;
  character?: string;
  job?: string;
  department?: string;
  /** TV: episodes this person is in (TMDB combined_credits `episode_count`; Seerr passes it through, checked 9 Dec 2026) */
  episodeCount?: number;
  /** TV: the air date of this person's first episode. TMDB only: Seerr drops it (checked 9 Dec 2026) */
  firstCreditAirDate?: string;
  mediaInfo?: SeerrMediaInfo;
}

export interface SeerrRequest {
  id: number;
  status: number;
  media?: SeerrMediaInfo;
  createdAt?: string;
}

export interface SeerrUser {
  id: number;
  username?: string;
  email?: string;
  displayName?: string;
  /** present in real responses, not in the OpenAPI User schema */
  jellyfinUsername?: string;
  jellyfinUserId?: string;
}

export interface SeerrWatchlistItem {
  tmdbId: number;
  /** code returns `mediaType`; the OpenAPI schema says `type` */
  mediaType?: 'movie' | 'tv';
  type?: string;
  title?: string;
}

export class SeerrError extends Error {
  constructor(public status: number, public path: string, message: string) {
    super(message);
  }
}

export interface SeerrCall {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  userId?: number;
}

export interface SeerrClientOptions {
  /** read timeout (ms): a TMDB-backed call normally answers in 150–600 ms; writes get `writeTimeoutMs` */
  timeoutMs?: number;
  writeTimeoutMs?: number;
  /** at most this many Seerr calls in flight (Seerr → TMDB fan-out of a cold page) */
  concurrency?: number;
  /** consecutive failures (timeouts, network errors, 5xx) that open the circuit, and for how long */
  breakerFailures?: number;
  breakerOpenMs?: number;
}

export function seerrOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): SeerrClientOptions {
  return {
    timeoutMs: envNum(env, 'SEERR_TIMEOUT_MS', 6000),
    writeTimeoutMs: envNum(env, 'SEERR_WRITE_TIMEOUT_MS', 20_000),
    concurrency: envNum(env, 'SEERR_CONCURRENCY', 12),
    breakerFailures: envNum(env, 'SEERR_BREAKER_FAILURES', 5),
    breakerOpenMs: envNum(env, 'SEERR_BREAKER_OPEN_MS', 20_000),
  };
}

export class SeerrClient {
  /** open after repeated timeouts / 5xx: calls fail at once and pages fall back to cached data */
  readonly breaker: CircuitBreaker;
  private lim: <T>(fn: () => Promise<T>) => Promise<T>;
  private o: Required<SeerrClientOptions>;
  constructor(private base: string, private apiKey: string, private fetchImpl: typeof fetch = fetch, o: SeerrClientOptions = {}) {
    this.o = { timeoutMs: 6000, writeTimeoutMs: 20_000, concurrency: 12, breakerFailures: 5, breakerOpenMs: 20_000, ...o };
    this.breaker = new CircuitBreaker('Seerr', this.o.breakerFailures, this.o.breakerOpenMs);
    this.lim = limiter(Math.max(1, this.o.concurrency));
  }

  /** requests sent to Seerr (which asks TMDB for discover / search / details): per minute, kept for an hour, for the audit log */
  private perMinute = new Map<number, number>();
  private sent = 0;
  /** how hard Seerr (so TMDB) is being asked: total since start, the last hour, and the busiest minute of that hour */
  callStats(now = Date.now()): { total: number; lastHour: number; peakPerMinute: number } {
    const cur = Math.floor(now / 60_000);
    let lastHour = 0;
    let peak = 0;
    for (const [m, n] of this.perMinute) {
      if (cur - m >= 60) this.perMinute.delete(m);
      else {
        lastHour += n;
        peak = Math.max(peak, n);
      }
    }
    return { total: this.sent, lastHour, peakPerMinute: peak };
  }

  async call<T>({ method, path, query, body, userId }: SeerrCall): Promise<T> {
    this.sent++;
    const bucket = Math.floor(Date.now() / 60_000);
    this.perMinute.set(bucket, (this.perMinute.get(bucket) ?? 0) + 1);
    const url = new URL(`${this.base}/api/v1${path}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    // Seerr's /search rejects '+' for a space (400); %20 is understood everywhere
    url.search = url.search.replace(/\+/g, '%20');
    const headers: Record<string, string> = { 'X-Api-Key': this.apiKey, Accept: 'application/json' };
    if (userId !== undefined) headers['X-Api-User'] = String(userId);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    this.breaker.before();
    const timeout = method === 'GET' ? this.o.timeoutMs : this.o.writeTimeoutMs;
    return this.lim(async () => {
      let res: Response;
      let text: string;
      try {
        res = await this.fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: timeout > 0 ? AbortSignal.timeout(timeout) : undefined });
        text = await res.text();
      } catch (e) {
        this.breaker.failure();
        const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
        throw new SeerrError(timedOut ? 504 : 502, path, timedOut ? `Seerr ${method} ${path} timed out after ${timeout} ms` : `Seerr ${method} ${path}: ${(e as Error).message}`);
      }
      if (res.status >= 500) this.breaker.failure();
      else this.breaker.success();
      if (!res.ok) throw new SeerrError(res.status, path, `Seerr ${method} ${path} → ${res.status} ${text}`.trim());
      if (res.status === 204) return undefined as T;
      return (text ? JSON.parse(text) : undefined) as T;
    });
  }

  search(query: string, userId?: number, page = 1) {
    // Seerr's own docs: the query must be URL-encoded; URLSearchParams handles it
    return this.call<SeerrPage<SeerrResult>>({ method: 'GET', path: '/search', query: { query, page }, userId });
  }
  /** TMDB keyword ids ("time travel") and production companies ("pixar") for the discover filters */
  searchKeyword(query: string, userId?: number) {
    return this.call<SeerrPage<{ id: number; name: string }>>({ method: 'GET', path: '/search/keyword', query: { query }, userId });
  }
  searchCompany(query: string, userId?: number) {
    return this.call<SeerrPage<{ id: number; name: string }>>({ method: 'GET', path: '/search/company', query: { query }, userId });
  }
  trending(userId?: number, page = 1) {
    return this.call<SeerrPage<SeerrResult>>({ method: 'GET', path: '/discover/trending', query: { page }, userId });
  }
  discoverMovies(params: Record<string, string | number>, userId?: number) {
    return this.call<SeerrPage<SeerrMovieResult>>({ method: 'GET', path: '/discover/movies', query: params, userId });
  }
  discoverTv(params: Record<string, string | number>, userId?: number) {
    return this.call<SeerrPage<SeerrTvResult>>({ method: 'GET', path: '/discover/tv', query: params, userId });
  }
  upcomingMovies(userId?: number) {
    return this.call<SeerrPage<SeerrMovieResult>>({ method: 'GET', path: '/discover/movies/upcoming', userId });
  }
  /** watch providers for a region (TMDB data powered by JustWatch): resolve service ids by name, never hardcode them */
  watchProviders(kind: 'movie' | 'tv', watchRegion: string) {
    return this.call<{ id: number; name: string; logoPath?: string; displayPriority?: number }[]>({ method: 'GET', path: `/watchproviders/${kind === 'movie' ? 'movies' : 'tv'}`, query: { watchRegion } });
  }
  movie(id: number, userId?: number) {
    return this.call<SeerrMovieDetails>({ method: 'GET', path: `/movie/${id}`, userId });
  }
  tv(id: number, userId?: number) {
    return this.call<SeerrTvDetails>({ method: 'GET', path: `/tv/${id}`, userId });
  }
  season(tvId: number, n: number, userId?: number) {
    return this.call<SeerrSeason>({ method: 'GET', path: `/tv/${tvId}/season/${n}`, userId });
  }
  recommendations(kind: 'movie' | 'tv', id: number, userId?: number, page?: number) {
    return this.call<SeerrPage<SeerrMovieResult | SeerrTvResult>>({ method: 'GET', path: `/${kind}/${id}/recommendations`, ...(page ? { query: { page } } : {}), userId });
  }
  similar(kind: 'movie' | 'tv', id: number, userId?: number) {
    return this.call<SeerrPage<SeerrMovieResult | SeerrTvResult>>({ method: 'GET', path: `/${kind}/${id}/similar`, userId });
  }
  /** a TMDB movie collection and every part of it (with mediaInfo, so availability is known) */
  collection(id: number, userId?: number) {
    return this.call<{ id: number; name: string; overview?: string; posterPath?: string | null; backdropPath?: string | null; parts?: SeerrMovieResult[] }>({ method: 'GET', path: `/collection/${id}`, userId });
  }
  person(id: number, userId?: number) {
    return this.call<SeerrPersonDetails>({ method: 'GET', path: `/person/${id}`, userId });
  }
  combinedCredits(id: number, userId?: number) {
    return this.call<{ id: number; cast: SeerrCredit[]; crew: SeerrCredit[] }>({ method: 'GET', path: `/person/${id}/combined_credits`, userId });
  }
  /** `tags` (Radarr/Sonarr tag ids) is read by Seerr's MediaRequest.request() but missing from the OpenAPI spec */
  createRequest(body: { mediaType: 'movie' | 'tv'; mediaId: number; seasons?: number[] | 'all'; is4k?: boolean; tvdbId?: number; tags?: number[] }, userId?: number) {
    return this.call<SeerrRequest>({ method: 'POST', path: '/request', body, userId });
  }
  requests(query: { take?: number; skip?: number; filter?: string; requestedBy?: number; sort?: string }, userId?: number) {
    return this.call<{ pageInfo?: unknown; results: SeerrRequest[] }>({ method: 'GET', path: '/request', query, userId });
  }
  /** Seerr's media records (one per title it tracks), `filter`: pending / processing / available / partial / allavailable / deleted / all */
  media(query: { take?: number; skip?: number; filter?: string; sort?: string }) {
    return this.call<{ pageInfo?: { pages?: number; results?: number }; results: SeerrMediaInfo[] }>({ method: 'GET', path: '/media', query });
  }
  /** titles blocked from requests (Seerr calls it /blocklist; releases before the rename answer /blacklist) */
  async blocklist(query: { take?: number; skip?: number }) {
    try {
      return await this.call<{ pageInfo?: { pages?: number }; results: { tmdbId?: number; mediaType?: 'movie' | 'tv' }[] }>({ method: 'GET', path: '/blocklist', query });
    } catch (e) {
      if (!(e instanceof SeerrError) || e.status !== 404) throw e;
      return this.call<{ pageInfo?: { pages?: number }; results: { tmdbId?: number; mediaType?: 'movie' | 'tv' }[] }>({ method: 'GET', path: '/blacklist', query });
    }
  }
  users(q: string) {
    return this.call<{ pageInfo?: unknown; results: SeerrUser[] }>({ method: 'GET', path: '/user', query: { q, take: 50 } });
  }
  watchlist(userId: number, page = 1) {
    return this.call<SeerrPage<SeerrWatchlistItem>>({ method: 'GET', path: `/user/${userId}/watchlist`, query: { page }, userId });
  }
  addToWatchlist(body: { tmdbId: number; mediaType: 'movie' | 'tv'; title?: string }, userId?: number) {
    return this.call<unknown>({ method: 'POST', path: '/watchlist', body, userId });
  }
  removeFromWatchlist(tmdbId: number, mediaType: 'movie' | 'tv', userId?: number) {
    return this.call<void>({ method: 'DELETE', path: `/watchlist/${tmdbId}`, query: { mediaType }, userId });
  }

  // ---------- round 5: profiles ----------
  /** POST /user/import-from-jellyfin — create Seerr users for these Jellyfin users (returns the new users) */
  importFromJellyfin(jellyfinUserIds: string[]) {
    return this.call<SeerrUser[]>({ method: 'POST', path: '/user/import-from-jellyfin', body: { jellyfinUserIds } });
  }
  /** GET /user/jellyfin/{jellyfinUserId} */
  userByJellyfinId(jellyfinUserId: string) {
    return this.call<SeerrUser>({ method: 'GET', path: `/user/jellyfin/${jellyfinUserId}` });
  }
  /** POST /user/{userId}/settings/main — request quotas (null = Seerr's global default) */
  setQuotas(userId: number, q: { movieQuotaLimit?: number | null; movieQuotaDays?: number | null; tvQuotaLimit?: number | null; tvQuotaDays?: number | null }) {
    return this.call<unknown>({ method: 'POST', path: `/user/${userId}/settings/main`, body: q });
  }
  /** DELETE /request/{requestId} (the ephemeral library: a title that left the NAS forgets its requests) */
  deleteRequest(requestId: number) {
    return this.call<void>({ method: 'DELETE', path: `/request/${requestId}` });
  }
  /** DELETE /media/{mediaId} — Seerr forgets the title's availability, so it shows (and can be requested) again */
  deleteMedia(mediaId: number) {
    return this.call<void>({ method: 'DELETE', path: `/media/${mediaId}` });
  }
  /** DELETE /user/{userId} */
  deleteUser(userId: number) {
    return this.call<unknown>({ method: 'DELETE', path: `/user/${userId}` });
  }
}
