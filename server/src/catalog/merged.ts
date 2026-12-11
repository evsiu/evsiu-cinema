// The merged catalog on the BFF: real popularity from every big service, through Seerr (which proxies TMDB, whose
// watch-provider data is powered by JustWatch) plus Netflix's official weekly Top 10 TSVs. Row planning and fusion
// are the pure engine in shared/catalog; this file is the Seerr backend, the Netflix fetch/match with its weekly
// cache, and the TTLs (provider popularity 6 h, trending 1 h, Netflix weekly — keeping the last good list — and the
// title-match cache 30 days).
import { SwrCache } from '../../../shared/swr';
import type { Candidate } from '../../../shared/catalog/merge';
import { matchTitle, netflixKey, nextNetflixRefresh, NETFLIX_TSV, parseCountriesTsv, parseGlobalTsv, splitSeason, type NetflixEntry } from '../../../shared/catalog/netflix';
import { planHome, planService, type CatalogBackend, type DiscoverQuery, type OfficialLists, type PageRow, type ProviderMap } from '../../../shared/catalog/plan';
import { FLOORS, resolveProviders, type ServiceId } from '../../../shared/catalog/services';
import { limiter } from '../../../shared/catalog/plan';
import { SeerrError, type SeerrClient, type SeerrMovieDetails, type SeerrMovieResult, type SeerrResult, type SeerrTvDetails, type SeerrTvResult } from '../upstream/seerr';

export type SeerrMedia = SeerrMovieResult | SeerrTvResult;

const CATALOG_TTL = {
  providers: 24 * 3600_000,
  servicePopularity: 6 * 3600_000,
  trending: 3600_000,
  titleMatch: 30 * 24 * 3600_000,
  /** US certifications (movie release_dates / TV content_ratings) change rarely */
  certification: 30 * 24 * 3600_000,
} as const;

/** How long a kids page waits for certifications it doesn't know yet; the rest are hidden (fail closed) and keep loading. */
export const CERT_BUDGET_MS = 3500;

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

/** The US certification in a Seerr movie / TV detail ('' when the title has none for the US). */
export function usCertification(kind: 'movie' | 'tv', d: Pick<SeerrMovieDetails, 'releases'> | Pick<SeerrTvDetails, 'contentRatings'>): string {
  if (kind === 'movie') {
    const us = (d as Pick<SeerrMovieDetails, 'releases'>).releases?.results?.find((r) => r.iso_3166_1 === 'US');
    return us?.release_dates?.map((x) => (x.certification ?? '').trim()).find((c) => !!c) ?? '';
  }
  return ((d as Pick<SeerrTvDetails, 'contentRatings'>).contentRatings?.results?.find((r) => r.iso_3166_1 === 'US')?.rating ?? '').trim();
}

/** where certifications survive a restart (the state DB's kv table) */
export interface CertStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}

/** what a page plan may be bounded by (see PlanOptions) */
export interface PlanBounds {
  deadline?: number;
  onPartial?: () => void;
  concurrency?: number;
}

export class MergedCatalog {
  private providerMap: Promise<ProviderMap> | null = null;
  private providersAt = 0;
  private nf: { data: OfficialLists<SeerrMedia> | null; refreshAt: number } | null = null;
  private nfLoading: Promise<OfficialLists<SeerrMedia> | null> | null = null;
  /** for tests / ops: last Netflix fetch error */
  netflixError?: string;
  private nfWanted = { films: 10, tv: 10 };
  private nfMissed: string[] = [];
  /** certifications have their own long-lived cache (thousands of titles; never evicts the page caches) */
  private certCache: SwrCache;
  private certLimit = limiter(8);

  constructor(
    private seerr: SeerrClient,
    private cache: SwrCache,
    private cfg: MergedConfig,
    private fetchImpl: typeof fetch = fetch,
    private now: () => Date = () => new Date(),
  ) {
    this.certCache = new SwrCache(() => this.now().getTime(), 20_000);
  }

  private certStore?: CertStore;
  /** every detail this catalog reads (the BFF keeps the trailer from it) */
  onDetail?: (kind: 'movie' | 'tv', tmdbId: number, d: SeerrMovieDetails | SeerrTvDetails) => void;
  /** lookups that went to Seerr (tests / bench: "kids cert lookups") */
  certLookups = 0;
  /** load the persisted certifications (30-day TTL from when each was looked up) and keep persisting new ones */
  useCertStore(store: CertStore): number {
    this.certStore = store;
    let n = 0;
    for (const r of store.load()) {
      if (this.now().getTime() - r.at > CATALOG_TTL.certification * 2) continue;
      this.certCache.seed(r.key, r.value, r.at);
      n++;
    }
    return n;
  }

  /**
   * US certification of a TMDB title from Seerr's movie / TV detail (release_dates / content_ratings), cached 30 days.
   * '' = TMDB has no US certification for it. Errors are not cached.
   */
  certification(kind: 'movie' | 'tv', tmdbId: number): Promise<string> {
    const key = `cert:${kind}:${tmdbId}`;
    return this.certCache.get(key, CATALOG_TTL.certification, () =>
      this.certLimit(async () => {
        let c: string;
        this.certLookups++;
        try {
          const d = kind === 'movie' ? await this.seerr.movie(tmdbId) : await this.seerr.tv(tmdbId);
          this.onDetail?.(kind, tmdbId, d);
          c = usCertification(kind, d);
        } catch (e) {
          // TMDB doesn't know the title: no certification (cached); anything else (Seerr down, 5xx) is retried next time
          if (!(e instanceof SeerrError && e.status === 404)) throw e;
          c = '';
        }
        try {
          this.certStore?.save(key, c, this.now().getTime());
        } catch {
          /* persisting is best-effort */
        }
        return c;
      }),
    );
  }

  /** Certifications for many titles, waiting at most `budgetMs`; titles still loading are simply absent (fail closed). */
  async certifications(titles: { kind: 'movie' | 'tv'; tmdbId: number }[], budgetMs = CERT_BUDGET_MS): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const all = Promise.all(
      titles.map((t) =>
        this.certification(t.kind, t.tmdbId)
          .then((c) => void out.set(`${t.kind}:${t.tmdbId}`, c))
          .catch(() => undefined),
      ),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise<void>((r) => (timer = setTimeout(r, budgetMs)))]);
    if (timer) clearTimeout(timer);
    return new Map(out);
  }

  /** How many titles TMDB itself lists on each service in the household's region (movies + shows): the ground truth the app's pages are measured against. */
  async providerTotals(): Promise<Record<string, { movies: number; shows: number }>> {
    const map = (await this.providers().catch(() => ({}))) as Record<string, number[]>;
    const out: Record<string, { movies: number; shows: number }> = {};
    for (const [id, ids] of Object.entries(map)) {
      if (!ids?.length) continue;
      const params = { watchProviders: ids.join('|'), watchRegion: this.cfg.region, page: 1 };
      const [m, t] = await Promise.all([this.seerr.discoverMovies(params).catch(() => null), this.seerr.discoverTv(params).catch(() => null)]);
      out[id] = { movies: m?.totalResults ?? 0, shows: t?.totalResults ?? 0 };
    }
    return out;
  }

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
      this.cache.getAligned(`cat:discover:${JSON.stringify(q)}`, CATALOG_TTL.servicePopularity, async () => {
        const params = seerrDiscoverParams(q);
        const page = q.kind === 'movie' ? await this.seerr.discoverMovies(params) : await this.seerr.discoverTv(params);
        return (page.results ?? []).map((r) => candidateFromSeerr({ ...r, mediaType: q.kind } as SeerrMedia));
      }),
    trending: () =>
      this.cache.getAligned('cat:trending:5p', CATALOG_TTL.trending, async () => {
        // TMDB's trending list mixes films and series: two pages left the Shows page about 7 series (under a row's 8, so no Trending at all);
        // five pages give each kind a full row (cached an hour)
        const pages = await Promise.all([1, 2, 3, 4, 5].map((pg) => (pg === 1 ? this.seerr.trending(undefined, pg) : this.seerr.trending(undefined, pg).catch(() => ({ results: [] as SeerrResult[] })))));
        return pages.flatMap((x) => x.results ?? []).filter(isMedia).map(candidateFromSeerr);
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
        // a chart with holes (searches that failed or matched nothing) is retried in 15 minutes, not held until next Tuesday
        const full = data.films.length >= Math.min(8, this.nfWanted.films) && data.tv.length >= Math.min(8, this.nfWanted.tv);
        this.nf = { data, refreshAt: full ? nextNetflixRefresh(this.now()).getTime() : now + 15 * 60_000 };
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

  /** what the Netflix chart holds right now (shown on /healthz) */
  netflixStatus(): { week?: string; films: number; tv: number; missed?: string[]; refreshAt?: string; error?: string } {
    return { week: this.nf?.data?.week, films: this.nf?.data?.films.length ?? 0, tv: this.nf?.data?.tv.length ?? 0, missed: this.nfMissed.slice(0, 20), refreshAt: this.nf ? new Date(this.nf.refreshAt).toISOString() : undefined, error: this.netflixError };
  }

  /** the matched chart for persisting across a restart */
  netflixSnapshot(): { data: OfficialLists<SeerrMedia> | null; refreshAt: number } | null {
    return this.nf?.data ? this.nf : null;
  }

  /** a persisted chart: used until its refresh time (Tuesday's new week), like a fetched one */
  restoreNetflix(snap: unknown): void {
    const n = snap as { data?: OfficialLists<SeerrMedia> | null; refreshAt?: number } | null;
    if (!this.nf && n?.data && Array.isArray(n.data.films) && n.data.films.length >= 8 && Array.isArray(n.data.tv) && n.data.tv.length >= 8 && typeof n.refreshAt === 'number') this.nf = { data: n.data, refreshAt: n.refreshAt };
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
    const onNetflix = await this.netflixPopularKeys().catch(() => new Set<string>());
    // a few searches at a time, each retried once: ~40 at once got throttled and left holes in the chart
    const match = async (es: NetflixEntry[], ranked = true): Promise<(Candidate<SeerrMedia> | null)[]> => {
      const out: (Candidate<SeerrMedia> | null)[] = new Array(es.length).fill(null);
      let next = 0;
      const one = async (e: NetflixEntry) => {
        let c: Candidate<SeerrMedia> | null = null;
        for (let attempt = 0; attempt < 3 && !c; attempt++) {
          try {
            c = await this.match(e, week.week, onNetflix);
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          }
        }
        return c && ranked ? { ...c, chartRank: e.rank } : c;
      };
      await Promise.all(Array.from({ length: Math.min(3, es.length) }, async () => {
        while (next < es.length) {
          const i = next++;
          out[i] = await one(es[i]!);
        }
      }));
      return out;
    };
    const films = await match(week.films);
    const tv = await match(week.tv);
    const nonEn = g ? await match([...g.filmsNonEn, ...g.tvNonEn], false) : [];
    this.nfWanted = { films: week.films.length, tv: week.tv.length };
    this.nfMissed = [...week.films.filter((_, i) => !films[i]), ...week.tv.filter((_, i) => !tv[i])].map((e) => e.title);
    const keep = (xs: (Candidate<SeerrMedia> | null)[]) => xs.filter((x): x is Candidate<SeerrMedia> => !!x);
    return { week: week.week, films: keep(films), tv: keep(tv), nonEnglish: keep(nonEn) };
  }

  /** TMDB keys of what's popular on Netflix right now (its watch-provider discover pages): a match hint. */
  private async netflixPopularKeys(): Promise<Set<string>> {
    const ids = (await this.providers()).netflix;
    if (!ids?.length) return new Set();
    const pages = await Promise.all(
      (['movie', 'tv'] as const).flatMap((kind) => [1, 2].map((page) => this.backend.discover({ kind, providers: ids, sortBy: 'popularity.desc', region: this.cfg.region, voteCountGte: kind === 'movie' ? FLOORS.movie : FLOORS.tv, page }).catch(() => []))),
    );
    return new Set(pages.flat().map((c) => c.key));
  }

  /**
   * Netflix publishes titles only: search TMDB (via Seerr) and keep an exact normalized match of the same media type,
   * preferring one that's on Netflix and whose date fits the season label and chart week; cached 30 days.
   */
  match(e: NetflixEntry, week?: string, onService: Set<string> = new Set()): Promise<Candidate<SeerrMedia> | null> {
    return this.cache.get(`cat:match2:${netflixKey(e)}|${e.season ?? ''}`, CATALOG_TTL.titleMatch, async () => {
      const q = splitSeason(e.title).title;
      // a failed or empty search throws (and so is NOT cached for 30 days): a Seerr hiccup used to leave holes in the chart
      const page = await this.seerr.search(q);
      const results = (page?.results ?? []).filter(isMedia);
      if (!results.length) throw new Error(`no TMDB results for "${q}"`);
      const hit = matchTitle(
        { ...e, week },
        results.map((r) => ({
          id: r.id,
          kind: r.mediaType,
          title: r.mediaType === 'tv' ? r.name : r.title,
          originalTitle: r.mediaType === 'tv' ? r.originalName : r.originalTitle,
          date: (r.mediaType === 'tv' ? r.firstAirDate : r.releaseDate) || undefined,
          popularity: r.popularity,
          onService: onService.has(`${r.mediaType}:${r.id}`),
        })),
      );
      const r = hit && results.find((x) => x.id === hit.id && x.mediaType === hit.kind);
      return r ? candidateFromSeerr(r) : null;
    });
  }

  async home(o: { kids?: boolean; kidsMaxCert?: string; kind?: 'movie' | 'tv' } & PlanBounds = {}): Promise<PageRow<SeerrMedia>[]> {
    const providers = await this.providers();
    return planHome(this.backend, providers, { now: this.now(), region: this.cfg.region, kids: o.kids, kidsMaxCert: o.kidsMaxCert, kind: o.kind, pages: o.kind ? 2 : 1, deadline: o.deadline, onPartial: o.onPartial, concurrency: o.concurrency });
  }

  async service(id: ServiceId, o: { kids?: boolean; kidsMaxCert?: string } & PlanBounds = {}): Promise<PageRow<SeerrMedia>[]> {
    const providers = await this.providers();
    return planService(this.backend, providers, id, { now: this.now(), region: this.cfg.region, kids: o.kids, kidsMaxCert: o.kidsMaxCert, deadline: o.deadline, onPartial: o.onPartial, concurrency: o.concurrency });
  }
}
