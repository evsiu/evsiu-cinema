// The merged catalog on the BFF: real popularity from every big service, through Seerr (which proxies TMDB, whose
// watch-provider data is powered by JustWatch) plus Netflix's official weekly Top 10 TSVs. Row planning and fusion
// are the pure engine in shared/catalog; this file is the Seerr backend, the Netflix fetch/match with its weekly
// cache, and the TTLs (provider popularity 6 h, trending 1 h, Netflix weekly — keeping the last good list — and the
// title-match cache 30 days).
import { SwrCache } from '../../shared/swr';
import type { Candidate } from '../../shared/catalog/merge';
import { matchTitle, netflixKey, nextNetflixRefresh, NETFLIX_TSV, parseCountriesTsv, parseGlobalTsv, splitSeason, type NetflixEntry } from '../../shared/catalog/netflix';
import { planHome, planService, type CatalogBackend, type DiscoverQuery, type OfficialLists, type PageRow, type ProviderMap } from '../../shared/catalog/plan';
import { resolveProviders, type ServiceId } from '../../shared/catalog/services';
import type { SeerrClient, SeerrMovieResult, SeerrResult, SeerrTvResult } from './seerr';

export type SeerrMedia = SeerrMovieResult | SeerrTvResult;

export const CATALOG_TTL = {
  providers: 24 * 3600_000,
  servicePopularity: 6 * 3600_000,
  trending: 3600_000,
  titleMatch: 30 * 24 * 3600_000,
} as const;

export interface MergedConfig {
  region: string;
  netflix: { enabled: boolean; countriesUrl: string; globalUrl: string };
}

export function mergedConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MergedConfig {
  return {
    region: (env.CATALOG_REGION ?? 'US').toUpperCase(),
    netflix: {
      // on by default in production; tests must point it at a fake explicitly (never at netflix.com)
      enabled: env.NETFLIX_TOP10 ? env.NETFLIX_TOP10 !== 'off' : env.NODE_ENV !== 'test',
      countriesUrl: env.NETFLIX_TOP10_URL ?? NETFLIX_TSV.countries,
      globalUrl: env.NETFLIX_TOP10_GLOBAL_URL ?? NETFLIX_TSV.global,
    },
  };
}

export function candidateFromSeerr(r: SeerrMedia): Candidate<SeerrMedia> {
  const kind = r.mediaType === 'tv' ? 'tv' : 'movie';
  return {
    key: `${kind}:${r.id}`,
    kind,
    tmdbId: r.id,
    title: r.mediaType === 'tv' ? r.name : r.title,
    date: (r.mediaType === 'tv' ? r.firstAirDate : r.releaseDate) || undefined,
    popularity: r.popularity,
    voteCount: (r as { voteCount?: number }).voteCount,
    voteAverage: r.voteAverage,
    language: r.originalLanguage,
    adult: (r as { adult?: boolean }).adult === true,
    hasPoster: !!r.posterPath,
    genreIds: r.genreIds,
    data: r,
  };
}

/** Seerr's discover params (checked against contracts/seerr-api.yml by the contract tests). */
export function seerrDiscoverParams(q: DiscoverQuery): Record<string, string | number> {
  const p: Record<string, string | number> = { page: q.page ?? 1, sortBy: q.sortBy, watchRegion: q.region };
  if (q.providers?.length) p.watchProviders = q.providers.join('|');
  if (q.genres) p.genre = q.genres;
  if (q.keywords) p.keywords = q.keywords;
  if (q.voteCountGte !== undefined) p.voteCountGte = q.voteCountGte;
  if (q.kind === 'movie') {
    if (q.dateGte) p.primaryReleaseDateGte = q.dateGte;
    if (q.dateLte) p.primaryReleaseDateLte = q.dateLte;
  } else {
    if (q.dateGte) p.firstAirDateGte = q.dateGte;
    if (q.dateLte) p.firstAirDateLte = q.dateLte;
  }
  if (q.certLte) {
    p.certificationLte = q.certLte;
    p.certificationCountry = q.region;
    p.certificationMode = 'range';
  }
  return p;
}

const isMedia = (r: SeerrResult): r is SeerrMedia => r.mediaType === 'movie' || r.mediaType === 'tv';

export class MergedCatalog {
  private providerMap: Promise<ProviderMap> | null = null;
  private providersAt = 0;
  private nf: { data: OfficialLists<SeerrMedia> | null; refreshAt: number } | null = null;
  private nfLoading: Promise<OfficialLists<SeerrMedia> | null> | null = null;
  /** for tests / ops: last Netflix fetch error */
  netflixError?: string;

  constructor(
    private seerr: SeerrClient,
    private cache: SwrCache,
    private cfg: MergedConfig,
    private fetchImpl: typeof fetch = fetch,
    private now: () => Date = () => new Date(),
  ) {}

  /** Service → TMDB provider ids, resolved by name from Seerr's /watchproviders lists (refreshed daily). */
  providers(): Promise<ProviderMap> {
    if (!this.providerMap || Date.now() - this.providersAt > CATALOG_TTL.providers) {
      this.providersAt = Date.now();
      const prev = this.providerMap;
      this.providerMap = Promise.all([this.seerr.watchProviders('movie', this.cfg.region), this.seerr.watchProviders('tv', this.cfg.region)])
        .then((lists) => resolveProviders(lists))
        .catch(async (e) => {
          this.providersAt = 0; // retry next time
          if (prev) return prev;
          throw e;
        });
    }
    return this.providerMap;
  }

  readonly backend: CatalogBackend<SeerrMedia> = {
    discover: (q) =>
      this.cache.get(`cat:discover:${JSON.stringify(q)}`, CATALOG_TTL.servicePopularity, async () => {
        const params = seerrDiscoverParams(q);
        const page = q.kind === 'movie' ? await this.seerr.discoverMovies(params) : await this.seerr.discoverTv(params);
        return (page.results ?? []).map((r) => candidateFromSeerr({ ...r, mediaType: q.kind } as SeerrMedia));
      }),
    trending: () =>
      this.cache.get('cat:trending', CATALOG_TTL.trending, async () => {
        const [a, b] = await Promise.all([this.seerr.trending(undefined, 1), this.seerr.trending(undefined, 2).catch(() => ({ results: [] as SeerrResult[] }))]);
        return [...a.results, ...b.results].filter(isMedia).map(candidateFromSeerr);
      }),
    netflix: () => this.netflix(),
  };

  /** Netflix official Top 10 for the region, matched to TMDB; weekly cache (Tuesdays 18:00 UTC), last good kept. */
  async netflix(): Promise<OfficialLists<SeerrMedia> | null> {
    if (!this.cfg.netflix.enabled) return null;
    const now = this.now().getTime();
    if (this.nf && now < this.nf.refreshAt) return this.nf.data;
    this.nfLoading ??= this.loadNetflix()
      .then((data) => {
        this.nf = { data, refreshAt: nextNetflixRefresh(this.now()).getTime() };
        this.netflixError = undefined;
        return data;
      })
      .catch((e: Error) => {
        this.netflixError = e.message;
        // keep the last good week; try again in an hour
        this.nf = { data: this.nf?.data ?? null, refreshAt: now + 3600_000 };
        return this.nf.data;
      })
      .finally(() => (this.nfLoading = null));
    return this.nfLoading;
  }

  private async tsv(url: string): Promise<string> {
    const res = await this.fetchImpl(url, { headers: { Accept: 'text/tab-separated-values, text/plain' } });
    if (!res.ok) throw new Error(`Netflix Top 10 ${url} → ${res.status}`);
    return res.text();
  }

  private async loadNetflix(): Promise<OfficialLists<SeerrMedia>> {
    const [countries, global] = await Promise.all([this.tsv(this.cfg.netflix.countriesUrl), this.tsv(this.cfg.netflix.globalUrl).catch(() => null)]);
    const week = parseCountriesTsv(countries, this.cfg.region);
    if (!week.films.length && !week.tv.length) throw new Error(`Netflix Top 10: no ${this.cfg.region} rows`);
    const g = global ? parseGlobalTsv(global) : null;
    const match = (es: NetflixEntry[]) => Promise.all(es.map((e) => this.match(e)));
    const [films, tv, nonEn] = await Promise.all([match(week.films), match(week.tv), g ? match([...g.filmsNonEn, ...g.tvNonEn]) : Promise.resolve([])]);
    const keep = (xs: (Candidate<SeerrMedia> | null)[]) => xs.filter((x): x is Candidate<SeerrMedia> => !!x);
    return { week: week.week, films: keep(films), tv: keep(tv), nonEnglish: keep(nonEn) };
  }

  /** Netflix publishes titles only: search TMDB (via Seerr) and keep an exact normalized match; cached 30 days. */
  match(e: NetflixEntry): Promise<Candidate<SeerrMedia> | null> {
    return this.cache.get(`cat:match:${netflixKey(e)}`, CATALOG_TTL.titleMatch, async () => {
      const q = splitSeason(e.title).title;
      const page = await this.seerr.search(q).catch(() => null);
      const results = (page?.results ?? []).filter(isMedia);
      const hit = matchTitle(e, results.map((r) => ({ id: r.id, kind: r.mediaType, title: r.mediaType === 'tv' ? r.name : r.title, originalTitle: r.mediaType === 'tv' ? r.originalName : r.originalTitle, popularity: r.popularity })));
      const r = hit && results.find((x) => x.id === hit.id && x.mediaType === hit.kind);
      return r ? candidateFromSeerr(r) : null;
    });
  }

  async home(o: { kids?: boolean; kind?: 'movie' | 'tv' } = {}): Promise<PageRow<SeerrMedia>[]> {
    const providers = await this.providers();
    return planHome(this.backend, providers, { now: this.now(), region: this.cfg.region, kids: o.kids, kind: o.kind, pages: o.kind ? 2 : 1 });
  }

  async service(id: ServiceId, o: { kids?: boolean } = {}): Promise<PageRow<SeerrMedia>[]> {
    const providers = await this.providers();
    return planService(this.backend, providers, id, { now: this.now(), region: this.cfg.region, kids: o.kids });
  }
}
