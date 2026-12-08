// Search v2: one pipeline for "what can I watch for this word?", over the whole library AND everything that can be got.
//
//  · the LIBRARY side is an in-memory index of every movie and series the profile can see (Jellyfin paged to its own TotalRecordCount),
//    searchable by title, original title, tagline, overview, genres, tags, studios and cast; rebuilt in the background, dropped on library events;
//  · the OBTAINABLE side is Seerr/TMDB: the multi-search pages, the theme's TMDB keyword catalogue (discover) and studios, several pages deep,
//    mapped with the same availability rules as every other surface; "Load more" reads further pages upstream;
//  · the theme layer (shared/search/themes.json) expands "christmas" into xmas / santa / nativity / tags / keywords / the Holiday genre.
// Nothing is cut silently: `total` is every match, pages are cut only by the caller's page size, and the diagnostics say what was left out and why.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { allowedForProfile } from '../../../shared/filters';
import { genreById, type GenreDef } from '../../../shared/genres';
import { SearchIndex, compileQuery, compileTheme, type CompiledQuery, type Hit, type SearchDoc } from '../../../shared/search/engine';
import { fold } from '../../../shared/search/text';
import { buildSearchPage, buildThemeList, docFromSummary } from '../../../shared/search/page';
import { parseQuery } from '../../../shared/search/parse';
import { placesMatching } from '../../../shared/search/places';
import { SERVICES } from '../../../shared/catalog/services';
import { THEMES, themeById, type ThemeDef } from '../../../shared/search/themes';
import { matchEntity, type SearchEntity } from '../../../shared/search/entities';
import type { Person, SearchPage, SearchQuery, ThemeList, TitleSummary } from '../../../shared/types';
import type { JellyfinAdapter } from '../upstream/jellyfin';
import type { SeerrClient, SeerrMovieResult, SeerrPage, SeerrResult, SeerrTvResult } from '../upstream/seerr';
import { fromJellyfin, tmdbImg, tmdbPersonId } from './map';
import { withTimeout } from '../speed';
import type { TmdbIndex } from './tmdbindex';
import type { Spelling } from './spelling';
import { fuzzyScore } from '../../../shared/search/fuzzy';

/** what the service needs from the Catalog (kept as a port so the class is testable on its own) */
export interface SearchPorts {
  jf: JellyfinAdapter;
  cs: () => SeerrClient | null;
  tmdbIndex: () => Promise<TmdbIndex>;
  mapSeerr: (results: (SeerrMovieResult | SeerrTvResult)[]) => Promise<TitleSummary[]>;
  /** kids profiles: only titles with a known certification inside the ceiling */
  kidsSafe: (s: SearchSession, ts: TitleSummary[]) => Promise<TitleSummary[]>;
  /** titles an indexer was already asked about and does not have (cache only); `warm` asks about the first unasked ones in the background */
  notAvailable?: (ts: TitleSummary[]) => Set<string>;
  warm?: (ts: TitleSummary[]) => void;
  /** how many of these an indexer was already asked about and has */
  confirmed?: (ts: TitleSummary[]) => number;
  cacheDir: string;
  now?: () => number;
  /** upstream pages read per source on the first request (each "Load more" past what was read adds this many again) */
  pagesPerStep?: number;
  maxRemotePages?: number;
  libraryTtlMs?: number;
  /** service id → TMDB watch-provider ids, and the household region: a search for a service's name lists what is ON that service */
  providers?: () => Promise<Record<string, number[]>>;
  region?: string;
  /** a studio / franchise the person named: the titles of its collections (the same lists as its brand page), in page order */
  collectionTitles?: (s: SearchSession, ids: string[]) => Promise<TitleSummary[]>;
  /** a person the person named exactly: their films and series (TMDB combined credits), best known first */
  personTitles?: (s: SearchSession, tmdbPersonId: number) => Promise<TitleSummary[]>;
  /** "did you mean": popular title / people words (spelling.ts) */
  spelling?: Pick<Spelling, 'dict' | 'ready' | 'learn'>;
}

export interface SearchSession {
  token: string;
  userId: string;
  seerrUserId?: number;
  profile: { isKids: boolean; maxCert?: string };
}

/** the same pickNamed rule the old pipeline used: an exact keyword / company name, or (loose) a whole word of it */
function pickNamed(list: { id: number; name: string }[] | undefined, q: string, loose = false): number | undefined {
  const n = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const w = n(q);
  if (!list?.length || !w) return undefined;
  // the name exactly as written first: TMDB holds near-twins that only punctuation tells apart ("mecha!" with 2 titles, listed before "mecha" with 300)
  const lit = q.trim().toLowerCase();
  const exact = list.find((k) => k.name.trim().toLowerCase() === lit) ?? list.find((k) => n(k.name) === w);
  if (exact) return exact.id;
  if (!loose) return undefined;
  const words = list.filter((k) => ` ${n(k.name)} `.includes(` ${w} `)).sort((x, y) => n(x.name).length - n(y.name).length);
  return words[0]?.id ?? list.find((k) => n(k.name).startsWith(w))?.id;
}

/** "Studio Ghibli", "Pixar Animation Studios", "A24" for "ghibli" / "pixar" / "a24": the typed name plus only a house word around it */
const HOUSE_WORDS = new Set(['studio', 'studios', 'pictures', 'films', 'film', 'entertainment', 'animation', 'productions', 'production', 'company', 'the', 'inc', 'ltd', 'llc', 'co']);
export function isHouseName(name: string, q: string): boolean {
  const n = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const want = n(q);
  const have = n(name);
  if (!want.length) return false;
  for (let i = 0; i + want.length <= have.length; i++) {
    if (want.every((w, j) => have[i + j] === w)) return have.every((w, j) => (j >= i && j < i + want.length) || HOUSE_WORDS.has(w));
  }
  return false;
}

// ---------- TMDB keyword ids, resolved by name once and kept on disk ----------
export class KeywordStore {
  private map = new Map<string, { id: number | null; at: number }>();
  private loaded: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  constructor(private file: string, private now: () => number = Date.now, private ttlMs = 30 * 86_400_000, private missTtlMs = 3 * 86_400_000) {}

  private load(): Promise<void> {
    return (this.loaded ??= readFile(this.file, 'utf8')
      .then((t) => {
        const j = JSON.parse(t) as { map?: Record<string, { id: number | null; at: number }> };
        for (const [k, v] of Object.entries(j.map ?? {})) this.map.set(k, v);
      })
      .catch(() => undefined));
  }
  private save(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const body = JSON.stringify({ version: 1, map: Object.fromEntries(this.map) });
      void mkdir(dirname(this.file), { recursive: true })
        .then(() => writeFile(`${this.file}.tmp`, body))
        .then(() => rename(`${this.file}.tmp`, this.file))
        .catch(() => undefined);
    }, 500);
    this.saveTimer.unref?.();
  }
  /** id of the TMDB keyword called `name` (exact), looked up through Seerr's /search/keyword once; null = there is none */
  async resolve(name: string, lookup: (n: string) => Promise<{ id: number; name: string }[] | undefined>): Promise<number | null> {
    await this.load();
    const key = fold(name);
    const hit = this.map.get(key);
    if (hit && this.now() - hit.at < (hit.id === null ? this.missTtlMs : this.ttlMs)) return hit.id;
    let list: { id: number; name: string }[] | undefined;
    try {
      list = await lookup(name);
    } catch {
      return hit?.id ?? null; // Seerr is down: don't remember a miss
    }
    const id = pickNamed(list, name) ?? null;
    this.map.set(key, { id, at: this.now() });
    this.save();
    return id;
  }
  seed(name: string, id: number): void {
    this.map.set(fold(name), { id, at: this.now() });
  }
  stats(): { resolved: number; unresolved: string[] } {
    let resolved = 0;
    const unresolved: string[] = [];
    for (const [k, v] of this.map) (v.id === null ? unresolved.push(k) : resolved++);
    return { resolved, unresolved };
  }
}

function addTitle(pool: Pool, t: TitleSummary, src: { themeId?: string; lead?: boolean; qualifies: boolean }): void {
  const cur = pool.titles.get(t.id);
  if (cur) {
    if (src.themeId) cur.themes.add(src.themeId);
    if (src.lead) cur.lead = true;
    if (src.qualifies) cur.q = true;
  } else pool.titles.set(t.id, { t, themes: new Set(src.themeId ? [src.themeId] : []), order: pool.titles.size, lead: !!src.lead, q: src.qualifies });
}

// ---------- the library index ----------
export interface LibrarySnapshot {
  index: SearchIndex;
  at: number;
  ms: number;
  fetched: { movies: number; series: number; total: number; jellyfinTotal: number; /** Live TV recordings and sports items: in Jellyfin, not films or series (their own pages) */ nonCatalog?: number };
  searchable: { movies: number; series: number };
  dropped: Map<string, { count: number; examples: string[] }>;
  fieldCoverage: { overview: number; tags: number; genres: number; people: number; studios: number; tagline: number; originalTitle: number; tmdbId: number };
  /** every library title (for Home coverage checks): id → summary */
  titles: Map<string, TitleSummary>;
}

const note = (m: Map<string, { count: number; examples: string[] }>, reason: string, example: string) => {
  const e = m.get(reason) ?? { count: 0, examples: [] };
  e.count++;
  if (e.examples.length < 5) e.examples.push(example);
  m.set(reason, e);
};

export function docFromJellyfin(it: BaseItemDto, t: TitleSummary): SearchDoc {
  const people = (it.People ?? []).filter((p) => p.Name).slice(0, 24).map((p) => p.Name!);
  return {
    id: t.id,
    kind: t.kind,
    title: t.title,
    originalTitle: it.OriginalTitle && it.OriginalTitle !== t.title ? it.OriginalTitle : undefined,
    tagline: it.Taglines?.[0] ?? undefined,
    overview: t.overview,
    genres: t.genres,
    tags: it.Tags ?? [],
    studios: (it.Studios ?? []).map((x) => x.Name!).filter(Boolean),
    people,
    year: t.year,
    library: true,
    popularity: (t.score ?? 5) * 10,
    ref: t,
  };
}

export { docFromSummary };

// ---------- the obtainable side ----------
interface Source {
  key: string;
  kind: 'search' | 'discover';
  media?: 'movie' | 'tv';
  fetch: (page: number) => Promise<SeerrPage<SeerrResult> | null>;
  themeId?: string;
  /** studio / network / keyword catalogue the person typed: ranks first among the obtainable titles */
  lead?: boolean;
  next: number;
  total: number;
  /** TMDB's own result count for this list (a catalogue the person typed) */
  results?: number;
  /** a complete list whose TMDB size is the size of the catalogue (a service, a studio or keyword, a theme's keywords, a genre): read to its end, counted as "about N" */
  sizes?: boolean;
  /** what this list returns belongs to the query by TMDB's own data (a keyword, a company, a provider, a genre), so a title from it needs no
   *  matching word. A plain text search is TMDB's fuzzy title lookup: its titles count only when the words match ("a24" is not "24 Hours"). */
  qualifies: boolean;
  /** upstream pages per read step (default: the service's pagesPerStep) */
  perStep?: number;
  done: boolean;
}
interface Pool {
  at: number;
  sources: Source[];
  titles: Map<string, { t: TitleSummary; themes: Set<string>; order: number; lead: boolean; q: boolean }>;
  people: Person[];
  pagesRead: number;
  unresolved: string[];
  /** the order titles were first answered in (library and obtainable apart): a later page never re-ranks what an earlier page showed */
  shown?: { lib: Map<string, number>; remote: Map<string, number> };
}

/** what was answered before keeps its place, in that order; titles read since come after, in their own (score) order */
function keepOrder<T extends { doc: { id: string } }>(hits: T[], seen: Map<string, number>): T[] {
  const out = [...hits].sort((a, b) => (seen.get(a.doc.id) ?? Infinity) - (seen.get(b.doc.id) ?? Infinity));
  for (const h of out) if (!seen.has(h.doc.id)) seen.set(h.doc.id, seen.size);
  return out;
}

/** the size of the catalogue the person typed (a service by name): TMDB's own count per media type, so "189+" can say "about 8,500" */
const TMDB_LIST_MAX = 10_000;

function catalogueSize(pool: Pool | null): { total: number; movies: number; shows: number; capped: boolean } | undefined {
  if (!pool) return undefined;
  // TMDB serves at most 500 pages (10,000 titles) of one list and reports a round-number placeholder (20,001) beyond that: never quote more than can be listed
  const one = (media: 'movie' | 'tv') => Math.min(TMDB_LIST_MAX, Math.max(0, ...pool.sources.filter((x) => x.sizes && x.media === media).map((x) => x.results ?? 0)));
  const movies = one('movie');
  const shows = one('tv');
  return movies + shows ? { total: movies + shows, movies, shows, capped: movies >= TMDB_LIST_MAX || shows >= TMDB_LIST_MAX } : undefined;
}

export class SearchService {
  private libs = new Map<string, { snap?: LibrarySnapshot; loading?: Promise<LibrarySnapshot>; stale?: boolean }>();
  private pools = new Map<string, Pool>();
  readonly keywords: KeywordStore;
  private now: () => number;
  /** guards the pool cache against two identical queries fanning out at once */
  private inflight = new Map<string, Promise<unknown>>();

  constructor(private p: SearchPorts) {
    this.now = p.now ?? Date.now;
    this.keywords = new KeywordStore(join(p.cacheDir, 'search-keywords-v2.json'), this.now);
    for (const t of THEMES) for (const id of t.keywordIds ?? []) for (const n of t.keywords ?? []) if (n === t.keywords?.[0]) this.keywords.seed(n, id);
  }

  private get pagesPerStep(): number {
    return this.p.pagesPerStep ?? 3;
  }
  private get maxRemotePages(): number {
    return this.p.maxRemotePages ?? 30;
  }

  // ---------- library ----------
  /** drop the library index: the next search rebuilds it (a library scan finished, Maintainerr removed titles ...) */
  invalidateLibrary(userId?: string): void {
    for (const [k, v] of this.libs) if (!userId || k === userId) v.stale = true;
    this.pools.clear();
  }

  async library(s: SearchSession, opts: { fresh?: boolean } = {}): Promise<LibrarySnapshot> {
    const e = this.libs.get(s.userId) ?? {};
    this.libs.set(s.userId, e);
    const ttl = this.p.libraryTtlMs ?? 5 * 60_000;
    const fresh = e.snap && !e.stale && this.now() - e.snap.at < ttl;
    if (fresh && !opts.fresh) return e.snap!;
    if (!e.loading) {
      e.loading = this.buildLibrary(s)
        .then((snap) => {
          e.snap = snap;
          e.stale = false;
          return snap;
        })
        .finally(() => (e.loading = undefined));
    }
    // a stale index answers at once while the new one builds, except after an explicit invalidation (a new import must show up)
    if (e.snap && !e.stale && !opts.fresh) return e.snap;
    return e.loading;
  }

  private async buildLibrary(s: SearchSession): Promise<LibrarySnapshot> {
    const t0 = this.now();
    const [{ items, total, nonCatalog = 0 }, idx] = await Promise.all([this.p.jf.libraryAll(s.token, s.userId), this.p.tmdbIndex().catch(() => null)]);
    const dropped = new Map<string, { count: number; examples: string[] }>();
    const index = new SearchIndex();
    const titles = new Map<string, TitleSummary>();
    const docs: SearchDoc[] = [];
    const cov = { overview: 0, tags: 0, genres: 0, people: 0, studios: 0, tagline: 0, originalTitle: 0, tmdbId: 0 };
    let movies = 0;
    let series = 0;
    let fm = 0;
    let fs = 0;
    for (const it of items) {
      const isShow = it.Type === 'Series';
      if (isShow) fs++;
      else fm++;
      if (!it.Id || !it.Name) {
        note(dropped, 'no id or name', String(it.Id ?? '?'));
        continue;
      }
      const t = fromJellyfin(it);
      const tm = Number(it.ProviderIds?.Tmdb ?? 0);
      // the TMDB index drops "ghosts" (Radarr / Sonarr no longer have the file) and entries with no file on disk: they are not on the NAS
      if (tm && idx && !idx.has(`${isShow ? 'tv' : 'movie'}:${tm}`)) {
        note(dropped, 'not on the NAS (ghost or file missing on disk)', it.Name);
        continue;
      }
      if (titles.has(t.id)) {
        note(dropped, 'duplicate of another library item (4K / HD versions of one title)', it.Name);
        continue;
      }
      if (s.profile.isKids && !allowedForProfile(t, s.profile)) {
        note(dropped, 'kids profile: certification unknown or above the ceiling', it.Name);
        continue;
      }
      titles.set(t.id, t);
      docs.push(docFromJellyfin(it, t));
      this.p.spelling?.learn(t.title, Math.max(5, t.popularity ?? 0));
      if (isShow) series++;
      else movies++;
      if (it.Overview) cov.overview++;
      if (it.Tags?.length) cov.tags++;
      if (it.Genres?.length) cov.genres++;
      if (it.People?.length) cov.people++;
      if (it.Studios?.length) cov.studios++;
      if (it.Taglines?.length) cov.tagline++;
      if (it.OriginalTitle && it.OriginalTitle !== it.Name) cov.originalTitle++;
      if (tm) cov.tmdbId++;
    }
    index.add(docs);
    return {
      index, at: this.now(), ms: this.now() - t0, titles, dropped, fieldCoverage: cov,
      fetched: { movies: fm, series: fs, total: items.length, jellyfinTotal: total, nonCatalog }, searchable: { movies, series },
    };
  }

  // ---------- obtainable titles ----------
  private async lookupKeyword(name: string, s: SearchSession): Promise<{ id: number; name: string }[] | undefined> {
    const cs = this.p.cs();
    if (!cs) return undefined;
    return (await cs.searchKeyword(name, s.seerrUserId)).results;
  }

  private async buildSources(s: SearchSession, cq: CompiledQuery, themes: ThemeDef[], rawQuery: string, genre?: GenreDef, entity?: SearchEntity): Promise<{ sources: Source[]; unresolved: string[] }> {
    const cs = this.p.cs();
    if (!cs) return { sources: [], unresolved: [] };
    const sources: Source[] = [];
    const unresolved: string[] = [];
    const seenQ = new Set<string>();
    const textQueries = [rawQuery, ...themes.map((t) => t.label)].filter((x) => x && !seenQ.has(fold(x)) && !!seenQ.add(fold(x)));
    for (const tq of textQueries) {
      if (tq.trim().length < 2) continue;
      sources.push({ key: `search:${tq}`, kind: 'search', qualifies: false, fetch: (page) => cs.search(tq, s.seerrUserId, page).catch(() => null), next: 1, total: 0, done: false });
    }
    // each theme: its TMDB keywords (verified ids + names resolved once and cached on disk), one discover list per media type
    for (const th of themes) {
      const ids = new Set<number>(th.keywordIds ?? []);
      // every keyword of the theme (the same set its collections use), resolved together: a cap here hid most of TMDB's Christmas tags
      const names = th.keywords ?? [];
      const got = await Promise.all(names.map((n) => withTimeout(this.keywords.resolve(n, (x) => this.lookupKeyword(x, s)), 2500, null as number | null)));
      got.forEach((id, i) => (id ? ids.add(id) : unresolved.push(names[i]!)));
      if (ids.size) {
        const kw = [...ids].join('|');
        for (const media of ['movie', 'tv'] as const) {
          const q: Record<string, string | number> = { keywords: kw, sortBy: 'popularity.desc' };
          sources.push({
            key: `kw:${th.id}:${media}`, kind: 'discover', media, themeId: th.id, lead: true, qualifies: true, sizes: true, next: 1, total: 0, done: false,
            fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
          });
        }
      }
    }
    // a language theme ("International"): the most popular titles in each of its original languages (one page per step: 16 lists)
    for (const th of themes) {
      for (const lang of th.languages ?? []) {
        for (const media of ['movie', 'tv'] as const) {
          const q: Record<string, string | number> = { language: lang, sortBy: 'popularity.desc' };
          sources.push({
            key: `lang:${th.id}:${lang}:${media}`, kind: 'discover', media, themeId: th.id, qualifies: true, perStep: 1, next: 1, total: 0, done: false,
            fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
          });
        }
      }
    }
    // a plain word that is a TMDB keyword or a studio / network ("pixar", "ghibli"): its catalogue
    // (an entity the person named is its own catalogue: only TMDB's keyword of exactly that name may add to it, never a company that merely
    // contains the word: "marvel" is not "Marvel Knights' best of")
    if (!themes.length && rawQuery.trim().length >= 3 && cq.clauses.length && !entity?.service) {
      // bounded like every other upstream read: a slow Seerr lookup costs the catalogue, never the answer
      const [kw, co] = await Promise.all([
        withTimeout(cs.searchKeyword(rawQuery, s.seerrUserId).catch(() => null), 2500, null),
        entity ? null : withTimeout(cs.searchCompany(rawQuery, s.seerrUserId).catch(() => null), 2500, null),
      ]);
      const kwId = pickNamed(kw?.results, rawQuery);
      // a studio's catalogue only for its own name (exact, or the name with "Studio(s) / Pictures / Films / Entertainment" around it), never a
      // longer name that happens to contain the word
      const coId = pickNamed(co?.results?.filter((c) => isHouseName(c.name, rawQuery)), rawQuery, true);
      if (kwId || coId) {
        for (const media of ['movie', 'tv'] as const) {
          const q: Record<string, string | number> = { sortBy: 'popularity.desc' };
          if (kwId) q.keywords = kwId;
          if (coId) q[media === 'movie' ? 'studio' : 'network'] = coId;
          sources.push({
            key: `kw:${rawQuery}:${media}`, kind: 'discover', media, lead: true, qualifies: true, sizes: true, next: 1, total: 0, done: false,
            fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
          });
        }
      }
    }
    // a streaming service's name ("netflix", "hulu"): everything TMDB lists on that service here, not only what the company produced
    const nq = fold(rawQuery).trim();
    const svc = entity?.service ? SERVICES.find((x) => x.id === entity.service) : !entity && nq.length >= 3 ? SERVICES.find((x) => fold(x.label) === nq || x.id === nq) : undefined;
    if (svc && this.p.providers && this.p.region) {
      const ids = ((await this.p.providers().catch(() => ({}))) as Record<string, number[]>)[svc.id];
      if (ids?.length) {
        for (const media of ['movie', 'tv'] as const) {
          const today = new Date().toISOString().slice(0, 10);
          // the same list as the service's See all: released titles on that service (nothing announced and not out yet)
          const q: Record<string, string | number> = { watchProviders: ids.join('|'), watchRegion: this.p.region, sortBy: 'popularity.desc', [media === 'movie' ? 'primaryReleaseDateLte' : 'firstAirDateLte']: today };
          sources.push({
            key: `svc:${svc.id}:${media}`, kind: 'discover', media, lead: true, qualifies: true, sizes: true, next: 1, total: 0, done: false,
            fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
          });
        }
      }
    }
    // a genre word ("comedies", "horror"): that genre, most popular first
    if (genre && !entity) {
      for (const media of ['movie', 'tv'] as const) {
        const gid = media === 'movie' ? genre.tmdbMovieId : genre.tmdbTvId;
        if (!gid) continue;
        sources.push({
          key: `genre:${genre.id}:${media}`, kind: 'discover', media, qualifies: true, sizes: true, next: 1, total: 0, done: false,
          fetch: (page) => (media === 'movie' ? cs.discoverMovies({ genre: gid, sortBy: 'popularity.desc', page }) : cs.discoverTv({ genre: gid, sortBy: 'popularity.desc', page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
        });
      }
    }
    return { sources, unresolved };
  }

  /** reads the next `n` upstream pages of every source that has more; true when anything was added */
  private async readPages(pool: Pool, n: number): Promise<boolean> {
    let added = false;
    const jobs: Promise<void>[] = [];
    for (const src of pool.sources) {
      if (src.done) continue;
      jobs.push(
        (async () => {
          const pages: number[] = [];
          for (let i = 0; i < Math.min(n, src.perStep ?? n) && !src.done; i++) {
            const pg = src.next + i;
            if (src.total && pg > src.total) break;
            pages.push(pg);
          }
          const got = await Promise.all(pages.map((pg) => withTimeout(src.fetch(pg), 5000, null as SeerrPage<SeerrResult> | null)));
          let ok = 0;
          let empty = false;
          for (const g of got) {
            if (!g) continue;
            ok++;
            if (!g.results?.length) empty = true; // past the end of the list (TMDB reports no pages for an empty list)
            src.total = Math.max(src.total, g.totalPages ?? 0);
            src.results = Math.max(src.results ?? 0, g.totalResults ?? 0);
            pool.pagesRead++;
            const media = g.results.filter((r): r is SeerrMovieResult | SeerrTvResult => r.mediaType === 'movie' || r.mediaType === 'tv' || (!!src.media && !('mediaType' in r && r.mediaType === 'person')));
            // never an adult entry, and from a fuzzy text search never a stub (no poster and next to no votes: fan uploads, parodies, placeholders)
            const real = media.filter((r) => !(r as { adult?: boolean }).adult && (src.qualifies || !!r.posterPath || ((r as { voteCount?: number }).voteCount ?? 0) >= 3));
            const fixed = real.map((r) => ({ ...r, mediaType: (r as { mediaType?: string }).mediaType ?? (src.media === 'tv' ? 'tv' : 'movie') })) as (SeerrMovieResult | SeerrTvResult)[];
            for (const t of await this.p.mapSeerr(fixed)) {
              addTitle(pool, t, src);
              // a data-backed list (keyword / studio / theme) teaches the speller real titles; a fuzzy text search would teach it typos
              if (src.qualifies) this.p.spelling?.learn(t.title, t.popularity);
            }
            if (src.kind === 'search' && g.page === 1) {
              for (const r of g.results) {
                if (r.mediaType !== 'person') continue;
                if (pool.people.some((x) => x.tmdbId === r.id)) continue;
                pool.people.push({
                  id: tmdbPersonId(r.id), tmdbId: r.id, name: r.name, knownFor: 'Acting', bio: '', photo: tmdbImg('w185', r.profilePath) ?? { kind: 'proc', seed: String(r.id), label: r.name, variant: 'person' },
                  credits: [],
                });
              }
            }
            added = true;
          }
          src.next += pages.length;
          if (!ok || empty || (src.total && src.next > src.total)) src.done = true;
          if (src.next > (src.sizes ? 500 : this.maxRemotePages)) src.done = true;
        })(),
      );
    }
    await Promise.all(jobs);
    return added;
  }

  private async pool(s: SearchSession, key: string, make: () => Promise<{ sources: Source[]; unresolved: string[] }>, need: number, after?: (p: Pool) => Promise<void>): Promise<Pool> {
    const ck = `${s.profile.isKids ? `kids:${s.profile.maxCert ?? ''}` : 'all'}|${key}`;
    let pool = this.pools.get(ck);
    if (pool && this.now() - pool.at > 10 * 60_000) pool = undefined;
    if (!pool) {
      const inflight = this.inflight.get(ck);
      if (inflight) return (await inflight) as Pool;
      const mk = (async () => {
        const { sources, unresolved } = await make();
        const p: Pool = { at: this.now(), sources, titles: new Map(), people: [], pagesRead: 0, unresolved };
        await Promise.all([this.readPages(p, this.pagesPerStep), after?.(p).catch(() => undefined)]);
        // every upstream read timed out or failed: a slow moment, not an empty theme. Answer with what there is but never keep it for ten minutes (the next ask reads again).
        if (!p.pagesRead && !p.titles.size && sources.length) return p;
        this.pools.set(ck, p);
        if (this.pools.size > 60) this.pools.delete(this.pools.keys().next().value as string);
        return p;
      })().finally(() => this.inflight.delete(ck));
      this.inflight.set(ck, mk);
      pool = await mk;
    }
    // Load more past what has been read: read further upstream pages until `need` titles exist or nothing is left
    for (let guard = 0; guard < 4 && pool.titles.size < need && pool.sources.some((x) => !x.done); guard++) {
      if (!(await this.readPages(pool, this.pagesPerStep))) break;
    }
    return pool;
  }

  private peekPool(s: SearchSession, key: string): Pool | null {
    const p = this.pools.get(`${s.profile.isKids ? `kids:${s.profile.maxCert ?? ''}` : 'all'}|${key}`);
    return p && this.now() - p.at <= 10 * 60_000 ? p : null;
  }

  /** titles that belong to the query by data (an entity's collections, a person's credits) go to the front of the pool, in their own order */
  private static lead(pool: Pool, ts: TitleSummary[]): void {
    const rest = [...pool.titles.values()];
    pool.titles = new Map();
    for (const t of ts) addTitle(pool, t, { lead: true, qualifies: true });
    for (const e of rest) {
      const cur = pool.titles.get(e.t.id);
      if (cur) {
        for (const th of e.themes) cur.themes.add(th);
      } else pool.titles.set(e.t.id, { ...e, order: pool.titles.size });
    }
  }

  // ---------- the query ----------
  /**
   * A search, spelling included: a word no popular title carries ("fronzen", "stranger thigns"), or one only junk titles carry while a
   * near twin names popular ones ("interstelar", "spiderman"), is corrected, and both spellings are searched at once. The correction's
   * results are shown ("Showing results for ...") only when they are clearly better title matches than the typed words found; otherwise
   * the typed words' results stay and the correction is offered as "Did you mean". `exact` searches the words as typed.
   */
  async search(s: SearchSession, q: SearchQuery): Promise<SearchPage> {
    const text = (q.q ?? '').trim().slice(0, 200);
    const sp = this.p.spelling;
    // the library's own "did you mean" (a word no library title has) only when the words found next to nothing
    const quiet = (pg: SearchPage): SearchPage => (pg.didYouMean && pg.total >= 3 ? { ...pg, didYouMean: undefined } : pg);
    if (!sp || q.theme || q.exact || text.length < 3 || matchEntity(text)) return quiet(await this.searchOnce(s, q));
    await sp.ready();
    const fix = sp.dict.correct(text);
    if (!fix || fold(fix.text) === fold(text)) return quiet(await this.searchOnce(s, q));
    const [orig, alt] = await Promise.all([this.searchOnce(s, q), this.searchOnce(s, { ...q, q: fix.text }).catch(() => null)]);
    if (!alt) return quiet(orig);
    const so = SearchService.strength(orig, text);
    const sa = SearchService.strength(alt, fix.text);
    if (sa > 0 && sa >= Math.max(so, 0.01) * SearchService.BETTER) return { ...alt, query: orig.query, corrected: fix.text, didYouMean: undefined };
    return sa > so ? { ...orig, didYouMean: fix.text } : quiet(orig);
  }

  /** how much better the corrected words' titles must be (popularity of the best close title match) before they replace the typed ones */
  static readonly BETTER = 5;

  /** the popularity of the best title (or person) the page found that really reads like `text` (0: nothing close) */
  static strength(pg: SearchPage, text: string): number {
    let best = 0;
    const t = fold(text);
    for (const it of [...(pg.top?.type === 'title' ? [pg.top.title] : []), ...pg.items]) {
      if (fuzzyScore(text, it.title) < 0.85) continue;
      const lib = it.availability?.state === 'ready' || it.availability?.state === 'partial';
      best = Math.max(best, lib ? Math.max(10, it.popularity ?? 0) : Math.max(0.1, it.popularity ?? 0));
    }
    for (const p of pg.people ?? []) if (fold(p.name) === t) best = Math.max(best, 10);
    return best;
  }

  private async searchOnce(s: SearchSession, q: SearchQuery): Promise<SearchPage> {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const pageSize = Math.max(10, Math.min(120, Math.floor(q.pageSize ?? 60)));
    const theme = q.theme ? themeById(q.theme) : undefined;
    if (q.theme && !theme) throw Object.assign(new Error('Unknown theme'), { statusCode: 404 });
    if (theme && theme.kids === false && s.profile.isKids) throw Object.assign(new Error('Not available on this profile'), { statusCode: 403 });
    const text = (q.q ?? '').trim().slice(0, 200);
    // a studio, franchise or service named exactly ("marvel", "pixar movies", "star wars", "hbo"): its real catalogue, never a theme or a genre
    const entity = theme ? undefined : matchEntity(text);
    const parsed = parseQuery(text);
    const genre = !entity && parsed.genres[0] ? genreById(parsed.genres[0]) : undefined;
    const cq: CompiledQuery = theme ? compileTheme(theme) : compileQuery(text, entity ? { themes: false } : {});
    const themes = theme ? [theme] : cq.themes.filter((h) => h.score >= 0.8 || cq.themes.length === 1).map((h) => h.theme).filter((t) => !(s.profile.isKids && t.kids === false));
    const lib = await this.library(s);
    // 1) library hits (the whole library, every field)
    let libHits = lib.index.search(cq, { prefix: !theme && !entity });
    const wantRemote = !!this.p.cs();
    const needRemote = Math.max(0, page * pageSize - libHits.length) + pageSize;
    const key = theme ? `theme:${theme.id}` : entity ? `ent:${entity.id}` : `q:${fold(text)}|${parsed.genres.join(',')}`;
    const after = async (p: Pool): Promise<void> => {
      if (entity?.collections.length && this.p.collectionTitles) {
        const ts = await withTimeout(this.p.collectionTitles(s, entity.collections), 8000, [] as TitleSummary[]);
        SearchService.lead(p, ts);
      }
    };
    // "On the NAS" lists library titles only, but a library title that belongs by TMDB's data (a keyword-only Christmas film) still counts:
    // the lists already read for this query are used (never fetched just for this filter, so it stays instant)
    const pool = !wantRemote || !(theme || cq.clauses.length) ? null : q.where === 'nas' ? this.peekPool(s, key) : await this.pool(s, key, () => this.buildSources(s, cq, themes, theme ? '' : text, genre, entity), needRemote, after);
    // a person named exactly ("tom hanks"): their films and series lead (TMDB credits), then what else the words find
    if (pool && !theme && !entity && !themes.length && this.p.personTitles) {
      const who = pool.people.find((p) => fold(p.name) === fold(text));
      const pk = `person:${who?.tmdbId}`;
      if (who?.tmdbId && !pool.unresolved.includes(pk)) {
        const ts = await withTimeout(this.p.personTitles(s, who.tmdbId), 6000, [] as TitleSummary[]);
        if (ts.length) {
          SearchService.lead(pool, ts);
          pool.unresolved.push(pk); // marks the pool as enriched (kept with it for ten minutes)
        }
      }
    }

    // an entity: titles in its catalogue, or carrying its name as whole words in the title (or, in the library, in the studio credits)
    const fq = fold(text);
    // whole words, the possessive too ("Marvel's Agents of S.H.I.E.L.D." folds to "marvels agents ...")
    const has = (hay: string) => { const h = ` ${fold(hay)} `; return h.includes(` ${fq} `) || h.includes(` ${fq}s `); };
    const named = (d: SearchDoc) => has(`${d.title} ${d.originalTitle ?? ''}`) || (d.studios ?? []).some(has);
    if (entity) libHits = libHits.filter((h) => named(h.doc) || !!pool?.titles.get(h.doc.id)?.lead);

    // 2) obtainable hits: scored by the same engine; the ones a TMDB list returned for this keyword / studio / theme stay even when no word of ours matches
    const have = new Set(libHits.map((h) => h.doc.id));
    const remoteDocs: SearchDoc[] = [];
    const order = new Map<string, number>();
    const lead = new Set<string>();
    const qual = new Set<string>();
    if (pool) {
      let i = 0;
      for (const [id, e] of pool.titles) {
        if (have.has(id)) continue;
        const own = lib.index.get(id);
        if (own) {
          // a library title a TMDB list puts under this keyword / studio but whose own text has no match (a keyword-only Christmas film): still a library hit
          if (!e.q) continue;
          libHits.push({ doc: { ...own, themes: [...(own.themes ?? []), ...e.themes] }, score: e.lead ? 104 : e.themes.size ? 8 : 4, fields: e.themes.size ? ['keywords'] : ['collection'], themes: [...e.themes] });
          have.add(id);
          continue;
        }
        remoteDocs.push(docFromSummary(e.t, [...e.themes]));
        order.set(id, i++);
        if (e.lead) lead.add(id);
        if (e.q) qual.add(id);
      }
      libHits.sort((a, b) => b.score - a.score || (b.doc.popularity ?? 0) - (a.doc.popularity ?? 0));
    }
    const remoteIndex = new SearchIndex(remoteDocs);
    let remoteHits = remoteDocs.length ? remoteIndex.search(cq, { prefix: !theme && !entity }) : [];
    if (entity) remoteHits = remoteHits.filter((h) => lead.has(h.doc.id) || named(h.doc));
    const matched = new Set(remoteHits.map((h) => h.doc.id));
    // titles no word matched: only those a data-backed list returned (a fuzzy text lookup alone is not a match)
    const rest: Hit[] = remoteDocs.filter((d) => !matched.has(d.id) && qual.has(d.id)).map((d) => ({ doc: d, score: 1 - (order.get(d.id) ?? 0) / Math.max(1, remoteDocs.length) / 2, fields: ['title'], themes: [...(pool?.titles.get(d.id)?.themes ?? [])] }));
    for (const h of [...remoteHits, ...rest]) if (lead.has(h.doc.id)) h.score += 100; // a studio's / keyword's / person's catalogue the person typed leads
    // the whole query is a theme ("christmas", "xmas", or its own page): its tagged titles lead by popularity, so Elf and Home Alone come before a
    // little-known special that merely has the word in its title (a title match is no better evidence than TMDB's own tag)
    const ft = fold(text);
    const wholeTheme = !entity && themes.length === 1 && (!!theme || fold(themes[0]!.label) === ft || (themes[0]!.aliases ?? []).some((a) => fold(a) === ft));
    if (wholeTheme) for (const h of [...remoteHits, ...rest]) if (lead.has(h.doc.id)) h.score = 100 + Math.min(0.99, Math.log10(1 + (h.doc.popularity ?? 0)) / 4);
    // a title named exactly what was typed ("severance", "breaking bad", "batman") comes first, most popular first: TMDB also files the word as a
    // keyword, and its keyword catalogue (led above) holds obscure films that carry the name only as a foreign or alternative title
    if (!theme && !entity && !wholeTheme && ft) {
      const bare = (x: string) => x.replace(/^the /, '');
      for (const h of [...remoteHits, ...rest]) if (bare(fold(h.doc.title)) === bare(ft)) h.score = 1000 + Math.min(0.99, Math.log10(1 + (h.doc.popularity ?? 0)) / 4);
    }
    // within the lead, the catalogue's own order (release order for a saga, the brand page's order for a studio) unless a title names the query
    const remoteAll = [...remoteHits, ...rest].sort((a, b) => b.score - a.score || (order.get(a.doc.id) ?? 0) - (order.get(b.doc.id) ?? 0));

    // 3) a kids profile: only obtainable titles with a known certification inside the ceiling (the library index was filtered when it was built)
    let remoteOk = remoteAll;
    if (s.profile.isKids) {
      const ok = new Set((await this.p.kidsSafe(s, remoteAll.map((h) => h.doc.ref))).map((t) => t.id));
      remoteOk = remoteAll.filter((h) => ok.has(h.doc.id));
    }
    // 3b) the availability rule every row follows: a title the indexers were asked about and do not have stays out of the results too
    if (this.p.notAvailable && remoteOk.length) {
      const missing = this.p.notAvailable(remoteOk.map((h) => h.doc.ref));
      if (missing.size) remoteOk = remoteOk.filter((h) => !missing.has(h.doc.id));
      this.p.warm?.(remoteOk.slice(0, 12).map((h) => h.doc.ref));
    }
    // 3c) Load more reads further down TMDB's lists while the person pages: a title found later must not push one in ahead of what
    // earlier pages already showed (page 3 repeated page 2 and skipped as many). Order is kept per query for the pool's life.
    if (pool) {
      const shown = (pool.shown ??= { lib: new Map(), remote: new Map() });
      libHits = keepOrder(libHits, shown.lib);
      remoteOk = keepOrder(remoteOk, shown.remote);
    }
    // 4) filters, facet counts, library-first order, sort and the page itself (shared with the demo)
    return buildSearchPage({
      query: q, text, theme, themes, libHits, remoteHits: remoteOk, people: entity ? [] : pool?.people, upstreamMore: !!pool?.sources.some((x) => !x.done), ...(() => { const c = catalogueSize(pool); return c ? { upstreamTotal: c.total, upstreamMovies: c.movies, upstreamShows: c.shows, upstreamCapped: c.capped, confirmed: this.p.confirmed?.(remoteOk.map((h) => h.doc.ref)) } : {}; })(),
      places: entity ? undefined : placesMatching(text, { kids: s.profile.isKids }), didYouMean: entity ? null : lib.index.didYouMean(text), kids: s.profile.isKids, isNatural: parsed.isNatural,
    });
  }

  // ---------- taxonomy ----------
  themeList(opts: { kids?: boolean; now?: Date } = {}): ThemeList {
    return buildThemeList(opts.now ?? new Date(this.now()), { kids: opts.kids });
  }
}
