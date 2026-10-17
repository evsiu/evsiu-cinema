// The demo's "Connect TMDB" mode: the same merged-catalog engine the BFF runs (shared/catalog), fed by TMDB
// directly from the browser — per-service popularity via discover with_watch_providers + watch_region, trending,
// and Netflix's official Top 10 (the bundled weekly snapshot, matched to TMDB by title). Maps TMDB results to the
// evsiu model with real posters, backdrops, logos, cast photos and trailers metadata.
import type { Movie, MultiSearchResult, TV } from 'tmdb-ts';
import type { Candidate } from '../../../../shared/catalog/merge';
import { matchTitle, netflixKey, splitSeason } from '../../../../shared/catalog/netflix';
import { planHome, planService, type CatalogBackend, type DiscoverQuery, type OfficialLists, type PageRow, type ProviderMap } from '../../../../shared/catalog/plan';
import { resolveProviders, type ServiceId } from '../../../../shared/catalog/services';
import { genresFromTmdb } from '../../../../shared/genres';
import type { Credit, Episode, ImageRef, Person, PersonCredit, Season, TitleDetail, TitleSummary } from '../../../../shared/types';
import { load, save } from '../store';
import { NETFLIX_SNAPSHOT as NF } from '../mock/netflix-snapshot';
import { img, TmdbClient, type MovieFull, type PersonFull, type TvFull } from './client';

export type TmdbMedia = (Movie & { media_type?: 'movie' }) | (TV & { media_type?: 'tv' });

const KEY = 'tmdbKey';
/** The key lives only in this browser (guarded localStorage via store.ts); never in the built file. */
export function getTmdbKey(): string | null {
  return load<string | null>(KEY, null);
}
export function setTmdbKey(k: string | null): void {
  save(KEY, k ? k.trim() : null);
}

const isTv = (m: TmdbMedia): m is TV => 'name' in m && !('title' in m);
const url = (u?: string, blurhash?: string): ImageRef | undefined => (u ? { kind: 'url', url: u, ...(blurhash ? { blurhash } : {}) } : undefined);
const procFallback = (id: string, label: string, variant: 'poster' | 'backdrop'): ImageRef => ({ kind: 'proc', seed: id, label, variant });
const year = (d?: string) => (d ? Number(d.slice(0, 4)) || 0 : 0);

export function titleIdFor(kind: 'movie' | 'tv', id: number) {
  return `tmdb-${kind}-${id}`;
}
export function parseTmdbId(id: string): { kind: 'movie' | 'tv'; id: number } | null {
  const m = id.match(/^tmdb-(movie|tv)-(\d+)$/);
  return m ? { kind: m[1] as 'movie' | 'tv', id: Number(m[2]) } : null;
}

export function summaryFromTmdb(m: TmdbMedia): TitleSummary {
  const tv = isTv(m);
  const kind = tv ? 'tv' : 'movie';
  const id = titleIdFor(kind, m.id);
  const title = tv ? m.name : (m as Movie).title;
  return {
    id,
    kind: tv ? 'show' : 'movie',
    tmdbId: m.id,
    title,
    year: year(tv ? m.first_air_date : (m as Movie).release_date),
    genres: genresFromTmdb(m.genre_ids ?? []),
    score: m.vote_average,
    popularity: m.popularity,
    overview: m.overview ?? '',
    poster: url(img('w342', m.poster_path)) ?? procFallback(id, title, 'poster'),
    backdrop: url(img('w1280', m.backdrop_path)) ?? procFallback(id, title, 'backdrop'),
    availability: { state: 'ondemand', etaSec: 60, tier: 'usenet' },
    language: m.original_language,
  };
}

export function candidateFromTmdb(m: TmdbMedia, kindHint?: 'movie' | 'tv'): Candidate<TmdbMedia> {
  const tv = kindHint ? kindHint === 'tv' : isTv(m);
  return {
    key: `${tv ? 'tv' : 'movie'}:${m.id}`,
    kind: tv ? 'tv' : 'movie',
    tmdbId: m.id,
    title: tv ? (m as TV).name : (m as Movie).title,
    date: (tv ? (m as TV).first_air_date : (m as Movie).release_date) || undefined,
    popularity: m.popularity,
    voteCount: m.vote_count,
    voteAverage: m.vote_average,
    language: m.original_language,
    adult: (m as { adult?: boolean }).adult === true,
    hasPoster: !!m.poster_path,
    genreIds: m.genre_ids,
    data: m,
  };
}

/** TMDB discover params for one engine query. */
export function tmdbDiscoverParams(q: DiscoverQuery): Record<string, string | number> {
  const p: Record<string, string | number> = { page: q.page ?? 1, sort_by: q.sortBy, watch_region: q.region };
  if (q.providers?.length) p.with_watch_providers = q.providers.join('|');
  if (q.providers?.length) p.with_watch_monetization_types = 'flatrate|free|ads';
  if (q.genres) p.with_genres = q.genres;
  if (q.keywords) p.with_keywords = q.keywords;
  if (q.voteCountGte !== undefined) p['vote_count.gte'] = q.voteCountGte;
  if (q.kind === 'movie') {
    if (q.dateGte) p['primary_release_date.gte'] = q.dateGte;
    if (q.dateLte) p['primary_release_date.lte'] = q.dateLte;
  } else {
    if (q.dateGte) p['first_air_date.gte'] = q.dateGte;
    if (q.dateLte) p['first_air_date.lte'] = q.dateLte;
  }
  if (q.certLte) {
    p.certification_country = q.region;
    p['certification.lte'] = q.certLte;
  }
  return p;
}

export class TmdbCatalog {
  private providerMap: Promise<ProviderMap> | null = null;
  private nf: Promise<OfficialLists<TmdbMedia>> | null = null;
  constructor(readonly client: TmdbClient, private region = 'US', private now: () => Date = () => new Date()) {}

  providers(): Promise<ProviderMap> {
    return (this.providerMap ??= Promise.all([this.client.watchProviders('movie', this.region), this.client.watchProviders('tv', this.region)]).then(([a, b]) =>
      resolveProviders([a.results, b.results].map((l) => l.map((p) => ({ id: p.provider_id, name: p.provider_name })))),
    ));
  }

  readonly backend: CatalogBackend<TmdbMedia> = {
    discover: async (q) => {
      const p = tmdbDiscoverParams(q);
      const r = q.kind === 'movie' ? await this.client.discoverMovies(p) : await this.client.discoverTv(p);
      return (r.results as TmdbMedia[]).map((m) => candidateFromTmdb(m, q.kind));
    },
    trending: async () => {
      const r = await this.client.trending();
      return (r.results as (MultiSearchResult | Movie | TV)[])
        .filter((x) => (x as { media_type?: string }).media_type !== 'person')
        .map((x) => candidateFromTmdb(x as TmdbMedia, (x as { media_type?: string }).media_type === 'tv' ? 'tv' : 'movie'));
    },
    netflix: () => (this.nf ??= this.matchNetflix()),
  };

  /** Netflix's official lists (bundled weekly snapshot; netflix.com has no CORS) matched to TMDB; 30-day match cache. */
  private async matchNetflix(): Promise<OfficialLists<TmdbMedia>> {
    const cache = load<Record<string, { id: number; at: number } | null>>('tmdbMatch', {});
    const fresh = (e: { at: number } | null | undefined) => e !== undefined && (!e || Date.now() - e.at < 30 * 86_400_000);
    const one = async (title: string, kind: 'movie' | 'tv', season?: string, rank?: number): Promise<Candidate<TmdbMedia> | null> => {
      const key = `${netflixKey({ title, kind })}|${season ?? ''}`;
      const q = splitSeason(title).title;
      const r = kind === 'movie' ? await this.client.searchMovie(q).catch(() => null) : await this.client.searchTv(q).catch(() => null);
      const results = (r?.results ?? []) as TmdbMedia[];
      const hit = fresh(cache[key]) && cache[key]
        ? results.find((x) => x.id === cache[key]!.id)
        : (() => {
            // the season label and chart week pick the right namesake ("East of Eden: Limited Series" is the new one)
            const m = matchTitle({ title, kind, season, week: NF.week }, results.map((x) => ({ id: x.id, kind, title: isTv(x) ? x.name : (x as Movie).title, originalTitle: isTv(x) ? x.original_name : (x as Movie).original_title, date: (isTv(x) ? x.first_air_date : (x as Movie).release_date) || undefined, popularity: x.popularity })));
            cache[key] = m ? { id: m.id, at: Date.now() } : null;
            return m ? results.find((x) => x.id === m.id) : undefined;
          })();
      return hit ? { ...candidateFromTmdb(hit, kind), ...(rank ? { chartRank: rank } : {}) } : null;
    };
    const all = async (titles: (string | readonly [string, string])[], kind: 'movie' | 'tv', ranked = false) =>
      (await Promise.all(titles.map((t, i) => (typeof t === 'string' ? one(t, kind, undefined, ranked ? i + 1 : undefined) : one(t[0], kind, t[1], ranked ? i + 1 : undefined))))).filter((x): x is Candidate<TmdbMedia> => !!x);
    const [films, tv, nonEnF, nonEnT] = await Promise.all([all([...NF.us.films], 'movie', true), all([...NF.us.tv], 'tv', true), all([...NF.global.films_non_en], 'movie'), all([...NF.global.tv_non_en], 'tv')]);
    save('tmdbMatch', cache);
    return { week: NF.week, films, tv, nonEnglish: [...nonEnF, ...nonEnT] };
  }

  async home(o: { kids?: boolean; kind?: 'movie' | 'tv' } = {}): Promise<PageRow<TmdbMedia>[]> {
    return planHome(this.backend, await this.providers(), { now: this.now(), region: this.region, kids: o.kids, kind: o.kind });
  }

  async service(id: ServiceId, o: { kids?: boolean } = {}): Promise<PageRow<TmdbMedia>[]> {
    return planService(this.backend, await this.providers(), id, { now: this.now(), region: this.region, kids: o.kids });
  }

  /** logo art for a few hero titles (images endpoint via append_to_response) */
  async withLogo(t: TitleSummary): Promise<TitleSummary> {
    const p = parseTmdbId(t.id);
    if (!p) return t;
    const d = p.kind === 'movie' ? await this.client.movie(p.id).catch(() => null) : await this.client.tv(p.id).catch(() => null);
    const logo = d && pickLogo(d.images?.logos);
    return logo ? { ...t, logo } : t;
  }

  async title(id: string): Promise<TitleDetail> {
    const p = parseTmdbId(id);
    if (!p) throw new Error('Not a TMDB title');
    if (p.kind === 'movie') return detailFromMovie(await this.client.movie(p.id));
    const d = await this.client.tv(p.id);
    const seasonNums = (d.seasons ?? []).map((s) => s.season_number).filter((n) => n > 0).slice(0, 3);
    const seasons = await Promise.all(seasonNums.map((n) => this.client.season(p.id, n).catch(() => null)));
    return detailFromTv(d, seasons.filter((s): s is NonNullable<typeof s> => !!s));
  }

  async similar(id: string): Promise<TitleSummary[]> {
    const p = parseTmdbId(id);
    if (!p) return [];
    const d = p.kind === 'movie' ? await this.client.movie(p.id) : await this.client.tv(p.id);
    return ((d.recommendations?.results ?? []) as TmdbMedia[]).slice(0, 16).map((m) => summaryFromTmdb(p.kind === 'tv' ? ({ ...m, media_type: 'tv' } as TmdbMedia) : m));
  }

  async person(id: string): Promise<Person> {
    const m = id.match(/^tmdb-p-(\d+)$/);
    if (!m) throw new Error('Not a TMDB person');
    return personFromTmdb(await this.client.person(Number(m[1])));
  }

  async search(q: string): Promise<{ movies: TitleSummary[]; shows: TitleSummary[]; people: Person[] }> {
    const r = await this.client.searchMulti(q);
    const movies: TitleSummary[] = [];
    const shows: TitleSummary[] = [];
    const people: Person[] = [];
    for (const x of r.results) {
      if (x.media_type === 'movie') movies.push(summaryFromTmdb(x as TmdbMedia));
      else if (x.media_type === 'tv') shows.push(summaryFromTmdb(x as TmdbMedia));
      else if (x.media_type === 'person') people.push({ id: `tmdb-p-${x.id}`, tmdbId: x.id, name: x.name, knownFor: x.known_for_department ?? '', bio: '', photo: url(img('w185', x.profile_path)) ?? { kind: 'proc', seed: `p${x.id}`, label: x.name, variant: 'person' }, credits: [] });
    }
    return { movies, shows, people };
  }
}

export function pickLogo(logos?: { file_path: string; iso_639_1: string; vote_average: number }[]): ImageRef | undefined {
  const l = [...(logos ?? [])].sort((a, b) => Number(b.iso_639_1 === 'en') - Number(a.iso_639_1 === 'en') || b.vote_average - a.vote_average)[0];
  return url(img('w500', l?.file_path));
}

function credits(c: MovieFull['credits']): { cast: Credit[]; crew: Credit[] } {
  const photo = (id: number, name: string, p?: string | null): ImageRef => url(img('w185', p)) ?? { kind: 'proc', seed: `p${id}`, label: name, variant: 'person' };
  return {
    cast: (c?.cast ?? []).slice(0, 18).map((x) => ({ personId: `tmdb-p-${x.id}`, name: x.name, role: x.character, department: 'Acting' as const, photo: photo(x.id, x.name, x.profile_path) })),
    crew: (c?.crew ?? [])
      .filter((x) => x.job === 'Director' || x.job === 'Screenplay' || x.job === 'Writer' || x.job === 'Creator')
      .slice(0, 6)
      .map((x) => ({ personId: `tmdb-p-${x.id}`, name: x.name, role: x.job, department: x.job === 'Director' ? ('Directing' as const) : ('Writing' as const), photo: photo(x.id, x.name, x.profile_path) })),
  };
}

const extrasFrom = (v?: { results: { id: string; name: string; type: string; site: string }[] }) =>
  (v?.results ?? [])
    .filter((x) => x.type === 'Trailer' || x.type === 'Teaser' || x.type === 'Featurette' || x.type === 'Behind the Scenes')
    .slice(0, 8)
    .map((x) => ({ id: `yt-${x.id}`, title: x.name, kind: x.type === 'Behind the Scenes' ? ('Behind the scenes' as const) : x.type === 'Featurette' ? ('Featurette' as const) : ('Trailer' as const), runtimeMin: 0 }));

export function detailFromMovie(d: MovieFull): TitleDetail {
  const s = summaryFromTmdb({ ...(d as unknown as Movie), genre_ids: d.genres.map((g) => g.id) });
  const us = d.release_dates?.results.find((r) => r.iso_3166_1 === 'US');
  const cert = us?.release_dates.map((r) => r.certification).find((c) => !!c);
  return {
    ...s,
    poster: url(img('w500', d.poster_path)) ?? s.poster,
    cert: cert || undefined,
    runtimeMin: d.runtime || undefined,
    tagline: d.tagline || undefined,
    logo: pickLogo(d.images?.logos),
    studio: d.production_companies?.[0]?.name,
    collection: d.belongs_to_collection?.name,
    ...credits(d.credits),
    audioLanguages: (d.spoken_languages ?? []).map((l) => l.english_name).filter(Boolean),
    subtitleLanguages: [],
    extras: extrasFrom(d.videos),
  };
}

export function detailFromTv(d: TvFull, seasonDetails: { season_number: number; name: string; episodes: { id: number; episode_number: number; name: string; overview: string; still_path: string; air_date: string; runtime?: number }[] }[]): TitleDetail {
  const s = summaryFromTmdb({ ...(d as unknown as TV), genre_ids: d.genres.map((g) => g.id) });
  const cert = d.content_ratings?.results.find((r) => r.iso_3166_1 === 'US')?.rating;
  const showId = s.id;
  const seasons: Season[] = seasonDetails.map((sd) => ({
    number: sd.season_number,
    name: sd.name,
    availability: { state: 'ondemand' },
    episodes: sd.episodes.map(
      (e): Episode => ({
        id: `${showId}-s${sd.season_number}e${e.episode_number}`,
        showId,
        season: sd.season_number,
        number: e.episode_number,
        title: e.name,
        overview: e.overview,
        runtimeMin: e.runtime ?? d.episode_run_time?.[0] ?? 45,
        still: url(img('w500', e.still_path)) ?? { kind: 'proc', seed: `${showId}-${e.id}`, label: e.name, variant: 'still' },
        availability: { state: 'ondemand' },
        airDate: e.air_date,
      }),
    ),
  }));
  return {
    ...s,
    poster: url(img('w500', d.poster_path)) ?? s.poster,
    cert: cert || undefined,
    runtimeMin: d.episode_run_time?.[0],
    tagline: d.tagline || undefined,
    logo: pickLogo(d.images?.logos),
    studio: d.networks?.[0]?.name ?? d.production_companies?.[0]?.name,
    ...credits(d.credits),
    seasons,
    nextEpisodeId: seasons[0]?.episodes[0]?.id,
    audioLanguages: (d.spoken_languages ?? []).map((l) => l.english_name).filter(Boolean),
    subtitleLanguages: [],
    extras: extrasFrom(d.videos),
  };
}

export function personFromTmdb(p: PersonFull): Person {
  const cred = (x: { id: number; media_type?: string; character?: string; job?: string; title?: string; name?: string } & Partial<TmdbMedia>, dept: PersonCredit['department']): PersonCredit => ({
    title: summaryFromTmdb((x.media_type === 'tv' ? { ...x, name: x.name ?? '' } : { ...x, title: x.title ?? '' }) as TmdbMedia),
    role: x.character ?? x.job ?? '',
    department: dept,
  });
  const cc = p.combined_credits;
  return {
    id: `tmdb-p-${p.id}`,
    tmdbId: p.id,
    name: p.name,
    knownFor: p.known_for_department,
    bio: p.biography,
    born: p.birthday || undefined,
    photo: url(img('w500', p.profile_path)) ?? { kind: 'proc', seed: `p${p.id}`, label: p.name, variant: 'person' },
    credits: [
      ...(cc?.cast ?? []).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 30).map((x) => cred(x as never, 'Acting')),
      ...(cc?.crew ?? []).filter((x) => x.job === 'Director').slice(0, 15).map((x) => cred(x as never, 'Directing')),
    ],
  };
}
