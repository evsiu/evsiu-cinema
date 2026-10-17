// TMDB v3, called directly from the browser for the demo (Settings → Connect TMDB). TMDB allows CORS, so a personal
// API key (v3, sent as `api_key`) or a v4 read-access token (sent as a Bearer header) is enough. The key lives only
// in this browser's localStorage (guarded), never in the built file.
//
// Types: TMDB's OpenAPI document is published on developer.themoviedb.org, which this build environment cannot reach,
// and no npm/GitHub package ships it; the response types come from `tmdb-ts` (MIT, a typed TMDB v3 wrapper) and the
// test fixtures are typed with them, so tsc checks fixtures against the same shapes. Real TMDB calls are unverified
// here (api.themoviedb.org is unreachable from this container) — see TESTING.md.
import type {
  Credits, Images, Movie, MovieDetails, PersonCombinedCredits, PersonDetails, ReleaseDates, Search, SeasonDetails, TrendingResults, TV, TvShowDetails, Videos, WatchProviderResult,
  MovieDiscoverResult, TvShowDiscoverResult, MultiSearchResult,
} from 'tmdb-ts';

export const TMDB_API = 'https://api.themoviedb.org/3';
export const TMDB_IMG = 'https://image.tmdb.org/t/p';

/** TV content ratings (append_to_response=content_ratings); not modelled by tmdb-ts */
export interface ContentRatings {
  results: { iso_3166_1: string; rating: string }[];
}
export type MovieFull = MovieDetails & { credits?: Credits; images?: Images; videos?: Videos; release_dates?: ReleaseDates; recommendations?: Search<Movie> };
export type TvFull = TvShowDetails & { credits?: Credits; images?: Images; videos?: Videos; content_ratings?: ContentRatings; recommendations?: Search<TV> };
export type PersonFull = PersonDetails & { combined_credits?: PersonCombinedCredits };

export class TmdbError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** v4 read tokens are JWTs (three base64url parts starting "eyJ"); v3 keys are 32 hex characters. */
export function credentialKind(key: string): 'v3' | 'v4' | null {
  const k = key.trim();
  if (/^[0-9a-f]{32}$/i.test(k)) return 'v3';
  if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(k)) return 'v4';
  return null;
}

export type Query = Record<string, string | number | boolean | undefined>;

export class TmdbClient {
  private cache = new Map<string, { at: number; p: Promise<unknown> }>();
  constructor(private key: string, private fetchImpl: typeof fetch = (...a) => fetch(...a), private base = TMDB_API, private ttlMs = 10 * 60_000) {}

  async get<T>(path: string, query: Query = {}): Promise<T> {
    const kind = credentialKind(this.key);
    if (!kind) throw new TmdbError(401, 'That doesn’t look like a TMDB API key or read-access token');
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    if (kind === 'v3') url.searchParams.set('api_key', this.key.trim());
    const key = url.toString();
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.p as Promise<T>;
    const p = this.fetchImpl(key, { headers: { Accept: 'application/json', ...(kind === 'v4' ? { Authorization: `Bearer ${this.key.trim()}` } : {}) } }).then(async (r) => {
      if (!r.ok) throw new TmdbError(r.status, `TMDB ${path} → ${r.status}`);
      return (await r.json()) as T;
    });
    this.cache.set(key, { at: Date.now(), p });
    p.catch(() => this.cache.delete(key));
    if (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value as string);
    return p;
  }

  /** a cheap authenticated call to validate the key */
  verify(): Promise<unknown> {
    return this.get('/configuration');
  }
  watchProviders(kind: 'movie' | 'tv', region: string) {
    return this.get<WatchProviderResult>(`/watch/providers/${kind}`, { watch_region: region });
  }
  discoverMovies(q: Query) {
    return this.get<MovieDiscoverResult>('/discover/movie', { include_adult: false, ...q });
  }
  discoverTv(q: Query) {
    return this.get<TvShowDiscoverResult>('/discover/tv', { include_adult: false, ...q });
  }
  trending() {
    return this.get<TrendingResults<'all'>>('/trending/all/day');
  }
  searchMulti(query: string) {
    return this.get<Search<MultiSearchResult>>('/search/multi', { query, include_adult: false });
  }
  searchMovie(query: string) {
    return this.get<Search<Movie>>('/search/movie', { query, include_adult: false });
  }
  searchTv(query: string) {
    return this.get<Search<TV>>('/search/tv', { query, include_adult: false });
  }
  movie(id: number) {
    return this.get<MovieFull>(`/movie/${id}`, { append_to_response: 'credits,images,videos,release_dates,recommendations', include_image_language: 'en,null' });
  }
  tv(id: number) {
    return this.get<TvFull>(`/tv/${id}`, { append_to_response: 'credits,images,videos,content_ratings,recommendations', include_image_language: 'en,null' });
  }
  season(id: number, n: number) {
    return this.get<SeasonDetails>(`/tv/${id}/season/${n}`);
  }
  person(id: number) {
    return this.get<PersonFull>(`/person/${id}`, { append_to_response: 'combined_credits' });
  }
}

export const img = (size: 'w185' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original', path?: string | null) => (path ? `${TMDB_IMG}/${size}${path}` : undefined);
