// Page plans: which ranked lists feed which row, for Home, Movies / TV Shows and each service page. Runs against any
// CatalogBackend — the BFF's (Seerr, which proxies TMDB) or the demo's (TMDB directly from the browser) — and returns
// fused, deduped, diversity-capped rows of candidates; the caller maps them to TitleSummary with its own availability.
import { chart, fuse, PagePlanner, type Candidate, type MediaKind, type Merged, type SourceList } from './merge';
import { CATEGORIES, FLOORS, SERVICES, WEIGHTS, type CategoryDef, type ServiceId } from './services';
import { certLevel } from '../filters';

export interface DiscoverQuery {
  kind: MediaKind;
  /** TMDB provider ids, OR-ed */
  providers?: number[];
  /** TMDB genre ids, pipe = OR */
  genres?: string;
  keywords?: string;
  /** 'date.desc': newest first by release / first-air date (a stable order: popularity pages shuffle while a long list is read) */
  sortBy: 'popularity.desc' | 'vote_average.desc' | 'vote_count.desc' | 'date.desc';
  voteCountGte?: number;
  // ---- collections (shared/catalog/collections.ts) ----
  /** TMDB company id (films; Seerr's `studio` takes one) */
  company?: number;
  /** several TMDB company ids, OR-ed (TMDB's own discover: films and series; never sent to Seerr) */
  companies?: number[];
  /** TMDB network id (series) */
  network?: number;
  excludeKeywords?: string;
  runtimeGte?: number;
  runtimeLte?: number;
  voteAverageGte?: number;
  voteCountLte?: number;
  /** original language (ISO 639-1) */
  language?: string;
  /** release / first-air date window (ISO yyyy-mm-dd) */
  dateGte?: string;
  dateLte?: string;
  /** kids: US certification ceiling (movies PG, TV TV-PG) */
  certLte?: string;
  page?: number;
  region: string;
}

export interface OfficialLists<D = unknown> {
  week: string;
  /** country chart, e.g. US */
  films: Candidate<D>[];
  tv: Candidate<D>[];
  /** global non-English lists (International row) */
  nonEnglish?: Candidate<D>[];
  /** some entries could not be looked up (a failed search, not "no match"): the chart has holes another server may not have */
  incomplete?: boolean;
}

export interface CatalogBackend<D = unknown> {
  discover(q: DiscoverQuery): Promise<Candidate<D>[]>;
  trending(): Promise<Candidate<D>[]>;
  /** Netflix official Top 10 (matched to TMDB where possible); null when unavailable */
  netflix(): Promise<OfficialLists<D> | null>;
  /** what the trending list really is, when it isn't TMDB's trending (the demo's snapshot: Netflix's global lists) */
  trendingLabel?: { title: string; note?: string };
  /** how a service's popularity ranking is made (shown under "Top 10 on <service>") */
  popularityNote?: string;
}

export type ProviderMap = Partial<Record<ServiceId, number[]>>;

export interface PlanOptions {
  now: Date;
  region?: string;
  /** Movies / TV Shows pages */
  kind?: MediaKind;
  kids?: boolean;
  /** kids: the profile's certification ceiling (default PG / TV-PG) */
  kidsMaxCert?: string;
  /** rows per category list (TMDB pages fetched per query; 1 = 20 titles) */
  pages?: number;
  /**
   * epoch ms: a list that hasn't arrived by then counts as empty for this plan (the request keeps running and fills
   * the cache for the next plan) and `onPartial` is called — a cold page is bounded instead of waiting for everything
   */
  deadline?: number;
  onPartial?: () => void;
  /** discover calls in flight for one plan (default 6) */
  concurrency?: number;
}

export interface PageRow<D = unknown> {
  id: string;
  title: string;
  layout: 'top10' | 'poster';
  items: Merged<D>[];
  service?: ServiceId;
  category?: string;
  /** shown under the row title, e.g. the chart week */
  note?: string;
  /** coverage diagnostics: titles that qualified for the row before the row's size / page-diversity rules cut it, and that size */
  eligible?: number;
  cap?: number;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const kindsFor = (o: PlanOptions): MediaKind[] => (o.kind ? [o.kind] : ['movie', 'tv']);
const KIDS_CATS = new Set(['animation', 'family']);


/** Small concurrency limiter so a cold page doesn't open 40 upstream requests at once. */
export function limiter(n: number) {
  let active = 0;
  const q: (() => void)[] = [];
  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((res, rej) => {
      const run = () => {
        active++;
        fn().then(res, rej).finally(() => {
          active--;
          q.shift()?.();
        });
      };
      if (active < n) run();
      else q.push(run);
    });
}

class Planner<D> {
  private lim: ReturnType<typeof limiter>;
  private memo = new Map<string, Promise<Candidate<D>[]>>();
  partial = false;
  constructor(private b: CatalogBackend<D>, private providers: ProviderMap, private o: PlanOptions) {
    this.lim = limiter(o.concurrency ?? 6);
  }

  /** past the plan's deadline a missing list is an empty one (the upstream call keeps going and fills the cache) */
  private bounded<T>(p: Promise<T>, empty: T): Promise<T> {
    if (this.o.deadline === undefined) return p;
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    return new Promise<T>((res) => {
      const t = setTimeout(() => {
        if (settled) return;
        if (!this.partial) {
          this.partial = true;
          this.o.onPartial?.();
        }
        res(empty);
      }, Math.max(0, this.deadlineLeft()));
      (t as { unref?: () => void }).unref?.();
      p.then((v) => {
        clearTimeout(t);
        res(v);
      }, () => {
        clearTimeout(t);
        res(empty);
      });
    });
  }
  /**
   * A list that FAILED is not an empty list: the page is built without it but marked partial, so it is built again (and the app asks again)
   * instead of a shorter Trending or a missing Top 10 passing as the answer on this install while another install shows the whole page.
   */
  private failed<T>(p: Promise<T>, empty: T): Promise<T> {
    return p.catch(() => {
      if (!this.partial) {
        this.partial = true;
        this.o.onPartial?.();
      }
      return empty;
    });
  }
  private deadlineLeft(): number {
    return (this.o.deadline ?? Infinity) - Date.now();
  }

  private q(q: Omit<DiscoverQuery, 'region' | 'sortBy'>): Promise<Candidate<D>[]> {
    const full: DiscoverQuery = { sortBy: 'popularity.desc', region: this.o.region ?? 'US', ...q, ...(this.o.kids ? { certLte: q.kind === 'movie' ? 'PG' : 'TV-PG' } : {}) };
    const key = JSON.stringify(full);
    let p = this.memo.get(key);
    if (!p) this.memo.set(key, (p = this.bounded(this.failed(this.lim(() => this.b.discover(full)).then((x) => x ?? []), []), [])));
    return p;
  }
  private pages(q: Omit<DiscoverQuery, 'region' | 'sortBy' | 'page'>, atLeast = 1): Promise<Candidate<D>[]> {
    const n = Math.max(1, this.o.pages ?? 1, atLeast);
    return Promise.all(Array.from({ length: n }, (_, i) => this.q({ ...q, page: i + 1 }))).then((xs) => xs.flat());
  }
  allIds(): number[] {
    return [...new Set(Object.values(this.providers).flat() as number[])].sort((a, b) => a - b);
  }
  services(): ServiceId[] {
    return SERVICES.map((s) => s.id).filter((id) => this.providers[id]?.length);
  }
  /** "Popular on <service>" lists, per kind */
  /** two pages (40 titles), so a service's row still has depth after earlier rows took their share of its titles */
  servicePopular(id: ServiceId, kind: MediaKind) {
    const q = { kind, providers: this.providers[id], voteCountGte: kind === 'movie' ? FLOORS.movie : FLOORS.tv };
    return Promise.all([this.q({ ...q, page: 1 }), this.q({ ...q, page: 2 })]).then(([a, b]) => [...a, ...b]);
  }
  serviceNew(id: ServiceId | undefined, kind: MediaKind) {
    // one service: 45 days, since a month's releases on it can be a handful once the not-findable are filtered out. Every service together
    // ("New This Month"): the month it says. Two pages each.
    const since = new Date(this.o.now.getTime() - (id ? 45 : 31) * 86_400_000);
    const q = { kind, providers: id ? this.providers[id] : this.allIds(), dateGte: iso(since), dateLte: iso(this.o.now), voteCountGte: kind === 'movie' ? FLOORS.newMovie : FLOORS.newTv };
    return Promise.all([this.q({ ...q, page: 1 }), this.q({ ...q, page: 2 })]).then(([a, b]) => [...a, ...b]);
  }
  /** not out yet: released between tomorrow and four months from now, most anticipated first (no vote floor — nobody has voted) */
  comingSoon(kind: MediaKind) {
    const from = new Date(this.o.now.getTime() + 86_400_000);
    const to = new Date(this.o.now.getTime() + 120 * 86_400_000);
    return this.q({ kind, dateGte: iso(from), dateLte: iso(to) });
  }
  /** `depth`: pages of 20 to read (a service / brand page reads 3 so a category is never a handful of titles) */
  category(c: CategoryDef, kind: MediaKind, providers?: number[], depth = 1) {
    const genres = kind === 'movie' ? c.movieGenres : c.tvGenres;
    if (!genres && !c.languages) return Promise.resolve([] as Candidate<D>[]);
    return this.pages({ kind, providers: providers ?? this.allIds(), ...(genres ? { genres } : {}), ...(c.languages ? { language: c.languages } : {}), keywords: c.keywords, voteCountGte: kind === 'movie' ? FLOORS.movie : FLOORS.tv }, depth);
  }
  trending = (): Promise<Candidate<D>[]> => {
    const k = 'trending';
    let p = this.memo.get(k);
    if (!p) this.memo.set(k, (p = this.bounded(this.failed(this.lim(() => this.b.trending()).then((x) => x ?? []), []), [])));
    return p;
  };
  private nf: Promise<OfficialLists<D> | null> | null = null;
  netflix(): Promise<OfficialLists<D> | null> {
    return (this.nf ??= this.bounded(this.failed(this.b.netflix().then((x) => {
      if (x?.incomplete) void this.failed(Promise.reject(new Error('chart incomplete')), null);
      return x;
    }), null), null));
  }

  /**
   * Start every list a home page will read, most important first (the limiter is FIFO): the per-service popular lists,
   * trending and the official chart, then New This Month, then the categories. Without this the categories were
   * fetched one after another as the plan reached them — a cold home was a 20-step waterfall.
   */
  prefetchHome(kinds: MediaKind[]): void {
    if (!this.o.kids) void this.netflix();
    void this.trending();
    for (const k of kinds) for (const s of this.services()) void this.servicePopular(s, k);
    for (const k of kinds) void this.serviceNew(undefined, k);
    for (const cat of CATEGORIES) {
      if (this.o.kids && !KIDS_CATS.has(cat.id)) continue;
      for (const k of kinds) void this.category(cat, k, undefined, 2);
    }
  }

  prefetchService(service: ServiceId, kinds: MediaKind[], cats: { cat: CategoryDef; ids: number[] }[]): void {
    if (service === 'netflix' && !this.o.kids) void this.netflix();
    for (const k of kinds) void this.servicePopular(service, k);
    for (const k of kinds) void this.serviceNew(service, k);
    for (const { cat, ids } of cats) for (const k of kinds) void this.category(cat, k, ids, 4);
  }
}

/** kids: a candidate from an un-filtered list (trending, official charts) needs a known US certification within the ceiling */
export function kidsCertOk(o: Pick<PlanOptions, 'kids' | 'kidsMaxCert'>): (c: Candidate) => boolean {
  if (!o.kids) return () => true;
  const ceiling = certLevel(o.kidsMaxCert ?? 'PG');
  return (c) => !!c.cert && certLevel(c.cert) <= ceiling;
}

const opts = (o: PlanOptions, extra: Partial<Parameters<typeof fuse>[1]> = {}) => ({ now: o.now, floors: { movie: FLOORS.movie, tv: FLOORS.tv }, strictLanguage: true, ...extra });
const ofKind = (o: PlanOptions) => (c: Candidate) => !o.kind || c.kind === o.kind;
/** Anime has a section of its own: Japanese-language animation is not repeated in Animation (and the other way round it stays) */
const apart = (cat: CategoryDef, ok: (c: Candidate) => boolean) => (c: Candidate) => ok(c) && (!cat.international || inCategory(cat)(c)) && !(cat.id === 'animation' && c.language === 'ja') && !(cat.id === 'anime' && (c.language ?? 'ja') !== 'ja') && categoryHygiene(cat)(c);
const inCategory = (cat: CategoryDef) => (c: Candidate) => {
  if (cat.international) return !!c.language && c.language !== 'en';
  if (!c.genreIds?.length || !cat.genreIds) return false;
  if (cat.id === 'anime' && c.language && c.language !== 'ja') return false;
  return c.genreIds.some((g) => cat.genreIds!.includes(g));
};

/** TV Talk and News: TMDB also tags talk shows Comedy (The Tonight Show, The Daily Show) — they are not comedy, drama or family titles */
const TALK_NEWS = [10767, 10763];
/** TV Reality (game and competition shows: Jeopardy!, wrestling) */
const REALITY = 10764;
/** a kids' series TMDB also tags Comedy, Action or Sci-Fi: its Kids genre (Bluey, PAW Patrol), or family animation (Phineas and Ferb, Gumball) */
const kidsSeries = (c: Candidate): boolean => {
  const g = c.genreIds ?? [];
  return c.kind === 'tv' && (g.includes(10762) || (g.includes(16) && g.includes(10751)));
};
/**
 * What a category row must never show, whatever genre TMDB also gave the title: talk / news shows outside Reality and
 * Documentary; kids' series outside Family & Kids, Animation and Anime; in Family & Kids, game shows and grown-up sitcoms (TMDB tags Frasier, Bewitched and That '70s Show
 * "Family"): a series is a kids' one when TMDB says Kids, or it is family animation; in International, Japanese
 * animation (it has the Anime row).
 */
export const categoryHygiene = (cat: CategoryDef) => (c: Candidate): boolean => {
  const g = c.genreIds ?? [];
  if (cat.id !== 'reality' && cat.id !== 'documentary' && g.some((x) => TALK_NEWS.includes(x))) return false;
  if (kidsSeries(c) && !KIDS_CATS.has(cat.id) && cat.id !== 'anime') return false;
  if (cat.id === 'family') {
    if (g.includes(REALITY)) return false;
    if (c.kind === 'tv' && !kidsSeries(c)) return false;
  }
  if (cat.international && c.language === 'ja' && g.includes(16)) return false;
  return true;
};

/**
 * A Top 10 is what people watch now: a title counts when it is on the official chart, trending this week, or new
 * (out within the last 18 months). TMDB's popularity alone kept 2005-era procedurals (Criminal Minds, Bones, NCIS)
 * and catalogue films (It's a Wonderful Life) at the top of "Top 10 across your services" all year.
 */
export const currentNow = (now: Date, trendingKeys: ReadonlySet<string>, officialKeys: ReadonlySet<string>) => (c: Candidate): boolean => {
  if (trendingKeys.has(c.key) || officialKeys.has(c.key)) return true;
  if (!c.date) return false;
  return now.getTime() - Date.parse(c.date) <= 548 * 86_400_000;
};

/** Provider membership for badges ("Popular on Max · Hulu"), from every service's popular lists. */
async function providerIndex<D>(p: Planner<D>, kinds: MediaKind[]): Promise<Map<string, { services: [string, number][] }>> {
  const idx = new Map<string, { services: [string, number][] }>();
  await Promise.all(
    p.services().flatMap((s) =>
      kinds.map(async (k) => {
        const xs = await p.servicePopular(s, k);
        xs.forEach((c, i) => {
          const e = idx.get(c.key) ?? { services: [] };
          e.services.push([s, i + 1]);
          idx.set(c.key, e);
        });
      }),
    ),
  );
  return idx;
}

function withProviders<D>(rows: Merged<D>[], idx: Map<string, { services: [string, number][] }>): Merged<D>[] {
  return rows.map((m) => {
    const extra = (idx.get(m.key)?.services ?? []).slice().sort((a, b) => a[1] - b[1]).map(([s]) => s);
    const providers = [...new Set([...m.providers, ...extra])];
    return providers.length === m.providers.length ? m : { ...m, providers };
  });
}

function officialLists<D>(nf: OfficialLists<D> | null, kinds: MediaKind[]): SourceList<D>[] {
  if (!nf) return [];
  const out: SourceList<D>[] = [];
  if (kinds.includes('movie') && nf.films.length) out.push({ source: 'netflix-top10-films', weight: WEIGHTS.official, service: 'netflix', official: true, items: nf.films });
  if (kinds.includes('tv') && nf.tv.length) out.push({ source: 'netflix-top10-tv', weight: WEIGHTS.official, service: 'netflix', official: true, items: nf.tv });
  return out;
}

/** Home (or, with `kind`, the Movies / TV Shows page). */
export async function planHome<D>(b: CatalogBackend<D>, providers: ProviderMap, o: PlanOptions): Promise<PageRow<D>[]> {
  const p = new Planner(b, providers, o);
  const kinds = kindsFor(o);
  const label = o.kind === 'movie' ? 'Movies' : o.kind === 'tv' ? 'Shows' : '';
  const page = new PagePlanner(2, 4);
  const rows: PageRow<D>[] = [];
  const push = (r: Omit<PageRow<D>, 'items'>, items: Merged<D>[], limit: number, group?: string) => {
    const kept = page.take(items, limit, group);
    if (kept) rows.push({ ...r, items: kept, eligible: items.length, cap: limit });
  };
  p.prefetchHome(kinds);
  // kids: the official charts carry no certification, so they aren't even fetched
  const [nf, trending, idx] = await Promise.all([o.kids ? Promise.resolve(null) : p.netflix(), p.trending(), providerIndex(p, kinds)]);
  const svcLists = async (k: MediaKind) =>
    Promise.all(p.services().map(async (s) => ({ source: `svc:${s}:${k}`, weight: WEIGHTS.service, service: s, items: await p.servicePopular(s, k) } as SourceList<D>)));
  const perService = (await Promise.all(kinds.map(svcLists))).flat();
  // Kids: discover queries carry the certification ceiling, but trending and the official charts don't — a title from
  // those lists only counts when its US certification is known and within the ceiling (no cert → not for kids).
  const certOk = kidsCertOk(o);
  const official = officialLists(nf, kinds).map((l) => ({ ...l, items: l.items.filter(certOk) }));
  const trendItems = trending.filter(certOk);
  const trend: SourceList<D> = { source: 'trending', weight: WEIGHTS.trending, items: trendItems };
  const kidsOk = (c: Candidate) => !o.kids || !!c.genreIds?.some((g) => g === 16 || g === 10751 || g === 10762);

  // 1. Top 10 across your services (fused): every service's popular list + Netflix's official chart + trending
  // (only when it really fuses ≥ 2 services; with one service it would just repeat that service's chart)
  if (p.services().length >= 2) {
    // on one of your services (or the official chart), and current: trending, charted or new (see currentNow)
    const onService = new Set(perService.flatMap((l) => l.items.map((c) => c.key)));
    const officialKeys = new Set(official.flatMap((l) => l.items.map((c) => c.key)));
    const now = currentNow(o.now, new Set(trendItems.map((c) => c.key)), officialKeys);
    const ok = (c: Candidate) => ofKind(o)(c) && kidsOk(c) && (onService.has(c.key) || officialKeys.has(c.key));
    const ranked = fuse([...perService, ...official, trend], opts(o, { filter: ok, limit: 60 }));
    // current titles first; the rest only fill a thin week (all ten places are always shown)
    const top = [...ranked.filter(now), ...ranked.filter((c) => !now(c))].slice(0, 30);
    push({ id: 'top10-all', title: label ? `Top 10 ${label} across your services` : 'Top 10 across your services', layout: 'top10' }, withProviders(top, idx), 10, 'top10');
  }
  // 2. (Netflix's own Top 10 lives on its service page; Home and the Films / Shows pages carry only the fused one above)
  // 3. Trending now
  push({ id: 'trending', title: b.trendingLabel?.title ?? 'Trending Now', layout: 'poster', ...(b.trendingLabel?.note ? { note: b.trendingLabel.note } : {}) }, withProviders(fuse([trend], opts(o, { filter: (c) => ofKind(o)(c) && kidsOk(c) })), idx), 20);
  // 4. New this month (lower vote floors)
  const fresh = (await Promise.all(kinds.map(async (k) => ({ source: `new:${k}`, weight: WEIGHTS.service, items: await p.serviceNew(undefined, k) } as SourceList<D>)))).filter((l) => l.items.length);
  if (fresh.length) push({ id: 'new', title: 'New This Month', layout: 'poster' }, withProviders(fuse(fresh, opts(o, { floors: { movie: FLOORS.newMovie, tv: FLOORS.newTv }, freshBoost: 1 })), idx), 20);
  // 4b. Coming soon: titles with a release date ahead (they can't be found on an indexer yet, so the server exempts this row)
  const soon = (await Promise.all(kinds.map(async (k) => ({ source: `soon:${k}`, weight: WEIGHTS.service, items: (await p.comingSoon(k)).filter((c) => c.hasPoster && (!c.date || c.date > iso(o.now))) } as SourceList<D>)))).filter((l) => l.items.length);
  if (soon.length) push({ id: 'coming-soon', title: 'Coming Soon', layout: 'poster' }, withProviders(fuse(soon, opts(o, { floors: { movie: 0, tv: 0 } })), idx), 20);
  // 5. Categories
  for (const cat of CATEGORIES) {
    if (o.kids && !KIDS_CATS.has(cat.id)) continue;
    const lists: SourceList<D>[] = [];
    for (const k of kinds) {
      const items = await p.category(cat, k, undefined, 2);
      if (items.length) lists.push({ source: `cat:${cat.id}:${k}`, weight: WEIGHTS.category, items });
    }
    if (cat.international) {
      for (const l of perService) lists.push({ ...l, source: `${l.source}:intl` });
      if (nf?.nonEnglish?.length)
        lists.push({ source: 'netflix-global-non-english', weight: WEIGHTS.official, service: 'netflix', items: nf.nonEnglish });
    } else {
      if (!lists.length) continue;
      lists.push({ source: 'trending', weight: WEIGHTS.trending, items: trendItems.filter((c) => ofKind(o)(c) && inCategory(cat)(c)) });
      for (const l of official) lists.push({ ...l, items: l.items.filter(inCategory(cat)) });
    }
    if (!lists.some((l) => l.items.length)) continue;
    push(
      { id: `cat-${cat.id}`, title: cat.title, layout: 'poster', category: cat.id },
      withProviders(fuse(lists, opts(o, { international: !!cat.international, filter: apart(cat, ofKind(o)), limit: 40, ...(cat.id === 'anime' ? { languages: ['ja', 'en'] } : {}) })), idx),
      20,
    );
  }
  // 6. Popular on <service>
  for (const s of p.services()) {
    if (o.kids) break;
    const lists = perService.filter((l) => l.service === s);
    const off = s === 'netflix' ? official : [];
    const kept = page.takeFresh(withProviders(fuse([...lists, ...off], opts(o, { filter: ofKind(o) })), idx), 20);
    if (kept) rows.push({ id: `svc-${s}`, title: `Popular on ${SERVICES.find((x) => x.id === s)!.label}`, layout: 'poster', service: s, items: kept, eligible: lists.reduce((n, l) => n + l.items.length, 0), cap: 20 });
  }
  return rows;
}

/** A service page: its Top 10, what's new on it, then its categories. */
export async function planService<D>(b: CatalogBackend<D>, providers: ProviderMap, service: ServiceId, o: PlanOptions): Promise<PageRow<D>[]> {
  const ids = providers[service];
  if (!ids?.length) return [];
  const p = new Planner(b, providers, o);
  const kinds = kindsFor(o);
  const label = SERVICES.find((s) => s.id === service)!.label;
  const page = new PagePlanner(2, 4, 12, 1);
  const rows: PageRow<D>[] = [];
  const push = (r: Omit<PageRow<D>, 'items'>, items: Merged<D>[], limit: number, group?: string) => {
    const kept = page.take(items, limit, group);
    if (kept) rows.push({ ...r, items: kept, eligible: items.length, cap: limit });
  };
  p.prefetchService(service, kinds, CATEGORIES.filter((c) => !o.kids || KIDS_CATS.has(c.id)).map((cat) => ({ cat, ids })));
  // kids never see the official charts (titles there carry no certification)
  const nf = service === 'netflix' && !o.kids ? await p.netflix() : null;
  const pop = await Promise.all(kinds.map(async (k) => ({ source: `svc:${service}:${k}`, weight: WEIGHTS.service, service, items: await p.servicePopular(service, k) } as SourceList<D>)));
  // Netflix: its official charts exactly as published, films and shows separately (never fused into one "official"
  // list); every other service: a popularity ranking, labelled as such
  const charted = nf ? kinds.filter((k) => (k === 'movie' ? nf.films : nf.tv).length) : [];
  for (const k of charted) {
    const list = k === 'movie' ? nf!.films : nf!.tv;
    push({ id: `${service}-top10-${k}`, title: `Top 10 ${k === 'movie' ? 'Films' : 'Shows'} on ${label}`, layout: 'top10', service, note: `Official · US · week of ${nf!.week}` }, chart(`netflix-top10-${k}`, 'netflix', list), 10, 'top10');
  }
  if (!charted.length) {
    // what is watched on it now (trending, or out within 18 months), not its most popular catalogue titles of all time
    const trending = new Set((await p.trending()).map((c) => c.key));
    const cur = currentNow(o.now, trending, new Set());
    const ranked = fuse(pop, opts(o, { limit: 40 }));
    const top = [...ranked.filter(cur), ...ranked.filter((c) => !cur(c))].slice(0, 20);
    push({ id: `${service}-top10`, title: `Top 10 on ${label}`, layout: 'top10', service, note: b.popularityNote ?? 'Ranked by popularity · TMDB watch providers' }, top, 10, 'top10');
  }
  const fresh = await Promise.all(kinds.map(async (k) => ({ source: `new:${service}:${k}`, weight: WEIGHTS.service, service, items: await p.serviceNew(service, k) } as SourceList<D>)));
  push({ id: `${service}-new`, title: `New on ${label}`, layout: 'poster', service }, fuse(fresh, opts(o, { floors: { movie: FLOORS.newMovie, tv: FLOORS.newTv }, freshBoost: 1 })), 20);
  for (const k of kinds) {
    const l = pop.find((x) => x.source.endsWith(`:${k}`));
    if (l?.items.length) push({ id: `${service}-popular-${k}`, title: `Popular ${k === 'movie' ? 'Movies' : 'Shows'}`, layout: 'poster', service }, fuse([l], opts(o)), 20);
  }
  for (const cat of CATEGORIES) {
    if (o.kids && !KIDS_CATS.has(cat.id)) continue;
    const lists: SourceList<D>[] = [];
    for (const k of kinds) {
      const items = await p.category(cat, k, ids, 4);
      if (items.length) lists.push({ source: `${service}:cat:${cat.id}:${k}`, weight: WEIGHTS.category, service, items });
    }
    if (cat.international) for (const l of pop) lists.push({ ...l, source: `${l.source}:intl` });
    if (lists.some((l) => l.items.length)) push({ id: `${service}-cat-${cat.id}`, title: cat.title, layout: 'poster', service, category: cat.id }, fuse(lists, opts(o, { international: !!cat.international, filter: apart(cat, () => true), ...(cat.id === 'anime' ? { languages: ['ja', 'en'] } : {}) })), 20);
  }
  return rows;
}

