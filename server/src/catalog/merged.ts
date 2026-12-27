// The merged catalog on the BFF: real popularity from every big service, through Seerr (which proxies TMDB, whose
// watch-provider data is powered by JustWatch) plus Netflix's official weekly Top 10 TSVs. Row planning and fusion
// are the pure engine in shared/catalog; this file is the Seerr backend, the Netflix fetch/match with its weekly
// cache, and the TTLs (provider popularity 6 h, trending 1 h, Netflix weekly — keeping the last good list — and the
// title-match cache 30 days).
import { SwrCache } from '../../../shared/swr';
import type { Candidate } from '../../../shared/catalog/merge';
import { expectedNetflixWeek, matchTitle, netflixKey, nextNetflixRefresh, NETFLIX_TSV, parseCountriesTsv, parseGlobalTsv, splitSeason, type NetflixEntry } from '../../../shared/catalog/netflix';
import { planHome, planService, type CatalogBackend, type DiscoverQuery, type OfficialLists, type PageRow, type ProviderMap } from '../../../shared/catalog/plan';
import { FLOORS, resolveProviders, type ServiceId } from '../../../shared/catalog/services';
import { limiter } from '../../../shared/catalog/plan';
import type { TmdbClient } from '../upstream/tmdb';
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

/** a Netflix chart read that has failed for less than this is a blip (pages partial, asked again); longer is an outage (pages without the chart) */
export const NETFLIX_BLIP_MS = 12_000;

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
  const p: Record<string, string | number> = { page: q.page ?? 1, sortBy: q.sortBy === 'date.desc' ? (q.kind === 'movie' ? 'primary_release_date.desc' : 'first_air_date.desc') : q.sortBy, watchRegion: q.region };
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

/**
 * A planner / collection query in TMDB's own /discover parameter names, every filter spelled out. Read straight from TMDB (not through
 * Seerr) the shared rows depend on nothing an install configures: Seerr adds its own Discover Region, Discover Language (original-language
 * filter) and display locale to every list, and keeps each answer 6 hours from whenever that Seerr first asked (11 Dec 2026: two installs
 * showed different rows).
 */
export function tmdbCatalogParams(q: DiscoverQuery): Record<string, string | number> {
  const p: Record<string, string | number> = { sort_by: q.sortBy === 'date.desc' ? (q.kind === 'movie' ? 'primary_release_date.desc' : 'first_air_date.desc') : q.sortBy };
  if (q.providers?.length) {
    p.with_watch_providers = q.providers.join('|');
    p.watch_region = q.region;
  }
  if (q.genres) p.with_genres = q.genres;
  if (q.keywords) p.with_keywords = q.keywords;
  if (q.excludeKeywords) p.without_keywords = q.excludeKeywords.split('|').join(',');
  if (q.voteCountGte !== undefined) p['vote_count.gte'] = q.voteCountGte;
  if (q.voteCountLte !== undefined) p['vote_count.lte'] = q.voteCountLte;
  if (q.voteAverageGte !== undefined) p['vote_average.gte'] = q.voteAverageGte;
  if (q.runtimeGte !== undefined) p['with_runtime.gte'] = q.runtimeGte;
  if (q.runtimeLte !== undefined) p['with_runtime.lte'] = q.runtimeLte;
  if (q.language) p.with_original_language = q.language;
  if (q.companies?.length) p.with_companies = q.companies.join('|');
  if (q.kind === 'movie') {
    if (q.company !== undefined) p.with_companies = q.company;
    if (q.dateGte) p['primary_release_date.gte'] = q.dateGte;
    if (q.dateLte) p['primary_release_date.lte'] = q.dateLte;
  } else {
    if (q.network !== undefined) p.with_networks = q.network;
    if (q.dateGte) p['first_air_date.gte'] = q.dateGte;
    if (q.dateLte) p['first_air_date.lte'] = q.dateLte;
  }
  if (q.certLte) {
    p['certification.lte'] = q.certLte;
    p.certification_country = q.region;
  }
  return p;
}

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
  /** when the Netflix files started failing (no chart yet): a blip is partial, an outage is not */
  private nfFailingSince?: number;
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

  /** TMDB itself (TMDB_READ_TOKEN): the lists every shared row is built from are read here, the same for every install; Seerr when unset */
  private tmdb: TmdbClient | null = null;
  useTmdb(t: TmdbClient | null): void {
    this.tmdb = t;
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
      const tm = this.tmdb;
      const lists = tm ? Promise.all([tm.watchProviders('movie', this.cfg.region), tm.watchProviders('tv', this.cfg.region)]) : Promise.all([this.seerr.watchProviders('movie', this.cfg.region), this.seerr.watchProviders('tv', this.cfg.region)]);
      this.providerMap = lists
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
        const tm = this.tmdb;
        const page = tm ? await tm.discover(q.kind, tmdbCatalogParams(q), q.page ?? 1) : q.kind === 'movie' ? await this.seerr.discoverMovies(seerrDiscoverParams(q)) : await this.seerr.discoverTv(seerrDiscoverParams(q));
        return (page.results ?? []).map((r) => candidateFromSeerr({ ...r, mediaType: q.kind } as SeerrMedia));
      }),
    trending: () =>
      this.cache.getAligned('cat:trending:5p', CATALOG_TTL.trending, async () => {
        // TMDB's trending list mixes films and series: two pages left the Shows page about 7 series (under a row's 8, so no Trending at all);
        // five pages give each kind a full row (cached an hour)
        // every page must answer: a list missing a page is not the list (it would be a shorter Trending on this server than on another), so a
        // failure fails the read (the planner marks the page partial and it is read again) instead of being cached for the hour
        const tm = this.tmdb;
        const pages = await Promise.all([1, 2, 3, 4, 5].map((pg) => (tm ? tm.trending(pg) : this.seerr.trending(undefined, pg))));
        return pages.flatMap((x) => x.results ?? []).filter(isMedia).map(candidateFromSeerr);
      }),
    netflix: () => this.netflix(),
  };

  /** Netflix official Top 10 for the region, matched to TMDB; weekly cache (Tuesdays 18:00 UTC), last good kept. */
  async netflix(): Promise<OfficialLists<SeerrMedia> | null> {
    if (!this.cfg.netflix.enabled) return null;
    const now = this.now().getTime();
    if (this.nf && now < this.nf.refreshAt) {
      // no chart at all because the read just failed: a failure (the page is partial and asked again), never "Netflix has no Top 10".
      // Still failing after NETFLIX_BLIP_MS it is an outage on this server (shown on /healthz): pages build without the chart, not
      // partial forever
      if (!this.nf.data && this.netflixError && this.nfFailingSince && now - this.nfFailingSince < NETFLIX_BLIP_MS) throw new Error(this.netflixError);
      return this.nf.data;
    }
    this.nfLoading ??= this.loadNetflix()
      .then((data) => {
        // a chart with holes (searches that failed or matched nothing) is retried in 15 minutes, not held until next Tuesday
        const full = data.films.length >= Math.min(8, this.nfWanted.films) && data.tv.length >= Math.min(8, this.nfWanted.tv);
        // last week's chart read before Netflix published this week's: asked again in an hour (every server moves to the new week together)
        const behind = data.week < expectedNetflixWeek(this.now());
        this.nf = { data, refreshAt: data.incomplete ? now + 60_000 : !full ? now + 15 * 60_000 : behind ? now + 3600_000 : nextNetflixRefresh(this.now()).getTime() };
        this.netflixError = undefined;
        this.nfFailingSince = undefined;
        return data;
      })
      .catch((e: Error) => {
        this.netflixError = e.message;
        // keep the last good week and try again in an hour; with none yet, try again in 5 minutes and say it failed
        const last = this.nf?.data ?? null;
        this.nfFailingSince ??= now;
        const blip = now - this.nfFailingSince < NETFLIX_BLIP_MS;
        // (a blip is read again in 3 s, so the page's own retries can still get the chart)
        this.nf = { data: last, refreshAt: now + (last ? 3600_000 : blip ? 3000 : 5 * 60_000) };
        if (!last && blip) throw e;
        return last;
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
    const res = await this.fetchImpl(url, { headers: { Accept: 'text/tab-separated-values, text/plain' }, signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new Error(`Netflix Top 10 ${url} → ${res.status}`);
    return res.text();
  }

  private async loadNetflix(): Promise<OfficialLists<SeerrMedia>> {
    const [countries, global] = await Promise.all([this.tsv(this.cfg.netflix.countriesUrl), this.tsv(this.cfg.netflix.globalUrl).catch(() => null)]);
    const week = parseCountriesTsv(countries, this.cfg.region);
    if (!week.films.length && !week.tv.length) throw new Error(`Netflix Top 10: no ${this.cfg.region} rows`);
    const g = global ? parseGlobalTsv(global) : null;
    const onNetflix = await this.netflixPopularKeys().catch(() => new Set<string>());
    // entries whose search failed (not "matched nothing"): the chart is served with the hole but marked incomplete
    let errored = 0;
    // a few searches at a time, each retried once: ~40 at once got throttled and left holes in the chart
    const match = async (es: NetflixEntry[], ranked = true): Promise<(Candidate<SeerrMedia> | null)[]> => {
      const out: (Candidate<SeerrMedia> | null)[] = new Array(es.length).fill(null);
      let next = 0;
      const one = async (e: NetflixEntry) => {
        let c: Candidate<SeerrMedia> | null = null;
        let ok = false;
        for (let attempt = 0; attempt < 3 && !c; attempt++) {
          try {
            c = await this.match(e, week.week, onNetflix);
            ok = true;
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          }
        }
        if (!ok) errored++;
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
    return { week: week.week, films: keep(films), tv: keep(tv), nonEnglish: keep(nonEn), ...(errored ? { incomplete: true } : {}) };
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
      const page = this.tmdb ? await this.tmdb.search('multi', q) : await this.seerr.search(q);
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
