// TMDB read-only client for the filters Seerr's discover routes don't pass on: origin country ("British", "Korean"), several original
// languages at once, companies on series, people. Needs the free TMDB read-access token (TMDB_READ_TOKEN, the same one title logos use);
// without it search falls back to Seerr's discover (original language only). Results come back in Seerr's shape so every mapper is shared.
import { Agent, fetch as ufetch } from 'undici';
import type { SeerrMovieResult, SeerrPage, SeerrResult, SeerrTvResult } from './seerr';

// TMDB answers a warm connection in ~45 ms but a new one costs a TLS handshake (~150-300 ms from the NAS, measured 10 Dec). Node's default
// drops an idle connection after 4 s, so most searches paid it: keep a few connections open for a minute between searches.
// (24, not 8: one search asks for up to ~16 lists at once; with 8 sockets the rest queued behind the slowest, a cold "fargo" waited 750 ms)
// (48 since search's own text pages read TMDB too, 13 Dec: a typed word and its spelling twin ask ~40 pages at once)
const keepAlive = new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 120_000, connections: 48 });
/**
 * A read TMDB has not answered in this long is asked a second time and the first answer wins (the other is cancelled). TMDB answers in
 * 140-190 ms even 20 pages at once, but one page in 20-30 took 0.6-1.4 s (NAS, 13 Dec), and a search waits for its slowest page.
 */
export const TMDB_HEDGE_MS = 450;
const tmdbFetch = ((url: string | URL, init?: RequestInit) => ufetch(url, { ...(init as object), dispatcher: keepAlive } as Parameters<typeof ufetch>[1])) as unknown as typeof fetch;

type Raw = Record<string, unknown>;

export function tmdbToSeerr(r: Raw, media?: 'movie' | 'tv'): SeerrResult | null {
  const mt = (r.media_type as string | undefined) ?? media;
  const base = {
    id: Number(r.id), overview: (r.overview as string) ?? '', posterPath: (r.poster_path as string | null) ?? null, backdropPath: (r.backdrop_path as string | null) ?? null,
    genreIds: (r.genre_ids as number[]) ?? [], popularity: Number(r.popularity ?? 0), voteAverage: Number(r.vote_average ?? 0), voteCount: Number(r.vote_count ?? 0),
    originalLanguage: r.original_language as string | undefined, adult: !!r.adult,
  };
  if (mt === 'movie') return { ...base, mediaType: 'movie', title: String(r.title ?? r.original_title ?? ''), originalTitle: r.original_title as string, releaseDate: (r.release_date as string) || undefined } as SeerrMovieResult;
  if (mt === 'tv') return { ...base, mediaType: 'tv', name: String(r.name ?? r.original_name ?? ''), originalName: r.original_name as string, firstAirDate: (r.first_air_date as string) || undefined, originCountry: r.origin_country } as unknown as SeerrTvResult;
  if (mt === 'person') return { id: Number(r.id), mediaType: 'person', name: String(r.name ?? ''), profilePath: (r.profile_path as string | null) ?? null, popularity: Number(r.popularity ?? 0), knownForDepartment: r.known_for_department as string | undefined } as SeerrResult;
  return null;
}

export class TmdbClient {
  private cache = new Map<string, { at: number; v: unknown }>();
  /** reads under way: the same page asked twice at once (a search and its spelling twin, a list and the saga lookup) goes out once */
  private inflight = new Map<string, Promise<unknown>>();
  constructor(private token: string, private base = 'https://api.themoviedb.org/3', private fetchImpl: typeof fetch = tmdbFetch, private ttlMs = 10 * 60_000, private hedgeMs = TMDB_HEDGE_MS) {}

  private async get<T>(path: string, q: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`${this.base}${path}`);
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const key = url.toString();
    const hit = this.ttlMs > 0 ? this.cache.get(key) : undefined;
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.v as T;
    const running = this.inflight.get(key);
    if (running) return running as Promise<T>;
    const p = this.read<T>(url, path)
      .then((v) => {
        if (this.ttlMs > 0) {
          // (the caller keeps its own clock-aligned cache when ttlMs is 0)
          this.cache.set(key, { at: Date.now(), v });
          if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value as string);
        }
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** one read, asked again once if the first is slow (see TMDB_HEDGE_MS): whichever answers first, the other is cancelled */
  private read<T>(url: URL, path: string): Promise<T> {
    const one = (ctl: AbortController) =>
      this.fetchImpl(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' }, signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(6000)]) }).then(async (res) => {
        if (!res.ok) throw new Error(`TMDB ${path} → ${res.status}`);
        return (await res.json()) as T;
      });
    const a = new AbortController();
    if (!(this.hedgeMs > 0)) return one(a);
    const b = new AbortController();
    return new Promise<T>((resolve, reject) => {
      let left = 1;
      let done = false;
      let lastErr: unknown;
      const settle = (mine: AbortController, other: AbortController) => (p: Promise<T>) =>
        p.then(
          (v) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            other.abort();
            resolve(v);
          },
          (e) => {
            lastErr = e;
            if (done || mine.signal.aborted) return;
            // a refusal (4xx) is TMDB's answer, not a slow moment: never asked twice
            if (--left > 0 && !/→ 4\d\d/.test(String((e as Error)?.message))) return;
            done = true;
            clearTimeout(timer);
            other.abort();
            reject(lastErr);
          },
        );
      const timer = setTimeout(() => {
        if (done) return;
        left++;
        settle(b, a)(one(b));
      }, this.hedgeMs);
      (timer as { unref?: () => void }).unref?.();
      settle(a, b)(one(a));
    });
  }

  /** an uncached read for the tile keeper's daily scout (catalog/tile-keeper.ts): null on 404 */
  async raw(path: string, q: Record<string, string | number | undefined>): Promise<Raw | null> {
    const url = new URL(`${this.base}${path}`);
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`TMDB ${path} → ${res.status}`);
    return (await res.json()) as Raw;
  }

  private page(j: Raw, media?: 'movie' | 'tv'): SeerrPage<SeerrResult> {
    const results = ((j.results as Raw[]) ?? []).map((r) => tmdbToSeerr(r, media)).filter((x): x is SeerrResult => !!x);
    return { page: Number(j.page ?? 1), totalPages: Number(j.total_pages ?? 0), totalResults: Number(j.total_results ?? 0), results };
  }

  /** TMDB /discover/{movie|tv} with TMDB's own parameter names (with_genres, with_origin_country, with_keywords ...) */
  async discover(media: 'movie' | 'tv', params: Record<string, string | number | undefined>, page = 1): Promise<SeerrPage<SeerrResult>> {
    return this.page(await this.get<Raw>(`/discover/${media}`, { include_adult: 'false', language: 'en-US', ...params, page }), media);
  }
  /** TMDB's text search ("multi", or one media type: a series TMDB finds by an alternative title, "Cobra Kai" for "karate kid", sits low in
   *  the mixed list). `language` reads translated titles too ("el padrino" in Spanish is The Godfather) and names results in that language. */
  async search(media: 'multi' | 'movie' | 'tv', query: string, page = 1, language = 'en-US'): Promise<SeerrPage<SeerrResult>> {
    return this.page(await this.get<Raw>(`/search/${media}`, { query, include_adult: 'false', language, page }), media === 'multi' ? undefined : media);
  }
  /** TMDB's trending list (films and series together, today's window), in English: the same list for every server that asks at the same moment */
  async trending(page = 1): Promise<SeerrPage<SeerrResult>> {
    return this.page(await this.get<Raw>('/trending/all/day', { language: 'en-US', page }));
  }
  /** the streaming services TMDB (JustWatch) lists for a region, in Seerr's /watchproviders shape */
  async watchProviders(kind: 'movie' | 'tv', region: string): Promise<{ id: number; name: string; logoPath?: string; displayPriority?: number }[]> {
    const j = await this.get<Raw>(`/watch/providers/${kind}`, { watch_region: region, language: 'en-US' });
    return ((j.results as Raw[]) ?? []).map((r) => ({ id: Number(r.provider_id), name: String(r.provider_name ?? ''), logoPath: (r.logo_path as string | undefined) ?? undefined, displayPriority: Number(((r.display_priorities as Record<string, number> | undefined) ?? {})[region] ?? r.display_priority ?? 0) }));
  }
  /** other names a title is known by (romanisations, regional titles): movies answer `titles`, shows `results` */
  async alternativeTitles(media: 'movie' | 'tv', id: number): Promise<string[]> {
    const r = await this.get<Raw>(`/${media}/${id}/alternative_titles`, {});
    return (((r.titles ?? r.results) as { title?: string }[] | undefined) ?? []).map((x) => String(x.title ?? '')).filter(Boolean);
  }
  /** one title's English record (a translated search found it by its foreign name) */
  async title(media: 'movie' | 'tv', id: number): Promise<SeerrResult | null> {
    const r = await this.get<Raw>(`/${media}/${id}`, { language: 'en-US' });
    return tmdbToSeerr({ ...r, genre_ids: ((r.genres as { id: number }[] | undefined) ?? []).map((g) => g.id), origin_country: r.origin_country }, media);
  }
  /** the TMDB collection (film series) a film belongs to, if any (the same record title() reads, so one cached call serves both) */
  async collectionOf(id: number): Promise<number | null> {
    const r = await this.get<Raw>(`/movie/${id}`, { language: 'en-US' });
    const c = r.belongs_to_collection as { id?: number } | null | undefined;
    return c?.id ? Number(c.id) : null;
  }
  /** a film series' films (The Dark Knight Collection: Batman Begins, The Dark Knight, The Dark Knight Rises) */
  async collection(id: number): Promise<SeerrPage<SeerrResult>> {
    const r = await this.get<Raw>(`/collection/${id}`, { language: 'en-US' });
    const parts = ((r.parts as Raw[]) ?? []).map((x) => tmdbToSeerr(x, 'movie')).filter((x): x is SeerrResult => !!x);
    return { page: 1, totalPages: 1, totalResults: parts.length, results: parts };
  }
  /** TMDB keyword / company ids by name (what Seerr's /search/keyword and /search/company answer, without the hop through Seerr) */
  async searchKeyword(query: string): Promise<SeerrPage<{ id: number; name: string }>> {
    return this.names(await this.get<Raw>('/search/keyword', { query, page: 1 }));
  }
  async searchCompany(query: string): Promise<SeerrPage<{ id: number; name: string }>> {
    return this.names(await this.get<Raw>('/search/company', { query, page: 1 }));
  }
  private names(j: Raw): SeerrPage<{ id: number; name: string }> {
    const results = ((j.results as Raw[]) ?? []).map((r) => ({ id: Number(r.id), name: String(r.name ?? '') }));
    return { page: Number(j.page ?? 1), totalPages: Number(j.total_pages ?? 0), totalResults: Number(j.total_results ?? 0), results };
  }
  async searchPerson(query: string): Promise<{ id: number; name: string; popularity: number; knownFor: string; profilePath?: string | null }[]> {
    const j = await this.get<Raw>('/search/person', { query, include_adult: 'false', language: 'en-US' });
    return ((j.results as Raw[]) ?? []).map((r) => ({ id: Number(r.id), name: String(r.name ?? ''), popularity: Number(r.popularity ?? 0), knownFor: String(r.known_for_department ?? ''), profilePath: r.profile_path as string | null }));
  }
}
