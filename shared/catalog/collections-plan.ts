// Builds one collection's row from its recipe (shared/catalog/collections.ts) against any CollectionBackend — the
// BFF's (Seerr: discover + /search/keyword + /search/company + seed details + /collection/{id}) or the demo's bundled
// snapshot (`curated`). Pure apart from the backend calls; tested in tests/unit/collections.test.ts.
import { normTitle } from './netflix';
import { fuse, type Candidate, type MediaKind, type SourceList } from './merge';
import { kidsCertOk, limiter, type CatalogBackend, type DiscoverQuery, type PageRow } from './plan';
import { FLOORS, WEIGHTS } from './services';
import { certLevel } from '../filters';
import { companiesOf } from './owners';
import { collectionById, collectionRowId, inWindow, kindsOf, localDay, type CollectionDef, type KindQuery, type Seed, type TitleRef } from './collections';

export interface SeedResult<D> {
  /** the seed film's TMDB collection, every part */
  parts?: Candidate<D>[];
  /** the seed series' first network */
  network?: number;
  /** every network of the series that matched the seed's `match` pattern */
  networks?: number[];
}

export interface CollectionBackend<D = unknown> extends CatalogBackend<D> {
  /** TMDB keyword id by exact name (normalised), null when TMDB has none */
  keyword?(name: string): Promise<number | null>;
  company?(name: string): Promise<number | null>;
  seed?(s: Seed): Promise<SeedResult<D> | null>;
  /** curated titles resolved by exact title + year (unresolved ones are left out), in list order */
  titles?(list: readonly TitleRef[]): Promise<Candidate<D>[]>;
  /** a hand-curated list for this collection (the demo snapshot); null = build it from the recipe */
  curated?(id: string, kind?: MediaKind): Promise<Candidate<D>[] | null>;
  /**
   * discover takes several companies at once (OR) and filters SERIES by production company too: TMDB's own discover does,
   * Seerr's does not (one `studio` per call, films only). Without it a studio row is films only, one list per company.
   */
  orCompanies?(): boolean;
}

/** a studio row from the ownership catalog lists everything with a few votes (sorted by popularity, so the best known lead);
 * the old 1,000-vote floors left most of a big studio's films and every one of its series off its page */
export const STUDIO_FLOORS = { movie: FLOORS.newMovie, tv: FLOORS.newTv } as const;

export interface CollectionPlanOptions {
  now: Date;
  region?: string;
  /** the Movies / Shows pages: one media kind */
  kind?: MediaKind;
  kids?: boolean;
  kidsMaxCert?: string;
  /** discover pages per list (1 = 20 titles) */
  pages?: number;
  /** titles in the row */
  limit?: number;
  concurrency?: number;
}

/** how many more discover pages a list whose recipe filters after the fetch may read, and the size of a full page */
const DEEP_PAGES = 4;
const DISCOVER_PAGE_SIZE = 20;

/** two discover queries that differ only by page */
const sameVariant = (a: DiscoverQuery, b: DiscoverQuery): boolean => JSON.stringify({ ...a, page: 0 }) === JSON.stringify({ ...b, page: 0 });

/** the year of a candidate's release / first-air date ('' when undated) */
const yearKey = (c: Candidate): string => (c.date ?? '').slice(0, 4);

/**
 * One title once per row: regional duplicates (two TMDB ids for the same title, year and kind — "Big Brother" US vs another region's) collapse to the
 * best record: the most votes, then a poster, then the lower id. Undated titles are never merged (nothing says they are the same). Order is kept
 * (the survivor takes the place of the first copy).
 */
export function dedupeSameTitle<T extends Candidate>(items: T[]): T[] {
  const best = new Map<string, T>();
  const better = (a: T, b: T) => (b.voteCount ?? 0) - (a.voteCount ?? 0) > 0 || ((b.voteCount ?? 0) === (a.voteCount ?? 0) && (b.hasPoster ? 1 : 0) - (a.hasPoster ? 1 : 0) > 0);
  // the original language too: Universal's Spanish-language Drácula (1931) is its own film, shot beside the English Dracula (1931)
  const keyOf = (c: T) => (yearKey(c) && normTitle(c.title) ? `${c.kind}|${normTitle(c.title)}|${yearKey(c)}|${c.language ?? ''}` : '');
  for (const c of items) {
    const k = keyOf(c);
    if (!k) continue;
    const cur = best.get(k);
    if (!cur || better(cur, c)) best.set(k, c);
  }
  const out: T[] = [];
  const placed = new Set<string>();
  for (const c of items) {
    const k = keyOf(c);
    if (!k) out.push(c);
    else if (!placed.has(k)) {
      placed.add(k);
      out.push(best.get(k)!);
    }
  }
  return out;
}

/**
 * The upstream could not be asked (Seerr / TMDB down, timing out, rate-limiting): the row's answer is UNKNOWN, not empty. It is thrown
 * instead of answered as `null`, so callers can tell "this collection has no titles" (hide it) from "we couldn't find out right now"
 * (keep what was shown, ask again). A fresh install's first minutes hid every keyword-built Christmas collection this way (11 Dec).
 */
export class CollectionLookupError extends Error {
  constructor(what: string) {
    super(`collection lookup failed: ${what}`);
    this.name = 'CollectionLookupError';
  }
}

/** resolve `a|b` alias entries: the first alias that resolves, per entry. An entry none of whose aliases could even be asked throws. */
async function resolveAll(entries: string[] | undefined, fn: ((n: string) => Promise<number | null>) | undefined): Promise<number[] | null> {
  if (!entries?.length) return [];
  // TMDB ids ("#4242") need no lookup; a name does
  if (!fn && !entries.every((e) => /^#\d+$/.test(e.split('|')[0]!.trim()))) return null;
  const ids: number[] = [];
  for (const e of entries) {
    let failed = 0;
    let found = false;
    const aliases = e.split('|');
    for (const alias of aliases) {
      // "#90333": a TMDB company id, for houses whose name search is ambiguous (never needs a lookup)
      if (/^#\d+$/.test(alias.trim())) {
        ids.push(Number(alias.trim().slice(1)));
        found = true;
        break;
      }
      const id = await fn!(alias.trim()).catch(() => {
        failed++;
        return null;
      });
      if (typeof id === 'number') {
        ids.push(id);
        found = true;
        break;
      }
    }
    // "no such keyword" (every alias answered, none matched) is a real answer; an alias that could not be asked leaves the entry unknown
    if (!found && failed) throw new CollectionLookupError(`"${aliases[0]!.trim()}"`);
  }
  return [...new Set(ids)];
}

const iso = (d: Date) => {
  const l = localDay(d);
  return `${l.y}-${String(l.m).padStart(2, '0')}-${String(l.d).padStart(2, '0')}`;
};

/** the discover certification ceiling for a kids profile (the same ladder as the BFF's kidsParams) */
export function kidsCeiling(kind: MediaKind, maxCert = 'PG'): string {
  const lvl = certLevel(maxCert);
  return kind === 'movie' ? (['G', 'PG', 'PG-13', 'R'][lvl] ?? 'PG') : (['TV-G', 'TV-PG', 'TV-14', 'TV-MA'][lvl] ?? 'TV-PG');
}

/** does a candidate fit the recipe's per-kind genre / language rules? */
function fitsRecipe(def: CollectionDef, c: Candidate): boolean {
  const kq: KindQuery | undefined = c.kind === 'movie' ? def.source.movie : def.source.tv;
  if (!kq) return false;
  const g = c.genreIds ?? [];
  if (kq.requireGenres?.length && !g.some((x) => kq.requireGenres!.includes(x))) return false;
  if (kq.excludeGenres?.length && g.some((x) => kq.excludeGenres!.includes(x))) return false;
  const langs = def.source.languages;
  if (langs?.length && (!c.language || !langs.includes(c.language))) return false;
  return true;
}

/**
 * One collection as a row: its discover lists (one per company / network / language variant, per media kind) or its
 * resolved seeds / curated titles, fused (reciprocal rank), filtered by the recipe, ≥ 4 titles or null. Kids: only
 * `kids: true` collections; discover asks TMDB for the certification ceiling; un-filtered lists (seed parts, curated
 * titles) need a known certification within it — the BFF then checks every title's certification again.
 */
export async function planCollection<D>(b: CollectionBackend<D>, idOrDef: string | CollectionDef, o: CollectionPlanOptions): Promise<PageRow<D> | null> {
  const def = typeof idOrDef === 'string' ? collectionById(idOrDef) : idOrDef;
  if (!def) return null;
  if (o.kids && !def.kids) return null;
  if (def.window && !inWindow(def.window, o.now)) return null;
  const kinds = kindsOf(def).filter((k) => !o.kind || k === o.kind);
  if (!kinds.length) return null;
  const s = def.source;
  // a studio's companies on the day the row is built: its own and everything it owns then (shared/catalog/owners.ts)
  const companyRefs = s.owner ? companiesOf(s.owner, o.now) : s.companies;
  const orCompanies = !!b.orCompanies?.();
  const floors = { movie: s.votes?.movie ?? (s.owner ? STUDIO_FLOORS.movie : FLOORS.movie), tv: s.votes?.tv ?? (s.owner ? STUDIO_FLOORS.tv : FLOORS.tv) };
  const lim = limiter(o.concurrency ?? 4);
  const certOk = kidsCertOk(o);
  const today = iso(o.now);
  const released = (c: Candidate) => !!c.date && c.date <= today;
  const lists: SourceList<D>[] = [];

  const curated = b.curated ? await b.curated(def.id, o.kind).catch(() => null) : null;
  if (curated) {
    lists.push({ source: `curated:${def.id}`, weight: WEIGHTS.category, items: curated.filter((c) => kinds.includes(c.kind) && certOk(c)) });
  } else {
    const [kw, xkw, companies] = await Promise.all([resolveAll(s.keywords, b.keyword?.bind(b)), resolveAll(s.excludeKeywords, b.keyword?.bind(b)), resolveAll(companyRefs, b.company?.bind(b))]);
    // a recipe whose keywords / companies can't be resolved is hidden, never shown as a plain genre list
    if (kw === null || companies === null || (s.keywords?.length && !kw.length)) return null;
    let networks: number[] = [...(s.networks ?? [])];
    let partsFound = false;
    if (s.seeds?.length) {
      if (!b.seed) return null;
      const res = await Promise.all(s.seeds.map((x) => b.seed!(x).catch(() => null)));
      networks = [...new Set([...networks, ...res.flatMap((r) => r?.networks ?? (typeof r?.network === 'number' ? [r.network] : []))])];
      res.forEach((r, i) => {
        if (!r?.parts?.length || !kinds.includes('movie')) return;
        partsFound = true;
        lists.push({ source: `seed:${i}`, weight: WEIGHTS.category, items: r.parts.filter((c) => released(c) && certOk(c)) });
      });
      if (!partsFound && !networks.length) return null;
    }
    if (s.titles?.length) {
      if (!b.titles) return null;
      const ts = await b.titles(s.titles).catch(() => [] as Candidate<D>[]);
      lists.push({ source: 'titles', weight: WEIGHTS.category, items: ts.filter((c) => kinds.includes(c.kind) && certOk(c)) });
    }
    // discover: films unless the seeds already gave the films (a saga) or the list is curated; series unless curated
    const queries: DiscoverQuery[] = [];
    const pages = Math.max(1, o.pages ?? 1);
    for (const kind of kinds) {
      if (s.titles?.length) continue;
      if (kind === 'movie' && s.seeds?.some((x) => x.take === 'collection')) continue;
      if (kind === 'tv' && s.seeds?.some((x) => x.take === 'network') && !networks.length) continue;
      // Seerr's discover filters series by NETWORK only (a production company applies to films): a studio recipe's series query would be
      // plain popular TV (Love Boat on the National Geographic page). Series come in through a network seed or not at all.
      // TMDB's own discover does filter series by company (orCompanies): then a studio's series come in too.
      if (kind === 'tv' && companyRefs?.length && !networks.length && !kw.length && !orCompanies) continue;
      const kq = (kind === 'movie' ? s.movie : s.tv)!;
      const floor = kind === 'movie' ? floors.movie : floors.tv;
      const lte = s.released?.lte && s.released.lte < today ? s.released.lte : today;
      const base: DiscoverQuery = {
        kind,
        sortBy: s.sortBy ?? 'popularity.desc',
        region: o.region ?? 'US',
        ...(kq.genres ? { genres: kq.genres } : {}),
        ...(kw.length ? { keywords: kw.join('|') } : {}),
        ...(xkw?.length ? { excludeKeywords: xkw.join('|') } : {}),
        ...(s.runtime?.gte ? { runtimeGte: s.runtime.gte } : {}),
        ...(s.runtime?.lte ? { runtimeLte: s.runtime.lte } : {}),
        ...(s.voteAverageGte ? { voteAverageGte: s.voteAverageGte } : {}),
        voteCountGte: floor,
        ...(s.votes?.lte ? { voteCountLte: s.votes.lte } : {}),
        ...(s.released?.gte ? { dateGte: s.released.gte } : {}),
        dateLte: lte,
        ...(s.providers?.length ? { providers: s.providers } : {}),
        ...(o.kids ? { certLte: kidsCeiling(kind, o.kidsMaxCert) } : {}),
      };
      let variants: DiscoverQuery[] = [base];
      if (kind === 'tv' && networks.length) {
        variants = variants.flatMap((v) => networks.map((network) => ({ ...v, network })));
        // a studio's own series that aired elsewhere (Nat Geo's Welcome to Earth on Disney+) come in by company too, where discover can (TMDB)
        if (companyRefs?.length && orCompanies && companies.length) variants.push({ ...base, companies: [...companies].sort((x, y) => x - y) });
      }
      else if (companyRefs?.length && (kind === 'movie' || orCompanies)) {
        if (!companies.length) continue;
        // one query for every company (TMDB ORs them: one popularity order for the whole studio), or one per company (Seerr)
        variants = orCompanies ? [{ ...base, companies: [...companies].sort((x, y) => x - y) }] : companies.map((company) => ({ ...base, company }));
      }
      if (s.languages?.length) variants = variants.flatMap((v) => s.languages!.map((language) => ({ ...v, language })));
      for (const v of variants) for (let p = 1; p <= pages; p++) queries.push({ ...v, page: p });
      // a studio's page also carries what it has coming (no votes yet, so no floor): shown with its date, ranked after what is out
      if (kind === 'movie' && def.group === 'studios' && companyRefs?.length && !s.released?.lte) {
        const tomorrow = iso(new Date(o.now.getTime() + 86_400_000));
        const horizon = iso(new Date(o.now.getTime() + 548 * 86_400_000));
        for (const v of variants) queries.push({ ...v, voteCountGte: 0, dateGte: tomorrow, dateLte: horizon, sortBy: 'popularity.desc', page: 1 });
      }
    }
    let discoverFailed = 0;
    // a page that failed is asked once more before it counts as empty (a lost page silently cut a long studio list short, 19 Dec 2026)
    const got = await Promise.all(queries.map((q) => lim(() => b.discover(q)).catch(() => lim(() => b.discover(q))).catch(() => (discoverFailed++, [] as Candidate<D>[]))));
    // every list failed to load: the row is unknown (Seerr down), not empty
    if (queries.length && discoverFailed === queries.length && !lists.some((l) => l.items.length)) throw new CollectionLookupError('discover');
    got.forEach((items, i) => {
      const q = queries[i];
      if (items.length) lists.push({ source: `d:${q.kind}:${q.company ?? q.companies?.join('|') ?? q.network ?? ''}:${q.language ?? ''}:${q.page}`, weight: WEIGHTS.category, items });
    });
    // TMDB's popularity order shuffles while a long list is paged (19 Dec 2026, live: Toho 457 results, 435 distinct over every page;
    // Searchlight 122 -> 119; A Whisker Away, Throne of Blood, Kinds of Kindness never came back). A popularity read that reached the
    // END of its list (a short last page) is read again newest-first, a stable order, over the same pages: the whole set, every time.
    // A read that stops short of the end (a row's top 40) is a ranking, not the whole list, and pays nothing extra.
    if (pages > 1) {
      const whole = queries.map((q, i) => ({ q, n: got[i]!.length })).filter((x) => x.q.sortBy === 'popularity.desc' && x.q.voteCountGte !== 0 && x.q.page === pages && x.n < 2 * DISCOVER_PAGE_SIZE);
      const again: DiscoverQuery[] = [];
      for (const { q } of whole) {
        // pages this variant actually filled (the empty tail needs no second read)
        const filled = queries.filter((x, i) => sameVariant(x, q) && got[i]!.length > 0).length;
        for (let p = 1; p <= Math.max(1, filled) + 1; p++) again.push({ ...q, sortBy: 'date.desc', page: p });
      }
      const res = await Promise.all(again.map((q) => lim(() => b.discover(q)).catch(() => lim(() => b.discover(q))).catch(() => [] as Candidate<D>[])));
      res.forEach((items, i) => {
        const q = again[i]!;
        // a low weight: it completes the set; the popularity pages keep ranking it
        if (items.length) lists.push({ source: `ds:${q.kind}:${q.company ?? q.companies?.join('|') ?? q.network ?? ''}:${q.language ?? ''}:${q.page}`, weight: WEIGHTS.category * 0.25, items });
      });
    }
    // A rule discover can't express (Seerr has no "without genre": Japanese Live Action drops the anime that fills TMDB's Japanese list) is applied
    // here, after the fetch, so a full list can come back with a handful of survivors. Such a list is read further, page by page, until the row is
    // full or TMDB runs out (at most DEEP_PAGES more; each page is cached like the first). Recipes without such a rule never pay for it.
    const want = o.limit ?? 20;
    for (const kind of kinds) {
      const kq = kind === 'movie' ? s.movie : s.tv;
      if (!kq?.excludeGenres?.length && !kq?.requireGenres?.length) continue;
      const fits = (c: Candidate<D>) => c.kind === kind && fitsRecipe(def, c) && released(c) && certOk(c);
      const survivors = () => new Set(lists.filter((l) => l.source.startsWith(`d:${kind === 'movie' ? 'movie' : 'tv'}:`)).flatMap((l) => l.items.filter(fits).map((c) => c.key))).size;
      let last = queries.map((q, i) => ({ q, n: got[i]!.length })).filter((x) => x.q.kind === kind && x.q.page === pages && x.q.voteCountGte !== 0);
      for (let extra = 1; extra <= DEEP_PAGES && survivors() < want; extra++) {
        // only a list that came back full has more behind it
        const more = last.filter((x) => x.n >= DISCOVER_PAGE_SIZE).map((x) => ({ ...x.q, page: pages + extra }));
        if (!more.length) break;
        const before = survivors();
        const res = await Promise.all(more.map((q) => lim(() => b.discover(q)).catch(() => [] as Candidate<D>[])));
        res.forEach((items, i) => {
          const q = more[i]!;
          if (items.length) lists.push({ source: `d:${q.kind}:${q.company ?? q.companies?.join('|') ?? q.network ?? ''}:${q.language ?? ''}:${q.page}`, weight: WEIGHTS.category, items });
        });
        last = more.map((q, i) => ({ q, n: res[i]!.length }));
        if (survivors() === before) break; // a page that adds nothing new: TMDB has run out of matching titles
      }
    }
  }
  // No top-up: a narrow recipe (keywords AND a genre, a high rating bar) shows only its exact matches. Padding it with same-genre titles put
  // non-Christmas romances under "Festive Romance"; a row with fewer than 4 real matches is hidden instead.
  if (!lists.some((l) => l.items.length)) return null;
  const limit = o.limit ?? 20;
  let items = fuse(lists, { now: o.now, floors, languages: s.languages?.length ? s.languages : ['en'], filter: (c) => kinds.includes(c.kind) && fitsRecipe(def, c), limit: Math.max(limit, 40), maxPerCollection: s.order === 'release' || s.titles || def.group === 'studios' || limit > 100 ? 99 : 2 });
  if (s.order === 'release') items = items.slice().sort((a, b2) => (a.date ?? '9999') < (b2.date ?? '9999') ? -1 : (a.date ?? '9999') > (b2.date ?? '9999') ? 1 : 0);
  else if (s.titles && !curated) {
    // a curated list keeps its own order (most recent winner first)
    const order = new Map<string, number>();
    lists.filter((l) => l.source === 'titles').forEach((l) => l.items.forEach((c, i) => order.set(c.key, i)));
    items = items.slice().sort((a, b2) => (order.get(a.key) ?? 999) - (order.get(b2.key) ?? 999));
  }
  items = dedupeSameTitle(items);
  // a studio / brand row ends with announced and untitled films that have no poster yet: a blank card. A released title stays; an unreleased one
  // stays only with a poster (shown greyed, as before)
  if (def.group === 'studios') items = items.filter((c) => c.hasPoster || released(c));
  items = items.slice(0, limit);
  if (items.length < 4) return null;
  return { id: collectionRowId(def.id), title: def.title, layout: 'poster', items, note: def.subtitle };
}
