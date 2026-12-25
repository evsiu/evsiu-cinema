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
import { allowedForProfile, isOnNas } from '../../../shared/filters';
import { GENRES, genreById, type GenreDef } from '../../../shared/genres';
import { SearchIndex, compileQuery, compileTheme, type CompiledQuery, type Hit, type SearchDoc } from '../../../shared/search/engine';
import { STOP_WORDS, expandAbbreviations, fold, queryLanguage, queryTerms, titleKey, words } from '../../../shared/search/text';
import { buildSearchPage, buildThemeList, docFromSummary } from '../../../shared/search/page';
import { parseQuery } from '../../../shared/search/parse';
import { placesMatching } from '../../../shared/search/places';
import { SERVICES } from '../../../shared/catalog/services';
import { THEMES, themeById, type ThemeDef } from '../../../shared/search/themes';
import { matchEntity, namesEntity, nearEntity, type SearchEntity } from '../../../shared/search/entities';
import type { Person, SearchPage, SearchQuery, ThemeList, TitleSummary } from '../../../shared/types';
import type { JellyfinAdapter } from '../upstream/jellyfin';
import type { SeerrClient, SeerrMovieResult, SeerrPage, SeerrResult, SeerrTvResult } from '../upstream/seerr';
import { fromJellyfin, tmdbImg, tmdbPersonId } from './map';
import { withTimeout } from '../speed';
import { span } from '../trace';
import type { TmdbIndex } from './tmdbindex';
import type { Spelling } from './spelling';
import { allowedTypos, editDistance, fuzzyScore } from '../../../shared/search/fuzzy';
import { countryCode, describeIntent, parseIntent, satisfies, type Checkable, type Intent } from '../../../shared/search/intent';
import { matchThemes } from '../../../shared/search/themes';
import { isUnreleased } from '../../../shared/release-gate';
import type { TmdbClient } from '../upstream/tmdb';
import type { Wikidata } from '../upstream/wikidata';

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
  /** a studio / franchise the person named, or a theme's shelves: the titles of its collections (the same lists as its brand page), in page order */
  /** `limit`: how deep each list is read (a network's page interleaves its channels: Sherlock is BBC's 166th); `anySeason`: a holiday's shelf
   *  outside its window too; `failed`: told when a list could not be read whole */
  collectionTitles?: (s: SearchSession, ids: string[], limit: number, o?: { anySeason?: boolean; failed?: () => void }) => Promise<TitleSummary[]>;
  /** a person the person named exactly: their films and series (TMDB combined credits), best known first */
  personTitles?: (s: SearchSession, tmdbPersonId: number) => Promise<TitleSummary[]>;
  /** "did you mean": popular title / people words (spelling.ts) */
  spelling?: Pick<Spelling, 'dict' | 'ready' | 'learn'>;
  /** direct TMDB reads (TMDB_READ_TOKEN): origin countries, several languages, companies on series, people */
  tmdb?: () => TmdbClient | null;
  /** Wikidata: the films a studio released as well as made (A24's Hereditary), best known first */
  wikidata?: () => Wikidata | null;
}

/** a facet search: the parsed facets and what the residual words named (a person, a studio, a TMDB keyword, a franchise / service) */
export interface FacetSpec {
  intent: Intent;
  by?: { type: 'person'; id: number; label: string; person: Person } | { type: 'company'; id: number; label: string } | { type: 'keyword'; ids: number[]; label: string } | { type: 'entity'; entity: SearchEntity; label: string };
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

/**
 * The typed words are a person's name or a part of it: a surname or first name ("nolan", "denzel"), a short form ("leo dicaprio") or a
 * name still being typed ("tom han"). Every typed word is one of the name's words or the start of one (two letters for the last word).
 */
export function namesPerson(q: string, name: string): boolean {
  const qs = fold(q).split(' ').filter(Boolean);
  const ns = fold(name).split(' ').filter(Boolean);
  if (!qs.length || qs.length > ns.length) return false;
  const used = new Set<number>();
  return qs.every((w, i) => {
    const min = i === qs.length - 1 ? 2 : 3;
    const j = ns.findIndex((n, k) => !used.has(k) && (n === w || (w.length >= min && n.startsWith(w))));
    if (j < 0) return false;
    used.add(j);
    return true;
  });
}

/** "Studio Ghibli", "Pixar Animation Studios", "A24" for "ghibli" / "pixar" / "a24": the typed name plus only a house word around it */
const HOUSE_WORDS = new Set(['studio', 'studios', 'pictures', 'films', 'film', 'entertainment', 'animation', 'productions', 'production', 'company', 'the', 'inc', 'ltd', 'llc', 'co']);
/** the title carries this TMDB tag (or the genre of that name) as whole words in its own tags / keywords / genres */
export function hasTag(d: SearchDoc, tag: string): boolean {
  const k = ` ${fold(tag)} `;
  return [...(d.tags ?? []), ...(d.keywords ?? []), ...d.genres].some((x) => { const f = ` ${fold(x)} `; return f.includes(k) || f.includes(k.replace(/ $/, 's ')); });
}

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
/** the second word of a holiday's sibling tag on TMDB ("diwali festival", "christmas eve", "thanksgiving dinner"), never "easter egg" */
const OCCASION_WORDS = new Set(['festival', 'celebration', 'celebrations', 'dinner', 'special', 'party', 'eve', 'day', 'night', 'season', 'spirit', 'holiday', 'morning', 'feast']);
export class KeywordStore {
  private map = new Map<string, { id: number | null; ids?: number[]; at: number }>();
  private loaded: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  constructor(private file: string, private now: () => number = Date.now, private ttlMs = 30 * 86_400_000, private missTtlMs = 3 * 86_400_000) {}

  private load(): Promise<void> {
    return (this.loaded ??= readFile(this.file, 'utf8')
      .then((t) => {
        const j = JSON.parse(t) as { map?: Record<string, { id: number | null; ids?: number[]; at: number }> };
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
  async resolve(name: string, lookup: (n: string) => Promise<{ id: number; name: string }[] | undefined>, failed?: () => void): Promise<number | null> {
    await this.load();
    const key = fold(name);
    const hit = this.map.get(key);
    if (hit && this.now() - hit.at < (hit.id === null ? this.missTtlMs : this.ttlMs)) return hit.id;
    let list: { id: number; name: string }[] | undefined;
    try {
      list = await lookup(name);
    } catch {
      if (!hit) failed?.(); // (not an answer: a shared row built without this tag is incomplete, not shorter)
      return hit?.id ?? null; // Seerr is down: don't remember a miss
    }
    const id = pickNamed(list, name) ?? null;
    this.map.set(key, { id, at: this.now() });
    this.save();
    return id;
  }
  /**
   * TMDB's other tags for the same occasion, named the word plus one occasion word ("diwali festival", "thanksgiving dinner",
   * "halloween party"): Monkey Man carries only "diwali festival". Looked up once with the word and kept like an id.
   */
  async occasions(name: string, lookup: (n: string) => Promise<{ id: number; name: string }[] | undefined>, failed?: () => void): Promise<number[]> {
    await this.load();
    const key = `~occasions:${fold(name)}`;
    const hit = this.map.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.ids ?? [];
    let list: { id: number; name: string }[] | undefined;
    try {
      list = await lookup(name);
    } catch {
      if (!hit) failed?.();
      return hit?.ids ?? [];
    }
    const base = fold(name);
    const ids = (list ?? []).filter((k) => { const n = fold(k.name); return n.startsWith(`${base} `) && OCCASION_WORDS.has(n.slice(base.length + 1)); }).map((k) => k.id);
    this.map.set(key, { id: null, ids, at: this.now() });
    this.save();
    return ids;
  }
  seed(name: string, id: number): void {
    this.map.set(fold(name), { id, at: this.now() });
  }
  stats(): { resolved: number; unresolved: string[] } {
    let resolved = 0;
    const unresolved: string[] = [];
    for (const [k, v] of this.map) if (!k.startsWith('~')) (v.id === null ? unresolved.push(k) : resolved++);
    return { resolved, unresolved };
  }
}

function addTitle(pool: Pool, t: TitleSummary, src: { themeId?: string; lead?: boolean; qualifies: boolean; typed?: boolean; side?: boolean; boost?: boolean; central?: boolean; extra?: boolean; saga?: boolean }, rank?: number): void {
  const cur = pool.titles.get(t.id);
  const tq = src.typed && !src.side && rank !== undefined ? rank : undefined;
  const ts = src.typed && src.side && rank !== undefined ? rank : undefined;
  if (cur) {
    if (src.themeId) cur.themes.add(src.themeId);
    if (src.lead) cur.lead = true;
    if (src.qualifies) cur.q = true;
    if (rank !== undefined) cur.rank = Math.min(cur.rank ?? Infinity, rank);
    if (tq !== undefined) cur.tq = Math.min(cur.tq ?? Infinity, tq);
    if (ts !== undefined) cur.ts = Math.min(cur.ts ?? Infinity, ts);
    if (src.boost) cur.b = true;
    if (src.central) cur.c = true;
    if (!src.extra) delete cur.x;
    if (src.saga) cur.sg = true;
  } else pool.titles.set(t.id, { t, themes: new Set(src.themeId ? [src.themeId] : []), order: pool.titles.size, lead: !!src.lead, q: src.qualifies, ...(rank !== undefined ? { rank } : {}), ...(tq !== undefined ? { tq } : {}), ...(ts !== undefined ? { ts } : {}), ...(src.boost ? { b: true } : {}), ...(src.central ? { c: true } : {}), ...(src.extra ? { x: true } : {}), ...(src.saga ? { sg: true } : {}) });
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

/** no library at all (a shared row's search) */
const EMPTY_LIBRARY = (): LibrarySnapshot => ({
  index: new SearchIndex([]), at: 0, ms: 0, fetched: { movies: 0, series: 0, total: 0, jellyfinTotal: 0 }, searchable: { movies: 0, series: 0 }, dropped: new Map(),
  fieldCoverage: { overview: 0, tags: 0, genres: 0, people: 0, studios: 0, tagline: 0, originalTitle: 0, tmdbId: 0 }, titles: new Map(),
});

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
    countries: (it.ProductionLocations ?? []).map((c) => countryCode(c)).filter((c): c is string => !!c),
    people,
    year: t.year,
    library: true,
    popularity: (t.score ?? 5) * 10,
    ref: t,
  };
}

export { docFromSummary };

/** the words of a sentence that only carry it ("i want to watch that movie where ... goes into ...") */
const SENTENCE_FILL = new Set(('i im want wanna to watch see find looking look for that this the a an movie movies film films show shows series tv one where which who whose ' +
  'about with in on of and or but goes go going gets get got is are was were be been has have had me my you your it its there they them he she his her ' +
  'some something like called named from into onto out up guy girl man woman people thing kind can could would should do does did remember forgot what').split(' '));

/** words around a theme that still mean the theme itself ("christmas movies", "the best zombie films") */
const THEME_FILL = new Set(words(['the', 'a', 'an', 'movie', 'movies', 'film', 'films', 'show', 'shows', 'series', 'tv', 'best', 'good', 'great', 'top', 'some', 'about', 'with', 'for', 'of', 'and', 'on', 'in', 'to', 'watch', 'new', 'old', 'classic', 'classics', 'all', 'time', 'family'].join(' ')));
/** every word of the query is the theme's label or an alias (a typo of one counts), or filler */
export function themeCovers(t: { label: string; aliases?: string[] }, text: string): boolean {
  const qs = words(text);
  const names = [t.label, ...(t.aliases ?? [])].map((a) => words(a));
  return names.some((aw) => {
    const near = (w: string) => aw.some((a) => a === w || (w.length >= 4 && editDistance(w, a, 2) <= allowedTypos(Math.min(w.length, a.length))));
    return qs.some(near) && qs.every((w) => near(w) || THEME_FILL.has(w));
  });
}

/** how deep a theme's shelf is read */
const THEME_SHELF_LIMIT = 200;
/** what a theme's own tag or shelf is worth in its ranking, as powers of ten of votes */
const OWN_TAG_VOTES = 1.8;

// ---------- the obtainable side ----------
interface Source {
  key: string;
  kind: 'search' | 'discover';
  media?: 'movie' | 'tv';
  fetch: (page: number) => Promise<SeerrPage<SeerrResult> | null>;
  themeId?: string;
  /** studio / network / keyword catalogue the person typed: ranks first among the obtainable titles */
  lead?: boolean;
  /** the film series of a widely seen film the words name ("batman": The Dark Knight, with Batman Begins): kept beside the titles that hold the words */
  saga?: boolean;
  /** a second account of a named studio's titles (Wikidata): a little-known title only it lists comes after the brand's own catalogue */
  extra?: boolean;
  next: number;
  total: number;
  /** read steps in a row where a page timed out (a cold TMDB moment): the page is asked again, the list ends after three */
  fails?: number;
  /** TMDB's own result count for this list (a catalogue the person typed) */
  results?: number;
  /** a complete list whose TMDB size is the size of the catalogue (a service, a studio or keyword, a theme's keywords, a genre): read to its end, counted as "about N" */
  sizes?: boolean;
  /** what this list returns belongs to the query by TMDB's own data (a keyword, a company, a provider, a genre), so a title from it needs no
   *  matching word. A plain text search is TMDB's fuzzy title lookup: its titles count only when the words match ("a24" is not "24 Hours"). */
  qualifies: boolean;
  /** upstream pages per read step (default: the service's pagesPerStep) */
  perStep?: number;
  /** pages its first read step takes (a theme's own tag: its 100 best-known titles are the page, Hocus Pocus is about the 70th) */
  firstStep?: number;
  /** TMDB's text search for the words exactly as typed (not a theme's label), or another spelling of them */
  typed?: boolean;
  /** a films-only / series-only search for the words: its top answers may stay beside a well-known exact title (Cobra Kai for "karate kid"),
   *  never lead ("us" in series is The Office (US), "1984" American Horror Story: 1984) */
  side?: boolean;
  /** a list whose titles rank first among the facet's (TMDB's "romantic comedy" tag inside "romcom") */
  boost?: boolean;
  /** a holiday's own tag AND TMDB's "holiday" tag: films about the holiday, ranked before films that only pass through it (Home Alone before Harry Potter) */
  central?: boolean;
  /** a text search's words */
  query?: string;
  done: boolean;
  /** pages asked for before the first read step (page 1 of a text search starts while the keyword / studio lookups run) */
  early?: Map<number, Promise<SeerrPage<SeerrResult> | null>>;
}

/**
 * Seerr's discover parameters in TMDB's own names, for the lists search reads straight from TMDB (Seerr adds a hop that answered in 0.3 to
 * 3 s on the NAS, 10 Dec, against TMDB's 0.1 to 0.3 s). null: a parameter without a known TMDB twin, so that list stays on Seerr.
 */
export function tmdbDiscoverParams(media: 'movie' | 'tv', p: Record<string, string | number>): Record<string, string | number> | null {
  const names: Record<string, string> = {
    keywords: 'with_keywords', sortBy: 'sort_by', genre: 'with_genres', language: 'with_original_language', watchProviders: 'with_watch_providers',
    watchRegion: 'watch_region', voteCountGte: 'vote_count.gte', withRuntimeGte: 'with_runtime.gte', withRuntimeLte: 'with_runtime.lte', page: 'page',
    voteAverageGte: 'vote_average.gte', certificationLte: 'certification.lte', certificationCountry: 'certification_country',
    ...(media === 'movie'
      ? { studio: 'with_companies', primaryReleaseDateGte: 'primary_release_date.gte', primaryReleaseDateLte: 'primary_release_date.lte' }
      : { network: 'with_networks', firstAirDateGte: 'first_air_date.gte', firstAirDateLte: 'first_air_date.lte' }),
  };
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === 'certificationMode') continue; // Seerr's switch for certification.lte; TMDB needs none
    const t = names[k];
    if (!t) return null;
    out[t] = v;
  }
  return out;
}

/** the most upstream pages one read step asks a source for at once (a step that needs many reads them together, not 3 at a time) */
const MAX_STEP_PAGES = 12;
/** a page that took longer than 5 s: asked again by the next read step (a fetch that answered null is a failure, not a slow moment) */
const SLOW = { results: [], page: 0, totalPages: 0, totalResults: 0, slow: true } as unknown as SeerrPage<SeerrResult>;
/** starts reading a page now; the read step that wants it takes the same answer */
const warmPage = (src: Source, page: number): Promise<SeerrPage<SeerrResult> | null> => {
  src.early ??= new Map();
  let p = src.early.get(page);
  if (!p) {
    p = withTimeout(span(`up.${src.kind}`, () => src.fetch(page)), 5000, SLOW as SeerrPage<SeerrResult> | null);
    src.early.set(page, p);
  }
  return p;
};
const takePage = (src: Source, page: number): Promise<SeerrPage<SeerrResult> | null> => {
  const p = src.early?.get(page);
  if (p) {
    src.early!.delete(page);
    return p;
  }
  return withTimeout(span(`up.${src.kind}`, () => src.fetch(page)), 5000, SLOW as SeerrPage<SeerrResult> | null);
};
interface Pool {
  at: number;
  sources: Source[];
  /** rank: the best position a title had in any one list (0 = first of a list): lists of different media / sort orders interleave by it */
  /** tq: the title's place in TMDB's own text search for the words as typed (it reads alternative and foreign titles too) */
  /** ts: its place in TMDB's films-only or series-only search for the words (a side list: it may keep a title, never lifts one) */
  titles: Map<string, { t: TitleSummary; themes: Set<string>; order: number; lead: boolean; q: boolean; rank?: number; tq?: number; ts?: number; b?: boolean; c?: boolean; x?: boolean; sg?: boolean }>;
  people: Person[];
  /** TMDB's own first answer to the typed words was this person ("nolan", "denzel", "leo dicaprio", "tom han") */
  firstPerson?: number;
  pagesRead: number;
  unresolved: string[];
  /** a shared search's pool missing a keyword lookup or a list's first page: answered, never kept, and the answer says so */
  incomplete?: boolean;
  /** the order titles were first answered in (library and obtainable apart): a later page never re-ranks what an earlier page showed */
  shown?: { lib: Map<string, number>; remote: Map<string, number> };
  /** per filter set: the order its pages were shown in */
  pageOrder?: Map<string, Map<string, number>>;
  /** the search that built the pool, and the credits of the people its first page named, asked for as soon as that page landed
   *  (a person who leads the answer no longer waits for the rest of the lists first: "the bear", "moana" spent ~250 ms after them) */
  s?: SearchSession;
  people0?: Map<number, { user: string; titles: Promise<TitleSummary[]> }>;
}

/** what was answered before keeps its place, in that order; titles read since come after, in their own (score) order */
/** the shown-order map of one filter set of a pool's query (kind, where, sort, genre, decade, score) */
function pagesShown(pool: Pool, q: SearchQuery): Map<string, number> {
  const k = JSON.stringify([q.kind ?? 'all', q.where ?? 'all', q.sort ?? 'relevance', q.genre ?? '', q.decade ?? '', q.minScore ?? '', q.pageSize ?? '']);
  const all = (pool.pageOrder ??= new Map());
  if ((q.page ?? 1) <= 1) all.delete(k);
  let m = all.get(k);
  if (!m) all.set(k, (m = new Map()));
  return m;
}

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
  /** what a query meant (facets + the residual's TMDB resolution), kept ten minutes */
  private specs = new Map<string, { at: number; spec: FacetSpec | null }>();
  /** facet checks under way: a query asked twice at once (the page and its spelling twin, the legacy route) shares one */
  private specRuns = new Map<string, Promise<FacetSpec | null>>();

  /** "maybe": the words might name facets or a title ("the dark knight", "dark", "heat 1995"), so a title search may start beside the check */
  static facetMaybe(text: string): boolean {
    const i = parseIntent(text);
    return i.weak && !i.strong;
  }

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
        note(dropped, 'not in the library (ghost or file missing on disk)', it.Name);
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
  private async lookupKeyword(name: string, s: SearchSession, shared = false): Promise<{ id: number; name: string }[] | undefined> {
    const up = this.upstream(shared);
    if (!up) return undefined;
    return (await up.searchKeyword(name, s.seerrUserId)).results;
  }

  /**
   * TMDB has no such genre for this kind (Noir and Sports for either, Horror / Romance / Thriller / Music for series): it files them under a
   * keyword of that name. Those keyword ids, OR-joined for discover; null = the genre has an id of its own, '' = there is no such keyword.
   */
  async genreKeywords(s: SearchSession, genre: string | undefined, kind: 'movie' | 'show'): Promise<string | null> {
    const g = genre ? genreById(genre) : undefined;
    if (!g || (kind === 'movie' ? g.tmdbMovieId : g.tmdbTvId)) return null;
    const names = g.id === 'noir' ? ['film noir', 'neo-noir'] : [g.name];
    const ids = await Promise.all(names.map((n) => withTimeout(this.keywords.resolve(n, (x) => this.lookupKeyword(x, s, true)), 5000, null as number | null)));
    return ids.filter((x) => x).join('|');
  }

  /**
   * Where search reads: Seerr's text search (its answers carry each title's request / fetch state), and TMDB itself for the keyword / studio
   * lookups and the catalogue lists when the TMDB token is set (the same lists, a hop shorter: the lookups took ~1.1 s through Seerr, gating
   * every list behind them). A list with a parameter TMDB's discover doesn't name the same way stays on Seerr.
   */
  private upstream(shared = false): Pick<NonNullable<ReturnType<SearchPorts['cs']>>, 'search' | 'searchKeyword' | 'searchCompany' | 'discoverMovies' | 'discoverTv'> | null {
    const cs = this.p.cs();
    if (!cs) return null;
    const tm = this.p.tmdb?.() ?? null;
    if (!tm) return cs;
    const disc = <M extends 'movie' | 'tv'>(media: M, p: Record<string, string | number>, u?: number) => {
      const tp = tmdbDiscoverParams(media, p);
      if (!tp) return media === 'movie' ? cs.discoverMovies(p, u) : cs.discoverTv(p, u);
      const { page, ...rest } = tp;
      return tm.discover(media, rest, Number(page ?? 1));
    };
    return {
      // a shared row's text search reads TMDB itself, in English (Seerr's adds its own display language and a 6-hour cache of its own).
      // A person's search stays on Seerr: reading every text page straight from TMDB (PR 273, 13 Dec) made the live eval's cold searches
      // slower (p50 227-269 -> 441 ms, p90 0.5-1.1 -> 1.6 s): TMDB slows uncached pages when ~20+ arrive at once from one address, and
      // Seerr's own queue spaced them out. Seerr failing: TMDB answers.
      search: shared ? ((q, _u, page) => tm.search('multi', q, page ?? 1) as ReturnType<typeof cs.search>) : (q, u, page) => cs.search(q, u, page).catch(() => tm.search('multi', q, page ?? 1)) as ReturnType<typeof cs.search>,
      searchKeyword: (q, u) => tm.searchKeyword(q).catch(() => cs.searchKeyword(q, u)),
      searchCompany: (q, u) => tm.searchCompany(q).catch(() => cs.searchCompany(q, u)),
      discoverMovies: (p, u) => disc('movie', p, u) as ReturnType<typeof cs.discoverMovies>,
      discoverTv: (p, u) => disc('tv', p, u) as ReturnType<typeof cs.discoverTv>,
    };
  }

  private async buildSources(s: SearchSession, cq: CompiledQuery, themes: ThemeDef[], rawQuery: string, genre?: GenreDef, entity?: SearchEntity, shared = false): Promise<{ sources: Source[]; unresolved: string[]; incomplete?: boolean }> {
    const cs = this.upstream(shared);
    if (!cs) return { sources: [], unresolved: [] };
    // a shared row waits longer for a lookup, and one that times out or fails makes the answer incomplete (asked again), never a shorter list
    let incomplete = false;
    const failed = () => void (incomplete = true);
    const lookupMs = shared ? 5000 : 2500;
    const sources: Source[] = [];
    const unresolved: string[] = [];
    const seenQ = new Set<string>();
    const textQueries = [rawQuery, ...themes.map((t) => t.label)].filter((x) => x && !seenQ.has(fold(x)) && !!seenQ.add(fold(x)));
    for (const tq of textQueries) {
      // one letter or digit is a title too ("M", "X", "9"): TMDB answers it, and an exact title still leads
      if (!tq.trim()) continue;
      sources.push({ key: `search:${tq}`, kind: 'search', query: tq, qualifies: false, typed: tq === rawQuery, fetch: (page) => cs.search(tq, s.seerrUserId, page).catch(() => null), next: 1, total: 0, done: false });
    }
    if (rawQuery.trim() && !entity) sources.push(...this.variantSources(rawQuery));
    // a studio brand ("a24"): what it released as well as its brand page (Hereditary, Midsommar)
    if (entity?.studio) {
      const st = this.studioSource(entity.label);
      if (st) sources.push(st);
    }
    // the words' first page is read now, beside the keyword / studio lookups below (it was a whole round after them)
    for (const src of sources) void warmPage(src, 1);
    // each theme: its TMDB keywords (verified ids + names resolved once and cached on disk), one discover list per media type
    for (const th of themes) {
      const ids = new Set<number>(th.keywordIds ?? []);
      // every keyword of the theme (the same set its collections use), resolved together: a cap here hid most of TMDB's Christmas tags
      const names = th.keywords ?? [];
      const got = await Promise.all(names.map((n) => withTimeout(this.keywords.resolve(n, (x) => this.lookupKeyword(x, s, shared), failed), lookupMs, null as number | null, failed)));
      got.forEach((id, i) => (id ? ids.add(id) : unresolved.push(names[i]!)));
      // a holiday's sibling tags ("diwali festival" holds Monkey Man), from the same keyword lookups
      if (th.group === 'holidays') {
        const more = await Promise.all(names.map((n) => withTimeout(this.keywords.occasions(n, (x) => this.lookupKeyword(x, s, shared), failed), lookupMs, [] as number[], failed)));
        for (const m of more) for (const id of m) ids.add(id);
      }
      // a theme that is a TMDB genre ("horror", "westerns"): the genre's own list; its tags stand in for a kind TMDB has no such genre for
      const byTag = (['movie', 'tv'] as const).filter((m) => !th.tmdbGenres?.[m]);
      for (const media of ['movie', 'tv'] as const) {
        const gid = th.tmdbGenres?.[media];
        if (!gid) continue;
        for (const sortBy of ['popularity.desc', 'vote_count.desc'] as const) {
          sources.push({
            key: `genre:${th.id}:${media}:${sortBy}`, kind: 'discover', media, themeId: th.id, lead: true, qualifies: true, sizes: sortBy === 'popularity.desc', next: 1, total: 0, done: false,
            fetch: (page) => (media === 'movie' ? cs.discoverMovies({ genre: gid, sortBy, page }) : cs.discoverTv({ genre: gid, sortBy, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
          });
        }
      }
      if (ids.size) {
        const kw = [...ids].join('|');
        // what is popular now, and (for the one theme asked for) its best-known titles: Train to Busan and Frieren are not this week's
        // most popular zombie film or anime, but are what a person means by the word
        const sorts = themes.length === 1 ? (['popularity.desc', 'vote_count.desc'] as const) : (['popularity.desc'] as const);
        for (const sortBy of sorts) {
          for (const media of byTag) {
            const q: Record<string, string | number> = { keywords: kw, sortBy };
            const voted = sortBy === 'vote_count.desc';
            sources.push({
              key: voted ? `kw:${th.id}:${media}:votes` : `kw:${th.id}:${media}`, kind: 'discover', media, themeId: th.id, lead: true, qualifies: true, sizes: !voted, next: 1, total: 0, done: false,
              fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
            });
          }
        }
        // the theme's own name as a tag ("halloween"), apart from its broader ones (witch, ghost): Hocus Pocus is a Halloween film, The Vampire
        // Diaries only has a witch in it. Its best-known titles lead the theme's page.
        const core = [...new Set(names.map((n, i) => ((th.strong ?? []).includes(n) ? got[i] : null)).filter((x): x is number => !!x))];
        // a holiday: films ABOUT it carry TMDB's "holiday" tag beside the holiday's own (Home Alone, Elf, Klaus); a film that only passes
        // through it does not (Harry Potter's Christmas feast, Little Women): those lead the page and the Home row, by how widely seen
        // (live, 12 Dec: Harry Potter and the Philosopher's Stone was first in Home's Christmas row)
        if (themes.length === 1 && th.group === 'holidays' && th.id !== 'holiday' && core.length) {
          const hid = await withTimeout(this.keywords.resolve('holiday', (x) => this.lookupKeyword(x, s, shared), failed), lookupMs, null as number | null, failed);
          if (hid && !core.includes(hid)) {
            for (const media of ['movie', 'tv'] as const) {
              const q: Record<string, string | number> = { keywords: `${core[0]},${hid}`, sortBy: 'vote_count.desc' };
              sources.push({
                key: `kw:${th.id}:${media}:central`, kind: 'discover', media, themeId: th.id, lead: true, qualifies: true, central: true, perStep: 2, firstStep: 5, next: 1, total: 0, done: false,
                fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
              });
            }
          }
        }
        if (themes.length === 1 && core.length && core.length < ids.size) {
          for (const media of byTag) {
            const q: Record<string, string | number> = { keywords: core.join('|'), sortBy: 'vote_count.desc' };
            sources.push({
              key: `kw:${th.id}:${media}:core`, kind: 'discover', media, themeId: th.id, lead: true, qualifies: true, boost: true, perStep: 2, firstStep: 5, next: 1, total: 0, done: false,
              fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
            });
          }
        }
      }
    }
    // a language theme ("International"): the most popular titles in each of its original languages (one page per step: 16 lists)
    for (const th of themes) {
      for (const lang of th.languages ?? []) {
        for (const media of ['movie', 'tv'] as const) {
          const q: Record<string, string | number> = { language: lang, sortBy: 'popularity.desc' };
          sources.push({
            key: `lang:${th.id}:${lang}:${media}`, kind: 'discover', media, themeId: th.id, lead: true, qualifies: true, perStep: 1, next: 1, total: 0, done: false,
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
        withTimeout(span('up.keyword', () => cs.searchKeyword(rawQuery, s.seerrUserId)).catch(() => null), 2500, null),
        entity ? null : withTimeout(span('up.company', () => cs.searchCompany(rawQuery, s.seerrUserId)).catch(() => null), 2500, null),
      ]);
      const kwId = pickNamed(kw?.results, rawQuery);
      // a studio's catalogue only for its own name (exact, or the name with "Studio(s) / Pictures / Films / Entertainment" around it), never a
      // longer name that happens to contain the word
      const coId = pickNamed(co?.results?.filter((c) => isHouseName(c.name, rawQuery)), rawQuery, true);
      const studio = coId ? this.studioSource(rawQuery) : null;
      if (studio) sources.push(studio);
      if (kwId || coId) {
        // what is popular now AND the catalogue's best-known titles (most voted): Hereditary is A24 even in a month nobody streams it
        for (const sortBy of ['popularity.desc', 'vote_count.desc'] as const) {
          for (const media of ['movie', 'tv'] as const) {
            const q: Record<string, string | number> = { sortBy };
            if (kwId) q.keywords = kwId;
            if (coId) q[media === 'movie' ? 'studio' : 'network'] = coId;
            sources.push({
              key: `kw:${rawQuery}:${media}:${sortBy}`, kind: 'discover', media, lead: true, qualifies: true, sizes: sortBy === 'popularity.desc', ...(sortBy === 'vote_count.desc' ? { perStep: 2 } : {}), next: 1, total: 0, done: false,
              fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
            });
          }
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
          // popular now, and the service's best-known titles (The Sopranos is HBO even in a week nobody streams it)
          for (const sortBy of ['popularity.desc', 'vote_count.desc'] as const) {
            const q: Record<string, string | number> = { watchProviders: ids.join('|'), watchRegion: this.p.region, sortBy, [media === 'movie' ? 'primaryReleaseDateLte' : 'firstAirDateLte']: today };
            const voted = sortBy === 'vote_count.desc';
            sources.push({
              key: voted ? `svc:${svc.id}:${media}:votes` : `svc:${svc.id}:${media}`, kind: 'discover', media, lead: true, qualifies: true, sizes: !voted, next: 1, total: 0, done: false,
              fetch: (page) => (media === 'movie' ? cs.discoverMovies({ ...q, page }) : cs.discoverTv({ ...q, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
            });
          }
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
    return { sources, unresolved, ...(incomplete ? { incomplete: true } : {}) };
  }

  /**
   * Other ways TMDB can be asked for the same words, each read as typed (so TMDB's own top answers count as trusted):
   *  · films and series apart: TMDB's mixed list buries a series it finds by an alternative title ("Cobra Kai" for "karate kid");
   *  · an abbreviation spelt out ("dr strange" is Doctor Strange, "mr robot" Mister Robot's spelling stays too);
   *  · two or three letters as initials ("et" is E.T.);
   *  · the words in the language they are written in ("el padrino" is The Godfather's Spanish title), named in English.
   */
  private variantSources(raw: string): Source[] {
    const tm = this.p.tmdb?.() ?? null;
    const out: Source[] = [];
    const one = (key: string, query: string, fetch: (page: number) => Promise<SeerrPage<SeerrResult> | null>, media?: 'movie' | 'tv', perStep = 1): Source =>
      ({ key, kind: 'search', query, qualifies: false, typed: true, fetch, next: 1, total: 0, done: false, perStep, ...(media ? { media } : {}) });
    const q = raw.trim();
    if (tm) {
      for (const media of ['movie', 'tv'] as const) out.push({ ...one(`search-${media}:${q}`, q, (page) => Promise.resolve().then(() => tm.search(media, q, page)).catch(() => null), media), side: true });
    }
    const cs = this.p.cs();
    const ask = (x: string) => (page: number) => Promise.resolve().then(() => (tm ? tm.search('multi', x, page) : cs ? cs.search(x, undefined, page) : null)).catch(() => null);
    const spelt = expandAbbreviations(q);
    // numbers written as words ("thirteen going on thirty" is 13 Going on 30, "seven samurai" stays a title search of its own too)
    const digits = numberWordsToDigits(q);
    if (digits !== q) out.push(one(`search:${digits}`, digits, ask(digits)));
    if (spelt !== q) out.push(one(`search:${spelt}`, spelt, ask(spelt)));
    if (/^[a-z]{2,3}$/i.test(q) && !STOP_WORDS.has(q.toLowerCase())) {
      const dotted = `${q.split('').join('.')}.`;
      out.push(one(`search:${dotted}`, dotted, ask(dotted)));
    }
    // the film series of the widely seen films the words begin ("batman": Batman Begins -> The Dark Knight Collection), two at most
    if (tm && q.length >= 3) {
      out.push({
        key: `saga:${q}`, kind: 'discover', qualifies: true, saga: true, perStep: 1, next: 1, total: 0, done: false,
        fetch: (page) => (async () => {
          if (page > 1) return null;
          const r = await tm.search('movie', q, 1).catch(() => null);
          const k = titleKey(q);
          const films = (r?.results ?? []).filter((x): x is SeerrMovieResult => x.mediaType === 'movie' && (x.voteCount ?? 0) >= 5000 && titleKey(x.title).startsWith(k))
            .sort((a, b) => (b.voteCount ?? 0) - (a.voteCount ?? 0)).slice(0, 3);
          if (!films.length) return { page: 1, totalPages: 1, totalResults: 0, results: [] };
          const ids = [...new Set((await Promise.all(films.map((f) => withTimeout(tm.collectionOf(f.id).catch(() => null), 2500, null)))).filter((x): x is number => !!x))].slice(0, 2);
          const parts = await Promise.all(ids.map((id) => withTimeout(tm.collection(id).catch(() => null), 2500, null)));
          const results = parts.flatMap((p) => p?.results ?? []);
          return { page: 1, totalPages: 1, totalResults: results.length, results };
        })().catch(() => null),
      });
    }
    const lang = queryLanguage(q);
    if (lang && tm) {
      // a translated title: TMDB's best answers in that language, read again in English (only well-known ones: a few lookups at most)
      out.push(one(`search-${lang}:${q}`, q, async (page) => {
        if (page > 1) return null;
        const r = await tm.search('multi', q, 1, lang).catch(() => null);
        if (!r) return null;
        const top = r.results.filter((x): x is SeerrMovieResult | SeerrTvResult => (x.mediaType === 'movie' || x.mediaType === 'tv') && (x.popularity ?? 0) >= 5).slice(0, 3);
        const en = await Promise.all(top.map((x) => withTimeout(tm.title(x.mediaType, x.id).catch(() => null), 2500, null)));
        return { page: 1, totalPages: 1, totalResults: en.filter(Boolean).length, results: en.filter((x): x is SeerrResult => !!x) };
      }));
    }
    return out;
  }

  /**
   * A studio's titles as Wikidata knows them: what it made AND what it released (TMDB lists A24's productions only, not Hereditary or
   * Midsommar, which it distributed), best known first, named through TMDB in English. Twenty a page; null without both services.
   */
  private studioSource(name: string): Source | null {
    const wd = this.p.wikidata?.() ?? null;
    const tm = this.p.tmdb?.() ?? null;
    if (!wd || !tm) return null;
    return {
      key: `wd:${fold(name)}`, kind: 'discover', lead: true, extra: true, qualifies: true, perStep: 2, next: 1, total: 0, done: false,
      fetch: async (page) => {
        // Wikidata slow to answer (its list is still on the way and cached when it lands): asked again, never read as an empty studio
        const all = await withTimeout(wd.studioTitles(name), 4500, null);
        void span(`wd.${all ? all.length : 'slow'}`, async () => undefined);
        if (!all) return SLOW;
        const ids = all.slice((page - 1) * 20, page * 20);
        const got = await Promise.all(ids.map((x) => withTimeout(tm.title(x.media, x.tmdbId).catch(() => null), 3000, null)));
        return { page, totalPages: Math.ceil(all.length / 20), totalResults: all.length, results: got.filter((x): x is SeerrResult => !!x) };
      },
    };
  }

  /**
   * How many pages each source reads in one step so the pool reaches `need` titles in one round: the titles a page has added so far
   * (a fuzzy search drops stubs, lists overlap: about 14 of 20 before any read), shared across the sources still reading. Never fewer than
   * the usual step, never more than MAX_STEP_PAGES.
   */
  private stepPages(pool: Pool, need: number): number {
    const live = pool.sources.filter((x) => !x.done).length || 1;
    const missing = Math.max(0, need - pool.titles.size);
    const perPage = pool.pagesRead ? Math.max(5, pool.titles.size / pool.pagesRead) : 14;
    return Math.max(this.pagesPerStep, Math.min(MAX_STEP_PAGES, Math.ceil(missing / perPage / live)));
  }

  /**
   * The credits of a person the typed words' first page names (TMDB's first answer, or someone called exactly that), started now: the
   * answer asks for them only if that person leads (searchOnceNow decides, with the same rules as before), and then takes this read.
   */
  private personEarly(pool: Pool, query: string, results: SeerrResult[]): void {
    const pt = this.p.personTitles;
    const s = pool.s;
    if (!pt || !s || !query.trim()) return;
    const q = fold(query);
    for (const r of results.slice(0, 3)) {
      if (r.mediaType !== 'person') continue;
      const pop = (r as { popularity?: number }).popularity ?? 0;
      const near = r.id === pool.firstPerson && pop >= 2 && namesPerson(query, r.name);
      if (!near && fold(r.name) !== q) continue;
      pool.people0 ??= new Map();
      if (pool.people0.has(r.id)) continue;
      const titles = pt(s, r.id);
      titles.catch(() => undefined);
      pool.people0.set(r.id, { user: s.userId, titles });
    }
  }

  /** reads the next `n` upstream pages of every source that has more; true when anything was added */
  private async readPages(pool: Pool, n: number, only?: Set<Source>): Promise<boolean> {
    let added = false;
    const jobs: Promise<void>[] = [];
    for (const src of pool.sources) {
      if (src.done || (only && !only.has(src))) continue;
      jobs.push(
        (async () => {
          const want = src.next === 1 && src.firstStep ? src.firstStep : Math.min(n, src.perStep ?? n);
          // more pages than a usual step from a list of unknown length whose first page is already on its way (a text search, read beside
          // the lookups): that page tells how many there are, so a short list is never asked for pages past its end
          if (want > this.pagesPerStep && !src.total && src.next === 1 && src.early?.has(1)) {
            const first = await warmPage(src, 1);
            if (first?.totalPages) src.total = first.totalPages;
          }
          const cap = src.sizes ? 500 : this.maxRemotePages;
          const pages: number[] = [];
          for (let i = 0; i < want && !src.done; i++) {
            const pg = src.next + i;
            if ((src.total && pg > src.total) || pg > cap) break;
            pages.push(pg);
          }
          const read = await Promise.all(pages.map((pg) => takePage(src, pg)));
          const miss = read.indexOf(SLOW);
          const got = miss < 0 ? read : read.slice(0, miss);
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
            let j = 0;
            for (const t of await span('map', () => this.p.mapSeerr(fixed))) {
              addTitle(pool, t, src, ((g.page ?? 1) - 1) * 20 + j++);
              // a data-backed list (keyword / studio / theme) teaches the speller real titles; a fuzzy text search would teach it typos
              if (src.qualifies) this.p.spelling?.learn(t.title, t.popularity);
            }
            if (src.kind === 'search' && g.page === 1) {
              // the person TMDB answers the words with: its first answer, or (a surname of four letters or more: "scorsese" lists a series called
              // Mr. Scorsese first) one of its first three
              const fp = g.results[0]?.mediaType === 'person' ? g.results[0] : (src.query ?? '').trim().length >= 4 ? g.results.slice(0, 3).find((r) => r.mediaType === 'person') : undefined;
              if (src.typed && src.key === `search:${src.query}` && fp) pool.firstPerson ??= fp.id;
              if (src.typed && src.key === `search:${src.query}`) this.personEarly(pool, src.query ?? '', g.results);
              for (const r of g.results) {
                if (r.mediaType !== 'person') continue;
                if (pool.people.some((x) => x.tmdbId === r.id)) continue;
                const pop = (r as { popularity?: number }).popularity;
                const dept = (r as { knownForDepartment?: string }).knownForDepartment;
                pool.people.push({
                  id: tmdbPersonId(r.id), tmdbId: r.id, name: r.name, knownFor: dept || 'Acting', bio: '', photo: tmdbImg('w185', r.profilePath) ?? { kind: 'proc', seed: String(r.id), label: r.name, variant: 'person' },
                  credits: [], ...(typeof pop === 'number' ? { popularity: pop } : {}),
                });
              }
            }
            added = true;
          }
          // a page that timed out is asked again by the next step, never skipped: one slow answer must not lose a list's
          // first page for the pool's ten minutes (a cold moment after a deploy lost Netflix's series list, and Stranger Things with it)
          src.next += got.length;
          src.fails = miss < 0 ? 0 : (src.fails ?? 0) + 1;
          if ((!ok && miss !== 0) || (src.fails ?? 0) >= 3 || empty || (src.total && src.next > src.total)) src.done = true;
          if (src.next > (src.sizes ? 500 : this.maxRemotePages)) src.done = true;
        })(),
      );
    }
    await Promise.all(jobs);
    return added;
  }

  private async pool(s: SearchSession, key: string, make: () => Promise<{ sources: Source[]; unresolved: string[]; incomplete?: boolean }>, need: number, after?: (p: Pool) => Promise<void>): Promise<Pool> {
    const ck = `${s.profile.isKids ? `kids:${s.profile.maxCert ?? ''}` : 'all'}|${key}`;
    // a shared row's pool (key "shared:…") lives in clock-aligned hours: every install reads the theme's lists in the same window
    const shared = key.startsWith('shared:');
    let pool = this.pools.get(ck);
    if (pool && this.now() - pool.at > 10 * 60_000) pool = undefined;
    if (pool && shared && Math.floor(pool.at / 3600_000) !== Math.floor(this.now() / 3600_000)) pool = undefined;
    if (!pool) {
      const inflight = this.inflight.get(ck);
      if (inflight) return (await inflight) as Pool;
      const mk = (async () => {
        const started = this.now();
        const { sources, unresolved, incomplete } = await span('pool.sources', make);
        const p: Pool = { at: shared ? started : this.now(), sources, titles: new Map(), people: [], pagesRead: 0, unresolved, ...(incomplete ? { incomplete } : {}), ...(shared ? {} : { s }) };
        await Promise.all([span('pool.read', () => this.readPages(p, this.stepPages(p, need))), after ? span('pool.after', () => after(p)).catch(() => undefined) : undefined]);
        // a list whose first page failed is asked once more now: its best titles lead, so the page must not be built without them
        const lost = () => p.sources.filter((x) => !x.done && x.next === 1 && x.fails);
        if (lost().length) await span('pool.retry', () => this.readPages(p, 1, new Set(lost())));
        if (lost().length) p.incomplete = true;
        // still missing (a list, a tag or a shelf): answer with what there is, kept one minute only (the next ask reads it again)
        if (p.incomplete) p.at = this.now() - 9 * 60_000;
        // a shared pool that is not whole is answered (marked incomplete) but never kept
        if (shared && p.incomplete) return p;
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
      if (!(await span('pool.more', () => this.readPages(pool, this.stepPages(pool, need))))) break;
    }
    return pool;
  }

  private peekPool(s: SearchSession, key: string): Pool | null {
    const p = this.pools.get(`${s.profile.isKids ? `kids:${s.profile.maxCert ?? ''}` : 'all'}|${key}`);
    return p && this.now() - p.at <= 10 * 60_000 ? p : null;
  }

  /** titles that belong to the query by data (an entity's collections, a person's credits) go to the front of the pool, in their own order */
  private static lead(pool: Pool, ts: TitleSummary[], boost = false): void {
    const rest = [...pool.titles.values()];
    pool.titles = new Map();
    for (const t of ts) addTitle(pool, t, { lead: true, qualifies: true, boost });
    for (const e of rest) {
      const cur = pool.titles.get(e.t.id);
      if (cur) {
        for (const th of e.themes) cur.themes.add(th);
        if (e.b) cur.b = true;
        if (e.c) cur.c = true;
      } else pool.titles.set(e.t.id, { ...e, order: pool.titles.size });
    }
  }

  // ---------- facet searches ("kdrama", "korean thrillers", "90s action", "a24 horror", "tom hanks comedies") ----------
  /**
   * What the query means when it is more than a title: its facets (origin, genres, moods, years, kind, sort) and the residual words resolved
   * against TMDB's own data (a franchise / service we know, a person, a studio, a TMDB keyword, a theme). null: search titles as before.
   */
  async facetSpec(s: SearchSession, text: string): Promise<FacetSpec | null> {
    if (namesEntity(text)) return null;
    const intent = parseIntent(text);
    if (!intent.strong && !intent.weak) return null;
    const words = fold(text).split(' ').filter(Boolean);
    const key = `${s.profile.isKids ? 'k' : 'a'}|${fold(text)}`;
    const memo = this.specs.get(key);
    if (memo && this.now() - memo.at < 10 * 60_000) return memo.spec;
    const run = this.specRuns.get(key);
    if (run) return run;
    const p = this.facetSpecNow(s, text, intent, words, key).finally(() => this.specRuns.delete(key));
    this.specRuns.set(key, p);
    return p;
  }

  private async facetSpecNow(s: SearchSession, text: string, intent: Intent, words: string[], key: string): Promise<FacetSpec | null> {
    const cs = this.p.cs();
    const tm = this.p.tmdb?.() ?? null;
    // a title named exactly what was typed and widely watched ("The French Connection", "American Pie", "War Dogs", and one word too: "Dark",
    // the series, is not the dark mood) is a title search: that title first, then what else the words find (the mood's list among them)
    const titleGuard = (words.length >= 2 || !intent.strong) && cs
      ? withTimeout(cs.search(text, s.seerrUserId).then((r) => r.results.some((x) => {
          if (x.mediaType !== 'movie' && x.mediaType !== 'tv') return false;
          const name = fold(('title' in x && x.title) || ('name' in x && x.name) || '').replace(/^the /, '');
          return name === fold(text).replace(/^the /, '') && (((x as { voteCount?: number }).voteCount ?? 0) >= 150 || (x.popularity ?? 0) >= 15);
        }), () => false), 2500, false)
      : Promise.resolve(false);
    const res = intent.residual;
    const resolveResidual = async (): Promise<FacetSpec['by'] | null | undefined> => {
      if (intent.person && !res) return (await this.resolvePerson(s, intent.person, true, tm))?.by ?? null;
      if (!res) return undefined; // nothing to resolve
      const ent = matchEntity(res);
      if (ent) return { type: 'entity', entity: ent, label: ent.label };
      // a theme we know ("christmas", "zombie", "time travel", "anime"): its TMDB keywords, never a person who happens to share the word
      const th = matchThemes(res).find((h) => h.score >= 0.9 && (h.theme.keywords?.length || h.theme.keywordIds?.length));
      if (th) {
        const ids = new Set<number>(th.theme.keywordIds ?? []);
        const got = await Promise.all((th.theme.keywords ?? []).map((n) => withTimeout(this.keywords.resolve(n, (x) => this.lookupKeyword(x, s)), 2500, null as number | null)));
        for (const id of got) if (id) ids.add(id);
        if (th.theme.group === 'holidays') {
          const more = await Promise.all((th.theme.keywords ?? []).map((n) => withTimeout(this.keywords.occasions(n, (x) => this.lookupKeyword(x, s)), 2500, [] as number[])));
          for (const m of more) for (const id of m) ids.add(id);
        }
        if (ids.size) return { type: 'keyword', ids: [...ids], label: th.theme.label };
      }
      const one = !res.includes(' ');
      const [person, company, keyword] = await Promise.all([
        this.resolvePerson(s, res, intent.strong || intent.weak, tm),
        cs ? withTimeout(this.upstream()!.searchCompany(res, s.seerrUserId).then((r) => pickNamed(r.results?.filter((c) => isHouseName(c.name, res)), res, true) ?? null, () => null), 2500, null) : null,
        cs ? withTimeout(this.keywords.resolve(res, (x) => this.lookupKeyword(x, s)), 2500, null as number | null) : null,
      ]);
      // "tom hanks" is a person first; one word ("zombie", "nolan", "blumhouse") is a studio or a TMDB keyword before it is a person,
      // unless it is a well-known person's surname ("nolan" → Christopher Nolan)
      if (person && (!one || person.famous)) return person.by;
      if (company) return { type: 'company', id: company, label: res.replace(/\b\w/g, (c) => c.toUpperCase()) };
      if (keyword) return { type: 'keyword', ids: [keyword], label: res };
      // one word that is only an obscure person's name ("casablanca"): a title search, never that stranger's credits
      return one ? null : person?.by ?? null;
    };
    const [isTitle, by] = await Promise.all([span('facet.title', () => titleGuard), span('facet.words', resolveResidual)]);
    let spec: FacetSpec | null = null;
    // a title and one year ("casablanca 1942", "heat 1995"): the title's own search (catalog.ts titleYear), unless the words name a person or a franchise
    const titleAndYear = !!res && intent.yearFrom !== undefined && intent.yearFrom === intent.yearTo && !intent.strong && by?.type !== 'person' && by?.type !== 'entity';
    if (!isTitle && !titleAndYear) {
      // a weak facet ("movies", "best", "war") turns a search into a facet search only beside a person / studio / franchise / keyword
      if (by === undefined) spec = intent.strong ? { intent } : null;
      // (a kind is one: "anime movies", "time travel movies" are that keyword's films, never its series)
      // (but a holiday stays its whole catalogue: "christmas movies" is every Christmas film, not only those with 40 votes)
      else if (by) {
        const holiday = by.type === 'keyword' && THEMES.some((t) => t.group === 'holidays' && t.label === by.label);
        spec = intent.strong || by.type !== 'keyword' || !!intent.sort || (!!intent.kind && !holiday) ? { intent, by } : null;
      }
    }
    this.specs.set(key, { at: this.now(), spec });
    if (this.specs.size > 300) this.specs.delete(this.specs.keys().next().value as string);
    return spec;
  }

  /** a person named in the query: their exact name, or (beside a facet: "nolan movies") a well-known person's surname */
  private async resolvePerson(s: SearchSession, name: string, allowSurname: boolean, tm: TmdbClient | null): Promise<{ by: NonNullable<FacetSpec['by']>; famous: boolean } | null> {
    const cs = this.p.cs();
    const list = tm
      ? await withTimeout(tm.searchPerson(name).catch(() => []), 2500, [])
      : cs ? await withTimeout(cs.search(name, s.seerrUserId).then((r) => r.results.filter((x) => x.mediaType === 'person').map((x) => ({ id: x.id, name: (x as { name: string }).name, popularity: (x as { popularity?: number }).popularity ?? 0, knownFor: (x as { knownForDepartment?: string }).knownForDepartment ?? '', profilePath: (x as { profilePath?: string | null }).profilePath ?? null })), () => []), 2500, []) : [];
    const want = fold(name);
    const exact = list.filter((p) => fold(p.name) === want).sort((a, b) => b.popularity - a.popularity)[0];
    const sur = allowSurname && !want.includes(' ') ? list.filter((p) => fold(p.name).split(' ').length > 1 && fold(p.name).split(' ').pop() === want && p.popularity >= 3).sort((a, b) => b.popularity - a.popularity)[0] : undefined;
    // one word: the best-known of "someone called exactly that" and "someone with that surname" ("nolan" is Christopher Nolan, not a "Nolan")
    const who = exact && sur ? (sur.popularity > exact.popularity * 2 ? sur : exact) : exact ?? sur;
    if (!who) return null;
    const famous = who.popularity >= 5 && /acting|directing|writing|creator/i.test(who.knownFor || 'acting');
    const person: Person = {
      id: tmdbPersonId(who.id), tmdbId: who.id, name: who.name, knownFor: who.knownFor || 'Acting', bio: '', credits: [],
      photo: tmdbImg('w185', (who as { profilePath?: string | null }).profilePath ?? null) ?? { kind: 'proc', seed: String(who.id), label: who.name, variant: 'person' },
    };
    return { by: { type: 'person', id: who.id, label: who.name, person }, famous };
  }

  /** the TMDB discover lists for a facet search: one per media type (one per origin language without a TMDB token) */
  private async facetSources(s: SearchSession, f: FacetSpec): Promise<{ sources: Source[]; unresolved: string[] }> {
    const cs = this.p.cs();
    const tm = this.p.tmdb?.() ?? null;
    const i = f.intent;
    const sources: Source[] = [];
    if (!cs && !tm) return { sources, unresolved: [] };
    if (f.by?.type === 'person' || (f.by?.type === 'entity' && !f.by.entity.service)) {
      // their own titles (after()), and a studio brand's released films too: its brand page lists what it made, not what it put out
      // ("a24 horror": Hereditary and Midsommar were released by A24 and made by others)
      const st = f.by.type === 'entity' && f.by.entity.studio ? this.studioSource(f.by.entity.label) : null;
      return { sources: st ? [st] : [], unresolved: [] };
    }
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const medias: ('movie' | 'tv')[] = i.kind === 'movie' ? ['movie'] : i.kind === 'show' || i.tvGenres.length ? ['tv'] : ['movie', 'tv'];
    let providers: number[] | undefined;
    if (f.by?.type === 'entity' && f.by.entity.service && this.p.providers) providers = ((await this.p.providers().catch(() => ({}))) as Record<string, number[]>)[f.by.entity.service];
    for (const media of medias) {
      const and: number[] = [];
      const kw: number[] = f.by?.type === 'keyword' ? [...f.by.ids] : [];
      let ok = true;
      for (const g of i.genres) {
        const def = genreById(g);
        const id = media === 'movie' ? def?.tmdbMovieId : def?.tmdbTvId;
        if (id) {
          if (!and.includes(id)) and.push(id);
          continue;
        }
        // TMDB files horror / romance / thriller series (and noir, sports films) under a keyword of that name, not a genre
        const kid = cs ? await withTimeout(this.keywords.resolve(def?.id === 'noir' ? 'film noir' : def?.name ?? g, (x) => this.lookupKeyword(x, s)), 2500, null as number | null) : null;
        if (!kid) {
          ok = false;
          break;
        }
        if (kw.length && f.by?.type === 'keyword') {
          ok = false; // keyword AND keyword would need TMDB's ',' on with_keywords mixed with an OR list: not asked, the series side is left out
          break;
        }
        kw.push(kid);
      }
      if (!ok) continue;
      const any = [...new Set(i.anyGenres.map((g) => (media === 'movie' ? genreById(g)?.tmdbMovieId : genreById(g)?.tmdbTvId)).filter((x): x is number => !!x).concat(media === 'tv' ? i.tvGenres : []))];
      if (!and.length && !any.length && i.tvGenres.length && media !== 'tv') continue;
      const withGenres = and.length ? and.join(',') : any.join('|');
      // never these (a K-drama is no variety show, nor a cartoon)
      const notIds = [...new Set((i.notGenres ?? []).map((g) => (media === 'movie' ? genreById(g)?.tmdbMovieId : genreById(g)?.tmdbTvId)).filter((x): x is number => !!x).concat(media === 'tv' ? i.notTvGenres ?? [] : []))];
      const dateKey = media === 'movie' ? 'primary_release_date' : 'first_air_date';
      const from = i.yearFrom ? `${i.yearFrom}-01-01` : undefined;
      const to = i.yearTo !== undefined ? `${i.yearTo}-12-31` : undefined;
      const upper = to && to < today ? to : today;
      // titles enough people have seen to rate: the catalogue of a facet, not every upload TMDB lists under it
      const floor = i.sort === 'score' ? (media === 'movie' ? 200 : 80) : i.sort === 'newest' ? 5 : media === 'movie' ? 40 : 15;
      const sortBy = i.sort === 'score' ? 'vote_average.desc' : i.sort === 'newest' ? `${dateKey}.desc` : 'popularity.desc';
      // the default order reads two lists side by side: popular now, and best known (most voted): "90s action" is Terminator 2 and Speed too
      const sorts = i.sort ? [sortBy] : [sortBy, 'vote_count.desc'];
      const company = f.by?.type === 'company' ? f.by.id : undefined;
      if (tm) {
        const origins = i.origins;
        const countries = [...new Set(origins.flatMap((o) => o.countries))];
        const langs = origins.length && (origins.every((o) => o.strictLang) || !countries.length) ? [...new Set(origins.flatMap((o) => o.langs))] : [];
        const q: Record<string, string | number | undefined> = {
          with_genres: withGenres || undefined, with_keywords: kw.length ? kw.join('|') : undefined, with_companies: company,
          without_genres: notIds.length ? notIds.join(',') : undefined,
          with_origin_country: countries.length ? countries.join('|') : undefined, with_original_language: langs.length ? langs.join('|') : undefined,
          [`${dateKey}.gte`]: from, [`${dateKey}.lte`]: upper, 'with_runtime.gte': i.minRuntime, 'with_runtime.lte': i.maxRuntime,
          'vote_count.gte': floor, sort_by: sortBy,
          ...(providers?.length && this.p.region ? { with_watch_providers: providers.join('|'), watch_region: this.p.region } : {}),
        };
        for (const sb of sorts) {
          sources.push({
            // the best-known list four pages deep: a category's classics reach past its first forty ("romcom": Crazy Rich Asians is 77th)
            key: `facet:${media}:${sb}`, kind: 'discover', media, lead: true, qualifies: true, sizes: sb === sortBy, ...(sb !== sortBy ? { perStep: 4 } : {}), next: 1, total: 0, done: false,
            fetch: (page) => tm.discover(media, { ...q, sort_by: sb }, page).catch(() => null),
          });
        }
        continue;
      }
      // Seerr's discover: original language only (one list per language), companies on films only
      if (company && media === 'tv') continue;
      const langs = [...new Set(i.origins.flatMap((o) => o.langs))];
      for (const lang of langs.length ? langs : [undefined]) {
        const q: Record<string, string | number> = { sortBy, voteCountGte: floor };
        if (withGenres) q.genre = withGenres;
        if (kw.length) q.keywords = kw.join('|');
        if (company) q.studio = company;
        if (lang) q.language = lang;
        if (from) q[media === 'movie' ? 'primaryReleaseDateGte' : 'firstAirDateGte'] = from;
        q[media === 'movie' ? 'primaryReleaseDateLte' : 'firstAirDateLte'] = upper;
        if (i.minRuntime) q.withRuntimeGte = i.minRuntime;
        if (i.maxRuntime) q.withRuntimeLte = i.maxRuntime;
        if (providers?.length && this.p.region) (q.watchProviders = providers.join('|'), q.watchRegion = this.p.region);
        for (const sb of sorts) {
          sources.push({
            key: `facet:${media}:${lang ?? ''}:${sb}`, kind: 'discover', media, lead: true, qualifies: true, sizes: sb === sortBy, perStep: langs.length > 2 || sb !== sortBy ? 1 : undefined, next: 1, total: 0, done: false,
            fetch: (page) => (media === 'movie' ? cs!.discoverMovies({ ...q, sortBy: sb, page }) : cs!.discoverTv({ ...q, sortBy: sb, page })).catch(() => null) as Promise<SeerrPage<SeerrResult> | null>,
          });
        }
      }
    }
    // the facet's own TMDB tag ("romantic comedy" inside Romance + Comedy): its best-known titles, ranked first
    if (i.leadKeyword && tm && !i.sort) {
      const kid = await withTimeout(this.keywords.resolve(i.leadKeyword, (x) => this.lookupKeyword(x, s)), 2500, null as number | null);
      if (kid) {
        for (const media of medias) {
          sources.push({
            key: `facet-lead:${media}`, kind: 'discover', media, lead: true, qualifies: true, boost: true, perStep: 2, next: 1, total: 0, done: false,
            fetch: (page) => tm.discover(media, { with_keywords: kid, sort_by: 'vote_count.desc', 'vote_count.gte': media === 'movie' ? 40 : 15 }, page).catch(() => null),
          });
        }
      }
    }
    // a studio's released films too ("a24 horror": Hereditary), each checked against the facets like every other title
    if (f.by?.type === 'company' || (f.by?.type === 'entity' && f.by.entity.studio)) {
      const st = this.studioSource(f.by.type === 'entity' ? f.by.entity.label : f.by.label);
      if (st) sources.push(st);
    }
    return { sources, unresolved: [] };
  }

  /** a facet search, a page at a time: every title TMDB lists under all the facets, the library's own matches first, each one checked */
  async facetSearch(s: SearchSession, q: SearchQuery, f: FacetSpec): Promise<SearchPage> {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const pageSize = Math.max(10, Math.min(120, Math.floor(q.pageSize ?? 60)));
    const text = (q.q ?? '').trim().slice(0, 200);
    const i = f.intent;
    const lib = await span('library', () => this.library(s));
    const by = f.by;
    const key = `facet:${JSON.stringify({ g: i.genres, a: i.anyGenres, t: i.tvGenres, n: [i.notGenres, i.notTvGenres], lk: i.leadKeyword, o: i.origins.map((o) => o.id), k: i.kind, y: [i.yearFrom, i.yearTo], r: [i.minRuntime, i.maxRuntime], s: i.sort, by: by && { t: by.type, id: by.type === 'entity' ? by.entity.id : by.type === 'keyword' ? by.ids : by.id } })}`;
    const after = async (p: Pool): Promise<void> => {
      if (by?.type === 'person' && this.p.personTitles) SearchService.lead(p, await withTimeout(this.p.personTitles(s, by.id), 6000, [] as TitleSummary[]));
      if (by?.type === 'entity' && by.entity.collections.length && this.p.collectionTitles) SearchService.lead(p, await withTimeout(this.p.collectionTitles(s, by.entity.collections, by.entity.ordered ? 100 : 400), 8000, [] as TitleSummary[]));
    };
    const pool = q.where === 'nas' ? this.peekPool(s, key) : await this.pool(s, key, () => this.facetSources(s, f), Math.max(0, page * pageSize) + pageSize, after);
    void span(`facet.pool${pool?.titles.size ?? 0}.x${[...(pool?.titles.values() ?? [])].filter((e) => e.x).length}.src${pool?.sources.map((x) => x.key.split(':')[0]).join('-') ?? ''}`, async () => undefined);
    const check = (c: Checkable): boolean | 'unknown' => satisfies(c, i);
    const fromDiscover = !!pool?.sources.length;
    // library: every library title that satisfies the facets by its own data, plus those a TMDB list vouched for
    const libHits: Hit[] = [];
    const seen = new Set<string>();
    const personName = by?.type === 'person' ? fold(by.label) : '';
    const svc = by?.type === 'entity' && !!by.entity.service && !i.sort;
    for (const d of lib.index.docs) {
      const inPool = pool?.titles.get(d.id);
      let ok: boolean | 'unknown' = check({ kind: d.kind, year: d.year, genres: d.genres, language: d.ref.language, countries: d.countries, runtimeMin: d.ref.runtimeMin });
      if (ok === false) continue;
      if (by) {
        // the residual named someone / something: the library title must carry it (credits, studio) or be on its TMDB list
        const named = by.type === 'person' ? (d.people ?? []).some((p) => fold(p) === personName)
          : by.type === 'company' ? (d.studios ?? []).some((x) => isHouseName(x, by.label)) : false;
        if (!inPool && !named) continue;
        if (ok === 'unknown' && !inPool) continue;
      } else if (ok === 'unknown' && !inPool) continue;
      // a facet whose own TMDB tag decides it ("musicals": a story told in song, its genres are only Comedy / Drama / Family ...): a library
      // title needs that tag (its own tags, or TMDB's tag list holding it), not merely one of the genres (it listed Casablanca and The Simpsons)
      if (i.leadKeyword && !inPool?.b && !hasTag(d, i.leadKeyword)) continue;
      // a country facet ("korean movies", "australian movies"): Jellyfin knows where a title was made, not where it is from; with several
      // production countries (Avatar Aang: an American film animated in Korea) only TMDB's origin-country list decides
      if (i.origins.length && (d.countries?.length ?? 0) > 1 && !inPool) continue;
      seen.add(d.id);
      // a streaming service ("netflix"): its list's own order, the library's copies in their place (not ahead of Stranger Things)
      const svcRank = svc && inPool ? 110 - (inPool.rank ?? inPool.order) / 1000 + 0.0001 : undefined;
      libHits.push({ doc: d, score: svcRank ?? 200 + Math.min(0.99, Math.log10(1 + (d.popularity ?? 0)) / 4) + (i.preferKind === d.kind ? 10 : 0), fields: ['genres'], themes: [] });
    }
    // obtainable: the TMDB lists' titles, each checked against the facets by its own data (a person's or franchise's titles too)
    let remote: Hit[] = [];
    if (pool) {
      let n = 0;
      for (const [id, e] of pool.titles) {
        n++;
        if (seen.has(id) || lib.index.get(id)) continue;
        const t = e.t;
        const ok = check({ kind: t.kind, year: t.year, genres: t.genres, language: t.language, runtimeMin: t.runtimeMin });
        if (ok === false) continue;
        if (ok === 'unknown' && !fromDiscover && i.origins.length) continue;
        const pop = t.popularity ?? 0;
        // a person's / franchise's own list leads in its order; TMDB lists interleave by position (films and series, popular and best known side by side)
        const pos = e.rank ?? n;
        // the default order: how widely seen (votes) with what is popular now mixed in, read as values, not list positions: "romcom" lists
        // When Harry Met Sally and Crazy Rich Asians among the first, not after every list's twentieth title
        // and how well liked, once enough people rated it (Reply 1988 is a K-drama classic at 8.9 with fewer votes than this year's hits);
        // only for a country's titles: across all of TMDB it lifted every high-rated series over the films ("action comedy": Rick and Morty over Rush Hour)
        const liked = i.origins.length && t.votes !== undefined && t.votes >= 50 && t.score ? 0.7 * Math.max(-1.5, Math.min(1.5, t.score - 7)) : 0;
        const known = t.votes !== undefined ? 3 + Math.log10(1 + t.votes) + 0.6 * Math.log10(1 + pop) + liked : 10 - pos / 50;
        const sc = i.sort === 'score' ? (t.score ?? 0) : i.sort === 'newest' ? t.year + Math.min(0.9, pop / 1000) : svc ? 10 - (e.rank ?? e.order) / 1000 : by?.type === 'person' || (by?.type === 'entity' && by.entity.ordered) ? 10 - e.order / 1000 : known;
        remote.push({ doc: docFromSummary(t), score: 100 + sc + (i.preferKind === t.kind ? 50 : 0) + (e.b && !i.sort ? 20 : 0) - n * 1e-6, fields: ['genres'], themes: [] });
      }
      remote.sort((a, b) => b.score - a.score);
    }
    if (s.profile.isKids && remote.length) {
      const ok = new Set((await this.p.kidsSafe(s, remote.map((h) => h.doc.ref))).map((t) => t.id));
      remote = remote.filter((h) => ok.has(h.doc.id));
    }
    if (this.p.notAvailable && remote.length) {
      const missing = this.p.notAvailable(remote.map((h) => h.doc.ref));
      if (missing.size) remote = remote.filter((h) => !missing.has(h.doc.id));
      this.p.warm?.(remote.slice(0, 12).map((h) => h.doc.ref));
    }
    libHits.sort((a, b) => b.score - a.score);
    let libOrdered = libHits;
    if (pool) {
      // page 1 is a fresh look (what later reads added may lead now); later pages keep what it showed
      if (page === 1) pool.shown = undefined;
      const shown = (pool.shown ??= { lib: new Map(), remote: new Map() });
      libOrdered = keepOrder(libHits, shown.lib);
      remote = keepOrder(remote, shown.remote);
    }
    const c = catalogueSize(pool);
    const pg = buildSearchPage({
      query: { ...q, page, pageSize }, text, themes: [], libHits: libOrdered, remoteHits: remote, people: [], upstreamMore: !!pool?.sources.some((x) => !x.done), ...(pool ? { shown: pagesShown(pool, { ...q, page, pageSize }) } : {}),
      ...(c ? { upstreamTotal: c.total, upstreamMovies: c.movies, upstreamShows: c.shows, upstreamCapped: c.capped, confirmed: this.p.confirmed?.(remote.map((h) => h.doc.ref)) } : {}),
      kids: s.profile.isKids, isNatural: true, mixed: svc,
      // a word that names series ("kdrama", "dizi"): every series first, the library's ones leading, films after them
      // ("kdrama": the dramas among them first, then its comedies like Reply 1988)
      ...(i.preferKind ? (() => {
        const kindIds = [...libOrdered, ...remote].filter((h) => h.doc.kind === i.preferKind);
        const lead = i.leadGenre ? (genreById(i.leadGenre)?.name ?? i.leadGenre).toLowerCase() : '';
        // (a widely rated classic of another scripted genre leads too: Reply 1988 is a comedy at 8.7 from 239 votes; Sweet Home at 8.2 is not)
        const classic = (h: Hit) => (h.doc.ref.score ?? 0) >= 8.5 && (h.doc.ref.votes ?? 0) >= 100;
        const leads = lead ? kindIds.filter((h) => (h.doc.genres ?? []).some((g) => g.toLowerCase() === lead) || classic(h)) : [];
        return { frontByScore: true, ...(leads.length ? { frontIds: new Set(leads.map((h) => h.doc.id)), front2: new Set(kindIds.map((h) => h.doc.id)) } : { frontIds: new Set(kindIds.map((h) => h.doc.id)) }) };
      })() : {}),
    });
    if (pg.page === 1) {
      pg.interpretation = describeIntent(i, by?.type === 'person' ? `${i.personRole === 'director' ? 'Directed by' : 'With'} ${by.label}` : by?.label);
      pg.genres = [];
      pg.related = [];
      pg.top = by?.type === 'person' ? { type: 'person', person: by.person } : undefined;
      pg.people = by?.type === 'person' ? [by.person] : [];
    }
    return pg;
  }

  // ---------- the query ----------
  /**
   * A search, spelling included: a word no popular title carries ("fronzen", "stranger thigns"), or one only junk titles carry while a
   * near twin names popular ones ("interstelar", "spiderman"), is corrected, and both spellings are searched at once. The correction's
   * results are shown ("Showing results for ...") only when they are clearly better title matches than the typed words found; otherwise
   * the typed words' results stay and the correction is offered as "Did you mean". `exact` searches the words as typed.
   */
  async search(s: SearchSession, q: SearchQuery, opts: { facets?: boolean } = {}): Promise<SearchPage> {
    const pg = await this.searchSpelled(s, q, opts);
    if (q.exact || q.theme || (q.page ?? 1) > 1) return pg;
    // nothing, or nothing that reads like the words ("bajo la misma luna" found only Coco): a shorter phrase may be the title
    if (pg.total && SearchService.strength(pg, pg.corrected ?? (q.q ?? '').trim()) > 0) return pg;
    // a title TMDB matched by a name the page does not show (a translation, "la chica del tren"; "agents of shield" for S.H.I.E.L.D.) is a
    // real answer: only a page with no title match near the top (Coco only by its cast and plot) tries fewer words
    if (pg.items.slice(0, 5).some((t) => pg.why?.[t.id]?.includes('title'))) return pg;
    const sub = await span('shorter', () => this.shorter(s, q));
    if (!sub) return pg.total ? pg : ((await span('sentence', () => this.sentence(s, q)).catch(() => null)) ?? pg);
    // the shorter words found what the full ones already lead with ("the man from uncle"): keep the typed words
    const lead = new Set(pg.items.slice(0, 5).map((t) => t.id));
    return pg.total && sub.items[0] && lead.has(sub.items[0].id) ? pg : sub;
  }

  /**
   * A whole sentence that names no title ("that movie where leonardo dicaprio goes into dreams"): the people and the TMDB keywords its words
   * name, and the titles that have them all (Inception: Leonardo DiCaprio + "dreams"). Only when the words found nothing as a title.
   */
  private async sentence(s: SearchSession, q: SearchQuery): Promise<SearchPage | null> {
    const tm = this.p.tmdb?.() ?? null;
    const text = (q.q ?? '').trim();
    const ws = fold(text).split(' ').filter((w) => w && !SENTENCE_FILL.has(w));
    if (!tm || fold(text).split(' ').length < 4 || !ws.length || ws.length > 8) return null;
    // a person: two words in a row that are someone's whole name (the best known of them)
    const pairs = ws.slice(0, -1).map((w, i) => `${w} ${ws[i + 1]}`).slice(0, 4);
    const found = await Promise.all(pairs.map((pr) => withTimeout(tm.searchPerson(pr).catch(() => []), 2500, []).then((l) => l.filter((p) => fold(p.name) === pr).sort((a, b) => b.popularity - a.popularity)[0])));
    const k = found.findIndex((p) => !!p && p.popularity >= 1);
    const who = k >= 0 ? found[k]! : undefined;
    const rest = ws.filter((_, i) => !who || (i !== k && i !== k + 1)).slice(0, 5);
    // the other words as TMDB keywords ("dreams"), as typed or as one ("dream")
    const kws = (await Promise.all(rest.flatMap((w) => [...new Set([w, w.replace(/s$/, '')])].filter((x) => x.length >= 3).map((x) => withTimeout(this.keywords.resolve(x, (n) => this.lookupKeyword(n, s)), 2500, null as number | null))))).filter((x): x is number => !!x);
    if (!who && !kws.length) return null;
    const params: Record<string, string | number | undefined> = { sort_by: 'popularity.desc', 'vote_count.gte': 10, with_keywords: kws.length ? kws.join('|') : undefined, with_cast: who?.id };
    const lists = await Promise.all((who ? (['movie'] as const) : (['movie', 'tv'] as const)).map((m) => withTimeout(tm.discover(m, params).catch(() => null), 4000, null)));
    let raw = lists.flatMap((l) => (l?.results ?? []) as (SeerrMovieResult | SeerrTvResult)[]);
    // nothing has the person and the words together: the person's own best-known films
    if (!raw.length && who) raw = ((await withTimeout(tm.discover('movie', { sort_by: 'vote_count.desc', with_cast: who.id }).catch(() => null), 4000, null))?.results ?? []) as (SeerrMovieResult | SeerrTvResult)[];
    if (!raw.length) return null;
    let ts = await this.p.mapSeerr(raw);
    if (s.profile.isKids) ts = await this.p.kidsSafe(s, ts);
    if (this.p.notAvailable) {
      const missing = this.p.notAvailable(ts);
      ts = ts.filter((t) => !missing.has(t.id));
    }
    const hits: Hit[] = ts.map((t, n) => ({ doc: docFromSummary(t), score: 100 - n / 100, fields: ['keywords'], themes: [] }));
    const pg = buildSearchPage({ query: q, text, themes: [], libHits: hits.filter((h) => h.doc.library), remoteHits: hits.filter((h) => !h.doc.library), people: [], upstreamMore: false, isNatural: true });
    if (pg.page === 1) pg.interpretation = [who ? `With ${who.name}` : '', ...rest].filter(Boolean).join(' · ');
    return pg;
  }

  /**
   * Nothing at all for three words or more: a regional or extra word TMDB does not index ("bajo la misma luna" is Spain's title for
   * "La misma luna"). The words less the first, then less the last, are tried; one is kept only when a title closely reads like it.
   */
  private async shorter(s: SearchSession, q: SearchQuery): Promise<SearchPage | null> {
    const ws = (q.q ?? '').trim().split(/\s+/);
    if (ws.length < 3 || ws.length > 8) return null;
    for (const sub of [ws.slice(1), ws.slice(0, -1)]) {
      const t = sub.join(' ');
      const pg = await this.searchSpelled(s, { ...q, q: t }, { facets: false }).catch(() => null);
      if (pg?.total && SearchService.strength(pg, t) > 0) return { ...pg, query: q.q ?? '', corrected: pg.corrected ?? t, didYouMean: undefined };
    }
    return null;
  }

  private async searchSpelled(s: SearchSession, q: SearchQuery, opts: { facets?: boolean } = {}): Promise<SearchPage> {
    const text = (q.q ?? '').trim().slice(0, 200);
    // a query that means facets ("kdrama", "korean thrillers", "90s action", "a24 horror"): TMDB's list under all of them, never a spelling guess
    // (facets: false when the caller checks them itself, beside this search)
    if (!q.theme && !q.exact && text.length >= 2 && opts.facets !== false) {
      const spec = await this.facetSpec(s, text).catch(() => null);
      if (spec) return this.facetSearch(s, q, spec);
    }
    const sp = this.p.spelling;
    // the library's own "did you mean" (a word no library title has) only when the words found next to nothing
    const quiet = (pg: SearchPage): SearchPage => (pg.didYouMean && pg.total >= 3 ? { ...pg, didYouMean: undefined } : pg);
    // (a theme named by its own name or alias is no typo: "time travel" is the time-travel theme, never a film called "Time travels")
    if (!sp || q.theme || q.exact || text.length < 3 || matchEntity(text) || THEMES.some((t) => namesTheme(t, text))) return quiet(await this.searchOnce(s, q));
    await span('spell.ready', () => sp.ready());
    const fix = sp.dict.correct(text);
    // (the guess shows in Server-Timing: the PC probes read why a spelling was or was not used)
    void span(`spell.fix.${fix?.text ?? 'none'}`, async () => undefined);
    // a studio, franchise or service typed a letter off ("studio gibli", "dremworks"): its catalogue, when the typed words find no title of
    // their own ("the marvels" is a film, not Marvel)
    // a series and its season ("stranger things 4", "the office season 2") or its country ("the office us"): the series, when the words
    // alone name no well-known title
    const sl = seasonless(text);
    if (sl) {
      const [orig, alt] = await Promise.all([this.searchOnce(s, q), span('spell.alt', () => this.searchOnce(s, { ...q, q: sl })).catch(() => null)]);
      const tb = alt ? (alt.top?.type === 'title' ? alt.top.title : alt.items[0]) : undefined;
      if (alt && tb && tb.kind === 'show' && titleKey(tb.title) === titleKey(sl) && (tb.popularity ?? 0) >= 5 && SearchService.exactPop(orig, text) < 5) return { ...alt, query: orig.query };
    }
    // initials of a well-known title ("got", "twd"): that title, when the letters name no well-known title of their own
    const acr = !/\s/.test(text.trim()) && !STOP_WORDS.has(fold(text)) ? sp.dict.acronym(fold(text)) : null;
    if (acr) {
      const [orig, alt] = await Promise.all([this.searchOnce(s, q), span('spell.alt', () => this.searchOnce(s, { ...q, q: acr })).catch(() => null)]);
      const bo = SearchService.exactPop(orig, text);
      if (alt?.total && bo < 5 && SearchService.best(alt, acr).pop >= Math.max(5, bo * SearchService.BETTER)) return { ...alt, query: orig.query, corrected: acr, didYouMean: undefined };
    }
    // a title spelt with a digit for a letter ("seven" -> Se7en): that title when it is far more widely seen than any titled exactly as typed
    if (fix && /\d/.test(fix.text) && !/\d/.test(text)) {
      const [orig, alt] = await Promise.all([this.searchOnce(s, q), span('spell.alt', () => this.searchOnce(s, { ...q, q: fix.text })).catch(() => null)]);
      const va = alt ? SearchService.exactVotes(alt, fix.text) : 0;
      if (alt && va >= 1000 && va >= 2 * SearchService.exactVotes(orig, text)) return { ...alt, query: orig.query, corrected: fix.text, didYouMean: undefined };
      return quiet(orig);
    }
    const nearE = fix && matchEntity(fix.text) ? undefined : nearEntity(text);
    if (nearE) {
      const name = nearE.label;
      const [orig, alt] = await Promise.all([this.searchOnce(s, q), span('spell.alt', () => this.searchOnce(s, { ...q, q: name })).catch(() => null)]);
      if (alt?.total && SearchService.exactPop(orig, text) < 5) return { ...alt, query: orig.query, corrected: name, didYouMean: undefined };
      return quiet(orig);
    }
    if (!fix || fold(fix.text) === fold(text)) return quiet(await this.searchOnce(s, q));
    const [orig, alt] = await Promise.all([this.searchOnce(s, q), span('spell.alt', () => this.searchOnce(s, { ...q, q: fix.text })).catch(() => null)]);
    if (!alt) return quiet(orig);
    const bo = SearchService.best(orig, text);
    const ba = SearchService.best(alt, fix.text);
    // a well-known title TMDB answers the typed words with by another name ("live die repeat" is Edge of Tomorrow) is what they found
    const answered = Math.max(0, ...orig.items.slice(0, 3).filter((t) => !isOnNas(t) && orig.why?.[t.id]?.includes('title')).map((t) => t.popularity ?? 0));
    const so = Math.max(bo.pop, answered);
    const sa = ba.pop;
    const use = { ...alt, query: orig.query, corrected: fix.text, didYouMean: undefined };
    void span(`spell.cmp.sa${sa.toFixed(1)}.so${so.toFixed(1)}.bo${bo.pop.toFixed(1)}`, async () => undefined);
    if (sa > 0 && sa >= Math.max(so, 0.01) * SearchService.BETTER) return use;
    // a title far more widely seen than the one TMDB answered the typed words with ("casa blanca": Casablanca's 5,600 votes, not a series
    // with "Casa Blanca" somewhere in its alternative titles); popularity only says what is streamed this week
    // (a library copy carries no vote count: the best-known listing of the same name counts)
    // (or the person's own library holds the corrected title: Casablanca on the NAS, The West Wing not)
    const onNas = (pg: SearchPage, id?: string) => !!id && [...(pg.top?.type === 'title' ? [pg.top.title] : []), ...pg.items].some((x) => x.id === id && isOnNas(x));
    const votesOf = (pg: SearchPage, id?: string) => {
      const t = id ? [...(pg.top?.type === 'title' ? [pg.top.title] : []), ...pg.items].find((x) => x.id === id) : undefined;
      if (!t) return 0;
      const k = titleKey(t.title);
      return Math.max(t.votes ?? 0, ...pg.items.filter((x) => titleKey(x.title) === k).map((x) => x.votes ?? 0));
    };
    const answeredBy = orig.items.slice(0, 3).filter((t) => !isOnNas(t) && orig.why?.[t.id]?.includes('title')).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0];
    if (sa > 0 && bo.pop < answered && answeredBy && votesOf(alt, ba.id) >= 1000 && votesOf(alt, ba.id) >= 2 * (answeredBy.votes ?? 0)) return use;
    // (the same when TMDB's first answer is a title of another name found by its foreign title: The West Wing is "El ala oeste de la Casa
    // Blanca" in Spanish, never what "casa blanca" means beside Casablanca), as long as no well-known title is called exactly what was typed
    const first = orig.top?.type === 'title' ? orig.top.title : orig.items[0];
    if (sa > 0 && first && titleKey(first.title) !== titleKey(text) && SearchService.exactPop(orig, text) < 5
      && ((votesOf(alt, ba.id) >= 1000 && votesOf(alt, ba.id) >= 2 * (first.votes ?? 0)) || (onNas(alt, ba.id) && !isOnNas(first)))) return use;
    // both spellings' best match is the same title ("interste" and "interstellar" both find Interstellar): the corrected words list it first
    if (sa > 0 && ba.id && ba.id === bo.id && sa >= so) return use;
    // the correction names a studio, franchise or service ("studio gibli" -> Studio Ghibli): its catalogue
    if (alt.total && matchEntity(fix.text) && !matchEntity(text)) return use;
    // a title the typed words already found by name ("la chica del tren" = The Girl on the Train) is not second-guessed by a weaker guess
    const named = Math.max(0, ...orig.items.slice(0, 5).filter((t) => orig.why?.[t.id]?.includes('title')).map((t) => t.popularity ?? 0));
    return sa > so && sa > named ? { ...orig, didYouMean: fix.text } : quiet(orig);
  }

  /** the best-known title named exactly these words (titleKey), by popularity / by votes: 0 when none */
  static exactPop(pg: SearchPage, text: string): number {
    const k = titleKey(text);
    return Math.max(0, ...[...(pg.top?.type === 'title' ? [pg.top.title] : []), ...pg.items].filter((t) => titleKey(t.title) === k || (!!t.originalTitle && titleKey(t.originalTitle) === k)).map((t) => t.popularity ?? 0));
  }
  static exactVotes(pg: SearchPage, text: string): number {
    const k = titleKey(text);
    return Math.max(0, ...[...(pg.top?.type === 'title' ? [pg.top.title] : []), ...pg.items].filter((t) => titleKey(t.title) === k || (!!t.originalTitle && titleKey(t.originalTitle) === k)).map((t) => t.votes ?? 0));
  }

  /** how much better the corrected words' titles must be (popularity of the best close title match) before they replace the typed ones */
  static readonly BETTER = 5;

  /** the popularity of the best title (or person) the page found that really reads like `text` (0: nothing close) */
  static strength(pg: SearchPage, text: string): number {
    return SearchService.best(pg, text).pop;
  }

  /** the same, with the title (or person) that scored it */
  static best(pg: SearchPage, text: string): { pop: number; id?: string } {
    let best = 0;
    let id: string | undefined;
    const t = fold(text);
    for (const it of [...(pg.top?.type === 'title' ? [pg.top.title] : []), ...pg.items]) {
      if (fuzzyScore(text, it.title) < 0.85 && !(it.originalTitle && fuzzyScore(text, it.originalTitle) >= 0.85)) continue;
      const lib = it.availability?.state === 'ready' || it.availability?.state === 'partial';
      const v = lib ? Math.max(10, it.popularity ?? 0) : Math.max(0.1, it.popularity ?? 0);
      if (v > best) (best = v, id = it.id);
    }
    // a person named exactly that counts as well as they are known ("Avtar" the sound engineer is no match for Avatar)
    for (const p of pg.people ?? []) {
      if (fold(p.name) !== t) continue;
      const v = p.popularity ?? 10;
      if (v > best) (best = v, id = p.id);
    }
    return { pop: best, id };
  }

  private searchOnce(s: SearchSession, q: SearchQuery): Promise<SearchPage> {
    return span('once', () => this.searchOnceNow(s, q));
  }

  private async searchOnceNow(s: SearchSession, q: SearchQuery): Promise<SearchPage> {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const pageSize = Math.max(10, Math.min(120, Math.floor(q.pageSize ?? 60)));
    const theme = q.theme ? themeById(q.theme) : undefined;
    if (q.theme && !theme) throw Object.assign(new Error('Unknown theme'), { statusCode: 404 });
    if (theme && theme.kids === false && s.profile.isKids) throw Object.assign(new Error('Not available on this profile'), { statusCode: 403 });
    const text = (q.q ?? '').trim().slice(0, 200);
    // a studio, franchise or service named exactly ("marvel", "pixar movies", "star wars", "hbo"): its real catalogue, never a theme or a genre
    const entity = theme ? undefined : matchEntity(text);
    const parsed = parseQuery(text);
    // a genre's whole catalogue only when the query IS that genre ("horror", "comedies"): never for a mood word inside a title
    // ("the dark knight" is not every crime film), never beside other words
    const bareWords = fold(text).split(' ').filter((w) => w && !['the', 'a', 'an', 'movie', 'movies', 'film', 'films', 'show', 'shows', 'series', 'tv'].includes(w)).join(' ');
    const genre = !entity && parsed.genres.length === 1 && GENRES.some((g) => g.id === parsed.genres[0] && [g.name, ...g.synonyms].some((x) => fold(x) === bareWords)) ? genreById(parsed.genres[0]!) : undefined;
    const cq: CompiledQuery = theme ? compileTheme(theme) : compileQuery(text, entity ? { themes: false } : {});
    // a theme's whole list only when the theme is what was asked for ("christmas movies", "time travel"), never for one word of a title:
    // "karate kid" is not the Kids theme (it put Inside Out 2 and Percy Jackson under "In your library")
    const matchedThemes = theme ? [theme] : cq.themes.filter((h) => h.score >= 0.8 || cq.themes.length === 1).map((h) => h.theme).filter((t) => !(s.profile.isKids && t.kids === false) && themeCovers(t, text));
    // the words ARE one theme's name ("halloween movies"): that theme alone, not the others one of its words also reaches (Horror)
    const named1 = matchedThemes.find((t) => namesTheme(t, text));
    const themes = named1 ? [named1] : matchedThemes;
    // a shared row's search knows nothing of this server's library: every title comes from the TMDB lists, in their own order
    const shared = !!q.shared;
    const lib = shared ? EMPTY_LIBRARY() : await span('library', () => this.library(s));
    // 1) library hits (the whole library, every field)
    let libHits = lib.index.search(cq, { prefix: !theme && !entity });
    // "most of the words" (a relaxed match) only when no title anywhere has them all: "war dogs" is War Dogs, not every war film on the NAS
    const relaxedLib = libHits.length && cq.clauses.length > 1 && !lib.index.search(cq, { prefix: !theme && !entity, relax: false }).length ? new Set(libHits.map((h) => h.doc.id)) : null;
    const wantRemote = !!this.p.cs();
    const needRemote = Math.max(0, page * pageSize - libHits.length) + pageSize;
    const key = `${shared ? 'shared:' : ''}${theme ? `theme:${theme.id}` : entity ? `ent:${entity.id}` : `q:${fold(text)}|${parsed.genres.join(',')}`}`;
    const after = async (p: Pool): Promise<void> => {
      if (entity?.collections.length && this.p.collectionTitles) {
        const ts = await withTimeout(this.p.collectionTitles(s, entity.collections, entity.ordered ? 100 : 400), 8000, [] as TitleSummary[]);
        SearchService.lead(p, ts);
      }
      const shelves = themes.length === 1 ? themes[0]!.collections : undefined;
      if (shelves?.length && this.p.collectionTitles) {
        const failed = () => void (p.incomplete = true);
        SearchService.lead(p, await withTimeout(this.p.collectionTitles(s, shelves, THEME_SHELF_LIMIT, { anySeason: true, failed }), 8000, [] as TitleSummary[], failed), true);
      }
    };
    // "On the NAS" lists library titles only, but a library title that belongs by TMDB's data (a keyword-only Christmas film) still counts:
    // the lists already read for this query are used (never fetched just for this filter, so it stays instant)
    const pool = !wantRemote || !(theme || cq.clauses.length) ? null : q.where === 'nas' ? this.peekPool(s, key) : await span('pool', () => this.pool(s, key, () => this.buildSources(s, cq, themes, theme ? '' : text, genre, entity, shared), needRemote, after));
    // a person named exactly ("tom hanks"): their films and series lead (TMDB credits), then what else the words find
    // or the famous person TMDB itself answers the words with ("nolan", "denzel", "leo dicaprio", "tom han"): the same, with their card on top
    const fp = pool?.firstPerson ? pool.people.find((p) => p.tmdbId === pool.firstPerson) : undefined;
    // (someone called exactly that counts first only when they are known themselves: "denzel" is Denzel Washington, not an extra called Denzel)
    const exactP = pool?.people.find((p) => fold(p.name) === fold(text));
    // (a director rates lower on TMDB's popularity than an actor of the same fame: Martin Scorsese 3, Christopher Nolan 8)
    const leadPerson = pool && !theme && !entity && !themes.length && !(exactP && (exactP.popularity ?? 10) >= 5) && fp && fp !== exactP && (fp.popularity ?? 0) >= (/direct/i.test(fp.knownFor ?? '') || fold(fp.name).split(' ').pop() === fold(text) ? 2 : 5) && namesPerson(text, fp.name) ? fp : undefined;
    if (pool && !theme && !entity && !themes.length && this.p.personTitles) {
      const who = leadPerson ?? exactP;
      const pk = `person:${who?.tmdbId}`;
      if (who?.tmdbId && !pool.unresolved.includes(pk)) {
        const pt = this.p.personTitles;
        const tid = who.tmdbId;
        const early = pool.people0?.get(tid);
        const ts = await withTimeout(span('person', () => (early && early.user === s.userId ? early.titles : pt(s, tid))), 6000, [] as TitleSummary[]);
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
    // TMDB's own lookup also reads alternative, foreign and original-script titles ("live die repeat" is Edge of Tomorrow, "기생충" is Parasite,
    // "sen to chihiro no kamikakushi" is Spirited Away): a widely watched title it ranks in its first three stays though none of our words match
    const trusted = new Set<string>();
    const side = new Set<string>();
    const saga = new Set<string>();
    const libAnswer = new Set<string>();
    const sideOnly = new Set<string>();
    const sagaWords = fold(text).split(' ').filter((w) => w.length >= 3);
    if (pool) {
      let i = 0;
      for (const [id, e] of pool.titles) {
        if (have.has(id)) continue;
        const own = lib.index.get(id);
        if (own) {
          // a library title a TMDB list puts under this keyword / studio but whose own text has no match (a keyword-only Christmas film): still a library hit
          // and so is one TMDB answers the typed words with (Cobra Kai in the library for "karate kid"), like the same title not in the library
          const pop = e.t.popularity ?? 0;
          const answers = (e.tq !== undefined && ((e.tq < 3 && pop >= 5) || (e.tq < 6 && pop >= 15))) || (e.ts !== undefined && e.ts < 2 && pop >= 15);
          if (!e.q && !answers) continue;
          libHits.push({ doc: { ...own, themes: [...(own.themes ?? []), ...e.themes] }, score: e.lead ? 104 : e.q ? (e.themes.size ? 8 : 4) : 4, fields: e.q ? (e.themes.size ? ['keywords'] : ['collection']) : ['title'], themes: [...e.themes] });
          if (!e.q && answers) (e.tq !== undefined && e.tq < 6 ? trusted : side).add(id), libAnswer.add(id);
          have.add(id);
          continue;
        }
        // (a shared search: being on this server earns no lift)
        remoteDocs.push(shared ? { ...docFromSummary(e.t, [...e.themes]), library: false } : docFromSummary(e.t, [...e.themes]));
        order.set(id, i++);
        if (e.lead) lead.add(id);
        if (e.q) qual.add(id);
        // a film of the series counts when its name or story names the words (The Dark Knight: "Batman raises the stakes"), not every
        // film of the collection (Prometheus is not "alien", Lady Vengeance not "oldboy")
        if (e.sg && sagaWords.length && sagaWords.every((w) => ` ${fold(`${e.t.title} ${e.t.overview ?? ''}`)} `.includes(` ${w} `))) saga.add(id);
        // (or a far better-known one a little lower: "intocable" lists The Intouchables fifth, after uploads named exactly that)
        if (e.tq !== undefined && ((e.tq < 3 && (e.t.popularity ?? 0) >= 5) || (e.tq < 6 && (e.t.popularity ?? 0) >= 15))) trusted.add(id);
        else if (e.ts !== undefined && e.ts < 2 && (e.t.popularity ?? 0) >= 15) side.add(id);
      }
      libHits.sort((a, b) => b.score - a.score || (b.doc.popularity ?? 0) - (a.doc.popularity ?? 0));
    }
    const remoteIndex = new SearchIndex(remoteDocs);
    let remoteHits = remoteDocs.length ? remoteIndex.search(cq, { prefix: !theme && !entity }) : [];
    if (relaxedLib && remoteDocs.length) {
      const strict = remoteIndex.search(cq, { prefix: !theme && !entity, relax: false });
      if (strict.length) {
        remoteHits = strict;
        // a library title that holds only some of the words ("kid" in Inside Out 2's tags for "karate kid") goes once any title holds them
        // all; one a TMDB list for these words returned stays
        libHits = libHits.filter((h) => !relaxedLib.has(h.doc.id) || !!pool?.titles.get(h.doc.id)?.q);
      }
    }
    // a person named exactly ("tom hanks"): library titles they are credited on (or on their TMDB credits), not every near-spelled name
    const namedPerson = leadPerson ?? exactP;
    if (namedPerson && !entity && !theme) {
      const nm = fold(namedPerson.name);
      libHits = libHits.filter((h) => (h.doc.people ?? []).some((x) => fold(x) === nm) || !!pool?.titles.get(h.doc.id)?.lead || fold(h.doc.title).includes(nm));
    }
    if (entity) remoteHits = remoteHits.filter((h) => lead.has(h.doc.id) || named(h.doc));
    const matched = new Set(remoteHits.map((h) => h.doc.id));
    // titles no word matched: only those a data-backed list returned (a fuzzy text lookup alone is not a match)
    const rest: Hit[] = remoteDocs.filter((d) => !matched.has(d.id) && (qual.has(d.id) || ((trusted.has(d.id) || side.has(d.id)) && !entity))).map((d) => ({ doc: d, score: 1 - (order.get(d.id) ?? 0) / Math.max(1, remoteDocs.length) / 2, fields: ['title'], themes: [...(pool?.titles.get(d.id)?.themes ?? [])] }));
    for (const h of [...remoteHits, ...rest]) if (lead.has(h.doc.id)) h.score += 100; // a studio's / keyword's / person's catalogue the person typed leads
    // a network or studio by name ("bbc", "pixar"): its best-known titles first (Sherlock, Doctor Who), not the order its page interleaves its
    // channels in, nor a little-known special that has the name in its title ("How the BBC Began"); a franchise keeps its release order
    if (entity && !entity.service && !entity.ordered) {
      for (const h of [...remoteHits, ...rest]) {
        if (!lead.has(h.doc.id)) continue;
        const t = pool?.titles.get(h.doc.id)?.t;
        const votes = h.doc.ref.votes ?? t?.votes;
        const pop = h.doc.popularity ?? t?.popularity ?? 0;
        const known = votes !== undefined ? 3 + Math.log10(1 + votes) + 0.6 * Math.log10(1 + pop) : Math.log10(1 + pop);
        h.score = 100 + Math.min(0.99, known / 12);
      }
    }
    // a named studio ("studio ghibli"): a little-known title only Wikidata lists (a new short) after the brand's own catalogue
    if (entity) {
      for (const h of [...remoteHits, ...rest]) {
        const e = pool?.titles.get(h.doc.id);
        if (e?.x && lead.has(h.doc.id) && (e.t.votes ?? 0) < 300) h.score = Math.min(h.score, 100) - 0.5;
      }
    }
    // the whole query is a theme ("christmas", "xmas", or its own page): its tagged titles lead by popularity, so Elf and Home Alone come before a
    // little-known special that merely has the word in its title (a title match is no better evidence than TMDB's own tag)
    const ft = fold(text);
    const wholeTheme = !entity && themes.length === 1 && (!!theme || namesTheme(themes[0]!, text));
    // by how widely seen (votes) with what is popular now mixed in: Train to Busan before an obscure cartoon called "Zombie ..."; a title that
    // only carries the word (not in the theme's TMDB lists) comes after the theme's own
    const kindWord = /\b(movies?|films?)\b/.test(ft) ? 'movie' : /\b(shows?|series|tv)\b/.test(ft) ? 'show' : undefined;
    if (wholeTheme) {
      // a library title belongs for the reasons any title does: TMDB's lists for the theme, its genre, its own tag, or the words typed in its
      // name. Never a stray word of the theme's vocabulary ("Lanterns" led Kids, Cozy and Slashers; The Odyssey led Musicals)
      const th = themes[0]!;
      const genres = new Set(th.genreOnly ? th.genres : []);
      const inName = (h: Hit) => !!ft && (h.fields.includes('title') || h.fields.includes('orig'));
      libHits = libHits.filter((h) => pool?.titles.get(h.doc.id)?.q || h.doc.genres.some((g) => genres.has(g)) || th.keywords?.some((k) => hasTag(h.doc, k)) || inName(h));
      // what a list holds that isn't out yet is not something to watch tonight
      remoteHits = remoteHits.filter((h) => !lead.has(h.doc.id) || !isUnreleased(h.doc.ref));
      for (let k = rest.length - 1; k >= 0; k--) if (isUnreleased(rest[k]!.doc.ref)) rest.splice(k, 1);
      // a widely seen title named with the word typed counts as the theme's own name too ("monster": Monsters, Inc., 20,000 votes, untagged)
      const typed = queryTerms(ft.replace(/\b(movies?|films?|shows?|series|tv)\b/g, ' ')).filter((w) => w.length >= 3);
      const namedWell = (h: Hit) => typed.length > 0 && (h.doc.ref.votes ?? 0) >= 5000 && (() => { const w = new Set(words(h.doc.title)); return typed.every((x) => w.has(x)); })();
      for (const h of [...remoteHits, ...rest]) {
        const nw = namedWell(h);
        if (!lead.has(h.doc.id) && !nw) { h.score = Math.min(h.score, 99); continue; }
        const t = pool?.titles.get(h.doc.id)?.t;
        const pop = h.doc.popularity ?? t?.popularity ?? 0;
        const known = t?.votes !== undefined ? 3 + Math.log10(1 + t.votes) + 0.6 * Math.log10(1 + pop) : Math.log10(1 + pop);
        // on the theme's own shelf or tagged with its name: ahead of a title with about 60 times the votes (Hocus Pocus before Harry Potter's
        // witches), never of everything (a home video tagged "feel good" led the page); and "movies" / "shows" puts that kind first
        const e = pool?.titles.get(h.doc.id);
        h.score = 100 + (known + (e?.b || nw ? OWN_TAG_VOTES : 0) + (e?.c ? OWN_TAG_VOTES : 0)) / 20 + (kindWord && h.doc.kind === kindWord ? 2 : 0);
      }
    }
    // a title named exactly what was typed ("severance", "breaking bad", "batman") comes first, most popular first: TMDB also files the word as a
    // keyword, and its keyword catalogue (led above) holds obscure films that carry the name only as a foreign or alternative title
    // "exactly" ignores an article, marks, spaces and how a sequel number is written (titleKey). An obscure title of that exact name never
    // leads a far better-known one that starts with or contains the words ("E.T." the short vs "E.T. the Extra-Terrestrial")
    const tk = titleKey(text);
    const exactName = (d: SearchDoc) => !!tk && (titleKey(d.title) === tk || (!!d.originalTitle && titleKey(d.originalTitle) === tk));
    const allHits = [...libHits, ...remoteHits, ...rest];
    // a title that holds the words, or their letters as initials ("et" in "E.T. the Extra-Terrestrial")
    const initials = /^[a-z]{2,3}$/.test(ft) ? `${ft.split('').join(' ')} ` : '';
    const holds = (d: SearchDoc) => !!ft && (` ${fold(d.title)} `.includes(` ${ft} `) || (!!initials && `${fold(d.title)} `.startsWith(initials)));
    // a far better-known title TMDB itself answers the words with (a translation, an alternative title) shadows an obscure exact twin too
    const close = (d: SearchDoc) => holds(d) || trusted.has(d.id);
    const closePop = Math.max(0, ...allHits.filter((h) => !exactName(h.doc) && close(h.doc)).map((h) => h.doc.popularity ?? 0));
    // a title that only TMDB's answers list (not holding the words) shadows an obscure twin, never a known one ("Us" stays over The Office)
    const holdsPop = Math.max(0, ...allHits.filter((h) => !exactName(h.doc) && holds(h.doc)).map((h) => h.doc.popularity ?? 0));
    // (a widely seen exact title is never a twin to step aside, however little it streams this week: "moon" is Moon, 6,700 votes, before Sailor Moon)
    const twinOk = (d: SearchDoc) => !!d.library || (d.ref.votes ?? 0) >= 2000 || (d.popularity ?? 0) * 20 >= ((d.popularity ?? 0) >= 5 ? holdsPop : closePop);
    // the obscure twin steps aside for the best-known title that holds the words
    // every exact twin obscure ("E.T." uploads beside E.T. the Extra-Terrestrial); one well-known exact title ("Dark") keeps the lift itself
    const shadowed = allHits.some((h) => exactName(h.doc)) && !allHits.some((h) => exactName(h.doc) && twinOk(h.doc));
    // a word still being typed ("the offic", "the off"): the far best-known title those letters complete, word for word, counts as the exact
    // title, so The Office stays on top while the person types instead of a library show tagged "office" (never over a well-known exact title,
    // nor over a far better-known title that already holds the words as typed: "star" is not Stargate)
    const qk = tk.split(' ').filter(Boolean);
    const completes = (d: SearchDoc) => qk.length > 0 && qk[qk.length - 1]!.length >= 2 && [d.title, d.originalTitle].some((t) => {
      if (!t) return false;
      const w = titleKey(t).split(' ').filter(Boolean);
      const last = w[w.length - 1] ?? '';
      const typed = qk[qk.length - 1]!;
      return w.length === qk.length && w.slice(0, -1).every((x, n) => x === qk[n]) && last !== typed && last.startsWith(typed);
    });
    const holdPop = Math.max(0, ...allHits.filter((h) => holds(h.doc)).map((h) => h.doc.popularity ?? 0));
    const completion = allHits.some((h) => exactName(h.doc) && twinOk(h.doc)) ? undefined
      : allHits.map((h) => ({ id: h.doc.id, pop: h.doc.popularity || pool?.titles.get(h.doc.id)?.t.popularity || 0, ok: completes(h.doc) })) // a library copy: TMDB's figure for it
        .filter((x) => x.ok && x.pop >= 5 && x.pop >= 20 * holdPop).sort((a, b) => b.pop - a.pop)[0]?.id;
    // two or three letters no title is named ("et"): the best-known title they are the initials of (E.T. the Extra-Terrestrial)
    const initOf = (d: SearchDoc) => !!initials && `${fold(d.title)} `.startsWith(initials);
    const initPop = initials && !allHits.some((h) => exactName(h.doc) && twinOk(h.doc)) ? Math.max(0, ...allHits.filter((h) => initOf(h.doc)).map((h) => h.doc.popularity ?? 0)) : 0;
    const exact = (d: SearchDoc) => d.id === completion || (exactName(d) && twinOk(d)) || (shadowed && !exactName(d) && close(d) && closePop > 0 && (d.popularity ?? 0) === closePop)
      || (initPop >= 5 && initOf(d) && (d.popularity ?? 0) === initPop);
    if (!theme && !entity && !wholeTheme && ft) {
      for (const h of [...remoteHits, ...rest]) if (exact(h.doc)) h.score = 1000 + Math.min(0.99, Math.log10(1 + (h.doc.popularity ?? 0)) / 4);
    }
    // a film series' other films rank with the titles that hold the words, not after every obscure one ("batman": The Dark Knight)
    if (saga.size && !theme && !entity && !wholeTheme) {
      const st = Math.max(0, ...remoteHits.filter((h) => h.score < 1000 && !saga.has(h.doc.id)).map((h) => h.score));
      for (const h of [...remoteHits, ...rest]) if (saga.has(h.doc.id) && h.score < 1000) h.score = Math.max(h.score, st * 0.9);
    }
    // within the lead, the catalogue's own order (release order for a saga, the brand page's order for a studio) unless a title names the query
    // a word search lists titles that carry the words where a person would look for them (title, original title, cast and crew, franchise,
    // studio, tags, TMDB keywords), never only somewhere in a plot summary: "the dark knight" is not every film whose synopsis says "dark"
    if (!theme && !entity && !themes.length) {
      const named = (h: Hit) => h.fields.some((f) => f !== 'overview' && f !== 'tagline' && f !== 'genres');
      // (a series TMDB answers the words with, found here only through its plot, waits for the exact-title check below: Cobra Kai)
      for (const h of remoteHits) if (side.has(h.doc.id) && !named(h) && !lead.has(h.doc.id) && !trusted.has(h.doc.id) && !saga.has(h.doc.id)) sideOnly.add(h.doc.id);
      remoteHits = remoteHits.filter((h) => lead.has(h.doc.id) || trusted.has(h.doc.id) || saga.has(h.doc.id) || sideOnly.has(h.doc.id) || named(h));
      libHits = libHits.filter((h) => named(h) || !!pool?.titles.get(h.doc.id)?.q);
    }
    // a library title found by the words must hold them where a person would look (title, tags, keywords, franchise, studio), or by TMDB's own
    // list for the words; never only in its plot or tagline (a theme's word too: "war" in Percy Jackson's synopsis), nor through someone in
    // its cast who merely shares a word with the query ("moon": an actor called Moon), unless the query is that person's name
    if (!theme && !entity) {
      const nameOf = (d: SearchDoc) => !!ft && (d.people ?? []).some((p) => { const n = fold(p); return n === ft || (n.includes(' ') && ` ${ft} `.includes(` ${n} `)); });
      const keepLib = (h: Hit) => {
        const e = pool?.titles.get(h.doc.id);
        if (e?.q || e?.lead || libAnswer.has(h.doc.id)) return true;
        if (h.fields.some((f) => f === 'title' || f === 'orig' || f === 'tags' || f === 'keywords' || f === 'collection' || f === 'studios')) return true;
        // a genre-only theme ("cartoons") or TMDB's own theme tag on the title
        if (themes.length && h.fields.includes('genres') && h.themes.length) return true;
        return h.fields.includes('people') && nameOf(h.doc);
      };
      libHits = libHits.filter(keepLib);
    }
    // a well-known title named exactly what was typed ("space jam", "karate kid", "alien"): what else lists is what carries the words in its
    // name, never a library film tagged "space" with a James in the cast, nor a keyword list's titles that hold none of the words
    // (a title TMDB itself answers the words with, Cobra Kai for "karate kid", stays)
    const exactWell = !theme && !entity && !!ft && allHits.some((h) => exact(h.doc) && (h.doc.library || (h.doc.popularity ?? 0) >= 5 || (h.doc.ref.votes ?? 0) >= 2000));
    void span(`hits.side${side.size}.trusted${trusted.size}.rest${rest.length}.ew${exactWell ? 1 : 0}`, async () => undefined);
    // (a theme's word counts only a title of exactly that name: The Vampire Diaries, the best-known title holding "vampire", stands in for an
    // obscure film called Vampire in a word search, but must not pull every "... Vampire ..." title ahead of the theme's Twilight)
    const exactNamed = (d: SearchDoc) => wholeTheme ? exactName(d) && twinOk(d) : exact(d);
    const strongExact = allHits.some((h) => exactNamed(h.doc) && (h.doc.library || (h.doc.ref.votes ?? 0) >= 5000));
    const qws = queryTerms(text);
    const titleHolds = (d: SearchDoc) => { const w = new Set(words(`${d.title} ${d.originalTitle ?? ''}`)); return qws.length > 0 && qws.every((x) => w.has(x)); };
    // a side list's answer stays only beside a well-known exact title (Cobra Kai for "karate kid")
    if (!exactWell || wholeTheme) for (let k = rest.length - 1; k >= 0; k--) if (side.has(rest[k]!.doc.id) && !trusted.has(rest[k]!.doc.id) && !qual.has(rest[k]!.doc.id)) rest.splice(k, 1);
    if (!exactWell || wholeTheme) libHits = libHits.filter((h) => !(libAnswer.has(h.doc.id) && side.has(h.doc.id)));
    if (!exactWell || wholeTheme) remoteHits = remoteHits.filter((h) => !sideOnly.has(h.doc.id));
    if (exactWell && !wholeTheme) {
      const nameField = (h: Hit) => h.fields.some((f) => f === 'title' || f === 'orig' || f === 'collection');
      libHits = libHits.filter((h) => exact(h.doc) || nameField(h) || titleHolds(h.doc));
      const ok = (h: Hit) => exact(h.doc) || trusted.has(h.doc.id) || side.has(h.doc.id) || saga.has(h.doc.id) || titleHolds(h.doc) || (!qual.has(h.doc.id) && nameField(h));
      remoteHits = remoteHits.filter(ok);
      for (let k = rest.length - 1; k >= 0; k--) if (!ok(rest[k]!)) rest.splice(k, 1);
    }
    let remoteAll = [...remoteHits, ...rest].sort((a, b) => b.score - a.score || (order.get(a.doc.id) ?? 0) - (order.get(b.doc.id) ?? 0));
    // relevance cut for word matches: a title that only resembles the query far less than the best match (a word in a plot summary, one of
    // two words) is dropped, so "the dark knight" lists the Batman films, not every knight. Lists the query names by data (lead) always stay,
    // and so does a series TMDB answers the words with beside a well-known exact title (Cobra Kai for "karate kid")
    if (!theme && !entity && !wholeTheme) {
      const top = Math.max(0, ...remoteAll.filter((h) => !lead.has(h.doc.id) && h.score < 1000).map((h) => h.score)); // the exact-title lift (1000+) is not a measure of the rest
      if (top > 0) remoteAll = remoteAll.filter((h) => lead.has(h.doc.id) || trusted.has(h.doc.id) || side.has(h.doc.id) || h.score >= top * 0.25);
    }

    // 3) a kids profile: only obtainable titles with a known certification inside the ceiling (the library index was filtered when it was built)
    let remoteOk = remoteAll;
    if (s.profile.isKids) {
      const ok = new Set((await this.p.kidsSafe(s, remoteAll.map((h) => h.doc.ref))).map((t) => t.id));
      remoteOk = remoteAll.filter((h) => ok.has(h.doc.id));
    }
    // 3b) the availability rule: a title the indexers were asked about and do not have stays out of the results too (never in a shared row's
    // search: what this server's indexers find must not change a row everyone sees)
    if (this.p.notAvailable && remoteOk.length && !shared) {
      const missing = this.p.notAvailable(remoteOk.map((h) => h.doc.ref));
      if (missing.size) remoteOk = remoteOk.filter((h) => !missing.has(h.doc.id));
      this.p.warm?.(remoteOk.slice(0, 12).map((h) => h.doc.ref));
    }
    // 3c) Load more reads further down TMDB's lists while the person pages: a title found later must not push one in ahead of what
    // earlier pages already showed (page 3 repeated page 2 and skipped as many). Order is kept per query for the pool's life.
    if (pool) {
      // page 1 is a fresh look (what later reads added may lead now); later pages keep what it showed
      if (page === 1) pool.shown = undefined;
      const shown = (pool.shown ??= { lib: new Map(), remote: new Map() });
      libHits = keepOrder(libHits, shown.lib);
      remoteOk = keepOrder(remoteOk, shown.remote);
    }
    // a streaming service named ("netflix", "hbo max"): its list in TMDB's order (popular now, best known), library copies in their place
    const svcMixed = !!entity?.service && !!pool;
    if (svcMixed) {
      const n = Math.max(1, pool!.titles.size);
      for (const h of libHits) {
        const e = pool!.titles.get(h.doc.id);
        if (e?.lead) h.score = 100 + 1 - (e.rank ?? e.order) / n / 2 + 0.001;
      }
      for (const h of remoteOk) {
        const e = pool!.titles.get(h.doc.id);
        if (e?.lead && h.score < 1000) h.score = 100 + 1 - (e.rank ?? e.order) / n / 2;
      }
    }
    // 4) filters, facet counts, library-first order, sort and the page itself (shared with the demo)
    const built = buildSearchPage({
      query: q, text, theme, themes, libHits, remoteHits: remoteOk, people: entity ? [] : pool?.people, upstreamMore: !!pool?.sources.some((x) => !x.done), ...(() => { const c = catalogueSize(pool); return c ? { upstreamTotal: c.total, upstreamMovies: c.movies, upstreamShows: c.shows, upstreamCapped: c.capped, confirmed: this.p.confirmed?.(remoteOk.map((h) => h.doc.ref)) } : {}; })(),
      places: entity ? undefined : placesMatching(text, { kids: s.profile.isKids }), didYouMean: entity ? null : lib.index.didYouMean(text), kids: s.profile.isKids, isNatural: parsed.isNatural,
      mixed: svcMixed,
      // the whole page's order as earlier pages showed it, per filter set (front lists and library hits move with what later reads add)
      ...(pool ? { shown: pagesShown(pool, { ...q, page, pageSize }) } : {}),
      // a theme's own word ("dark", "christmas", "moon") still puts a well-known title of exactly that name first ("Dark"; Moon, 6,700 votes,
      // before the space theme), never an obscure one
      frontIds: theme || entity ? undefined : new Set([...libHits, ...remoteOk].filter((h) => !!ft && exactNamed(h.doc) && (!wholeTheme || h.doc.library || (h.doc.popularity ?? 0) >= 10 || (h.doc.ref.votes ?? 0) >= 2000)).map((h) => h.doc.id)),
      // then every title carrying the words in its name ("Aliens", "Alien: Romulus" before the Aliens theme's other films)
      // (and the film series of a widely seen title: "batman" brings The Dark Knight). A theme's word ("zombie") does this only when its exact
      // title is itself widely seen (Alien, not a little-known film called Zombie): otherwise the theme's best-known titles lead
      ...(exactWell && (!wholeTheme || strongExact) ? { front2: new Set([...libHits, ...remoteOk].filter((h) => (titleHolds(h.doc) || saga.has(h.doc.id)) && !exact(h.doc)).map((h) => h.doc.id)) } : {}),
    });
    if (shared && (pool?.incomplete || (wantRemote && !pool))) built.incomplete = true;
    // the person the words name leads the page with their card (their films are first already), never over a well-known exact title
    if (leadPerson && built.page === 1 && !exactWell) {
      built.top = { type: 'person', person: leadPerson };
      built.people = [leadPerson, ...(built.people ?? []).filter((p) => p.tmdbId !== leadPerson.tmdbId)];
    }
    return built;
  }

  // ---------- taxonomy ----------
  themeList(opts: { kids?: boolean; now?: Date } = {}): ThemeList {
    return buildThemeList(opts.now ?? new Date(this.now()), { kids: opts.kids });
  }
}

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** "thirteen going on thirty" → "13 going on 30", "twenty one" → "21" (only whole number words; "someone" stays) */
export function numberWordsToDigits(q: string): string {
  const w = q.trim().split(/\s+/);
  const out: string[] = [];
  for (let k = 0; k < w.length; k++) {
    const a = w[k]!.toLowerCase();
    const t = TENS.indexOf(a);
    const u = UNITS.indexOf(a);
    if (t >= 2) {
      const n = UNITS.indexOf((w[k + 1] ?? '').toLowerCase());
      if (n >= 1 && n <= 9) (out.push(String(t * 10 + n)), k++);
      else out.push(String(t * 10));
    } else if (a === 'hundred') out.push('100');
    else if (u >= 0) out.push(String(u));
    else out.push(w[k]!);
  }
  return out.join(' ');
}

/** the words are a theme's name or alias, with or without a kind after it ("xmas movies" is "xmas" + films, like "christmas movies") */
function namesTheme(t: { label: string; aliases?: string[] }, text: string): boolean {
  const ft = fold(text).trim();
  const bare = ft.replace(/ (movies?|films?|shows?|series|tv shows?)$/, '');
  return [t.label, ...(t.aliases ?? [])].some((a) => fold(a) === ft || fold(a) === bare);
}

/** "stranger things 4", "stranger things season 4", "the office us": the series' own name, or null */
export function seasonless(text: string): string | null {
  const t = text.trim().replace(/\s+/g, ' ');
  const m = /^(.+?) (?:(?:season|series|s) ?)?(\d{1,2})$/i.exec(t) ?? /^(.+?) (?:us|uk|usa|american|british)$/i.exec(t);
  return m && m[1]!.trim().length >= 3 ? m[1]!.trim() : null;
}
