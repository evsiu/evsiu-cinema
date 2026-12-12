// Assembles one SearchPage from ranked hits: filters, facet counts, library-first ordering, sort, paging, the top hit, theme chips and suggestions.
// Shared by the BFF (search-service.ts) and the demo (MockSource) so both behave the same and the same tests cover them.
import { genreById } from '../genres';
import type { Person, SearchPage, SearchPlace, SearchQuery, SearchResults, ThemeChip, ThemeList, TitleSummary } from '../types';
import { fuzzyScore } from './fuzzy';
import { fold } from './text';
import { genreMatches } from './genre-match';
import { suggestThemes, type Hit, type SearchDoc } from './engine';
import { isOnNas } from '../filters';
import { GROUP_ORDER, GROUP_TITLES, THEMES, themeById, themesInSeason, type ThemeDef } from './themes';

export function themeChip(t: ThemeDef, inSeason?: boolean): ThemeChip {
  return { id: t.id, label: t.label, group: t.group, ...(t.blurb ? { blurb: t.blurb } : {}), ...(inSeason ? { inSeason: true } : {}) };
}

export function sortHits(xs: Hit[], sort: NonNullable<SearchQuery['sort']>): Hit[] {
  if (sort === 'relevance') return xs;
  const a = [...xs];
  const t = (h: Hit) => h.doc.ref;
  switch (sort) {
    case 'popular': return a.sort((x, y) => (y.doc.popularity ?? 0) - (x.doc.popularity ?? 0));
    case 'newest': return a.sort((x, y) => t(y).year - t(x).year || (y.doc.popularity ?? 0) - (x.doc.popularity ?? 0));
    case 'score': return a.sort((x, y) => (t(y).score ?? 0) - (t(x).score ?? 0));
    case 'az': return a.sort((x, y) => t(x).title.replace(/^the /i, '').localeCompare(t(y).title.replace(/^the /i, '')));
    case 'added': return a.sort((x, y) => (t(y).addedOn ?? '').localeCompare(t(x).addedOn ?? ''));
    default: return a;
  }
}

const personKey = (x: string) => fold(x).replace(/^the /, '');
/** people whose name is the query, starts with it, or holds it as whole words (a typo of a full name still counts), best first */
/** a person known for titles of their own (TMDB's known-for list), not a stray credit that happens to share a title's name */
const exactPersonFamous = (p: Person | undefined): boolean => (p?.knownForTitles?.length ?? 0) >= 2;

export function rankPeople(q: string, people: Person[]): Person[] {
  const k = ` ${personKey(q)} `;
  return people
    .map((p) => ({ p, s: ` ${personKey(p.name)} `.includes(k) ? Math.max(0.9, fuzzyScore(q, p.name)) : fuzzyScore(q, p.name) }))
    .filter((x) => x.s >= 0.8)
    .sort((a, b) => b.s - a.s)
    .slice(0, 12)
    .map((x) => x.p);
}

export interface PageInput {
  query: SearchQuery;
  text: string;
  theme?: ThemeDef;
  themes: ThemeDef[];
  libHits: Hit[];
  remoteHits: Hit[];
  people?: Person[];
  places?: SearchPlace[];
  /** more obtainable titles exist upstream than were read */
  upstreamMore: boolean;
  upstreamTotal?: number;
  upstreamMovies?: number;
  upstreamShows?: number;
  confirmed?: number;
  upstreamCapped?: boolean;
  didYouMean?: string | null;
  kids?: boolean;
  isNatural?: boolean;
  /** titles named exactly what was typed: first, ahead of the library's looser matches ("war dogs" is War Dogs before a war film on the NAS) */
  /** the order earlier pages of this query showed (id -> position): a later page keeps it, so a title found later never pushes one ahead of
   *  what was already shown (it repeated on the next page and another was never shown) */
  shown?: Map<string, number>;
  frontIds?: Set<string>;
  /** a second tier right after them: titles that carry the words in their name */
  front2?: Set<string>;
  /** keep the hits' own order (best known first) inside the front sets, not this week's popularity */
  frontByScore?: boolean;
  /** one order for library and obtainable titles alike (by score), not the library's first */
  mixed?: boolean;
}

/** the same search's "In your library" view: built from the very hits the Everywhere page was built from (one reading of the words, one set of
 *  rules), so the filter only hides what is not in the library. Not sent: a symbol key never reaches JSON. */
const LIBRARY_VIEW = Symbol('libraryView');
type WithView = SearchPage & { [LIBRARY_VIEW]?: () => SearchPage };

/** a page of the search's library titles only, from an Everywhere page of the same query (`q` says which page and size) */
export function libraryView(pg: SearchPage): SearchPage {
  const v = (pg as WithView)[LIBRARY_VIEW]?.();
  if (v) {
    // what was added after the page was built stays (spelling notes, interpretation, a person card); a title card only when it is in the library
    const top = pg.top?.type === 'person' ? pg.top : pg.top?.type === 'title' && isOnNas(pg.top.title) ? pg.top : v.top;
    const out: SearchPage = { ...pg, total: v.total, page: v.page, pageSize: v.pageSize, hasMore: v.hasMore, items: v.items, why: v.why };
    if (top) out.top = top;
    else delete out.top;
    return out;
  }
  const items = pg.items.filter(isOnNas);
  return { ...pg, items, total: pg.counts.library, hasMore: false, why: Object.fromEntries(items.map((t) => [t.id, pg.why?.[t.id] ?? []])) };
}

export function buildSearchPage(i: PageInput): SearchPage {
  const q = i.query;
  const page = Math.max(1, Math.floor(q.page ?? 1));
  const pageSize = Math.max(10, Math.min(120, Math.floor(q.pageSize ?? 60)));
  const g = q.genre ? genreById(q.genre) : undefined;
  const base = (h: Hit): boolean => {
    const t = h.doc.ref;
    if (g && !t.genres.some((x) => x.toLowerCase() === g.name.toLowerCase())) return false;
    if (q.decade && (t.year < q.decade || t.year > q.decade + 9)) return false;
    if (q.minScore && (t.score ?? 0) < q.minScore) return false;
    return true;
  };
  const libF = i.libHits.filter(base);
  const remF = i.remoteHits.filter(base);
  const countable = [...libF, ...remF];
  const counts = {
    all: countable.length,
    movies: countable.filter((h) => h.doc.kind === 'movie').length,
    shows: countable.filter((h) => h.doc.kind === 'show').length,
    library: libF.length,
    available: remF.length,
  };
  const kindOk = (h: Hit) => !q.kind || q.kind === 'all' || h.doc.kind === q.kind;
  const sorted = (xs: Hit[]) => sortHits(xs, q.sort ?? 'relevance');
  const want = q.where ?? 'all';
  const part1 = want === 'ondemand' ? [] : sorted(libF.filter(kindOk));
  const part2 = want === 'nas' ? [] : sorted(remF.filter(kindOk));
  // a service's catalogue ("netflix"): best first, wherever the title is (the library's copies are not ahead of Stranger Things)
  // (sortHits keeps a relevance list as given, so the merged list is put in score order here: it was library-first before)
  const byScore = (xs: Hit[]) => xs.map((h, k) => ({ h, k })).sort((a, b) => b.h.score - a.h.score || a.k - b.k).map((x) => x.h);
  let all = i.mixed ? ((q.sort ?? 'relevance') === 'relevance' ? byScore([...part1, ...part2]) : sorted([...part1, ...part2])) : [...part1, ...part2];
  if ((q.sort ?? 'relevance') === 'relevance') {
    for (const ids of [i.front2, i.frontIds]) {
      if (!ids?.size) continue;
      const front = all.filter((h) => ids.has(h.doc.id)).sort((a, b) => Number(b.doc.library) - Number(a.doc.library) || (i.frontByScore ? 0 : (b.doc.popularity ?? 0) - (a.doc.popularity ?? 0)));
      if (front.length) all = [...front, ...all.filter((h) => !ids.has(h.doc.id))];
    }
  }
  if (i.shown) {
    const seen = i.shown;
    all = all.map((h, k) => ({ h, k })).sort((a, b) => (seen.get(a.h.doc.id) ?? Infinity) - (seen.get(b.h.doc.id) ?? Infinity) || a.k - b.k).map((x) => x.h);
    for (const h of all) if (!seen.has(h.doc.id)) seen.set(h.doc.id, seen.size);
  }
  const slice = all.slice((page - 1) * pageSize, page * pageSize);
  const more = i.upstreamMore && want !== 'nas';
  const out: SearchPage = {
    query: i.text,
    total: all.length,
    page,
    pageSize,
    hasMore: page * pageSize < all.length || (more && page * pageSize >= all.length && all.length > 0),
    counts,
    items: slice.map((h) => h.doc.ref),
    why: Object.fromEntries(slice.map((h) => [h.doc.id, h.fields.map((f) => (f === 'people' ? 'cast' : f))])),
    sources: { library: i.libHits.length, obtainable: i.remoteHits.length, complete: !i.upstreamMore, ...(i.upstreamMore && i.upstreamTotal ? { upstreamTotal: i.upstreamTotal, upstreamMovies: i.upstreamMovies, upstreamShows: i.upstreamShows, upstreamCapped: i.upstreamCapped, confirmed: i.confirmed } : {}) },
  };
  if (i.theme) out.theme = themeChip(i.theme);
  if (page === 1) {
    out.themes = i.themes.map((t) => themeChip(t));
    const related = i.theme ? (i.theme.related ?? []).map((id) => themeById(id)).filter((t): t is ThemeDef => !!t) : suggestThemes(i.text, 10, i.themes);
    out.related = related.filter((t) => !(i.kids && t.kids === false)).slice(0, 10).map((t) => themeChip(t));
    if (!i.theme) {
      out.people = rankPeople(i.text, i.people ?? []);
      out.genres = genreMatches(i.text);
      out.places = i.isNatural ? undefined : i.places;
      if (all.length < 3 && i.didYouMean) out.didYouMean = i.didYouMean;
      const top = all[0];
      const best = out.people[0];
      // the top hit is a person only when the query IS their name ("tom hanks"), never because a nickname contains it ("Douglas 'Top Gun' Martins")
      const exactPerson = best && personKey(best.name) === personKey(i.text);
      // a title lifted as the exact match ("e.t." = E.T. the Extra-Terrestrial) keeps the top spot over a little-known person of that name ("E.T")
      const exactTitle = top && (personKey(top.doc.title) === personKey(i.text) || (!!i.frontIds?.has(top.doc.id) && !exactPersonFamous(best)));
      if (exactPerson && !exactTitle) out.top = { type: 'person', person: best };
      else if (top && top.score >= 12) out.top = { type: 'title', title: top.doc.ref as TitleSummary };
    }
  }
  if (want !== 'nas') (out as WithView)[LIBRARY_VIEW] = () => buildSearchPage({ ...i, query: { ...q, where: 'nas' }, shown: undefined });
  return out;
}

/** a structured answer (person / decade / runtime / 4K phrases: discover filters) as a SearchPage, so it pages and filters like every other search */
export function pageFromLegacy(res: SearchResults, q: SearchQuery): SearchPage {
  const seen = new Set<string>();
  const titles: TitleSummary[] = [];
  const topTitle = res.top?.type === 'title' ? res.top.title : undefined;
  for (const t of [...(topTitle ? [topTitle] : []), ...res.movies, ...res.shows]) if (!seen.has(t.id)) (seen.add(t.id), titles.push(t));
  const hits: Hit[] = titles.map((t, n) => ({ doc: { id: t.id, kind: t.kind, title: t.title, genres: t.genres, year: t.year, library: t.availability.state === 'ready' || t.availability.state === 'partial', popularity: t.popularity, ref: t }, score: 100 - n * 0.01, fields: ['title'], themes: [] }));
  const page = buildSearchPage({
    query: { ...q, sort: q.sort ?? 'relevance' }, text: res.query, themes: [], libHits: hits.filter((h) => h.doc.library), remoteHits: hits.filter((h) => !h.doc.library),
    people: res.people, upstreamMore: false, isNatural: true,
  });
  if (page.page === 1) {
    page.people = res.people;
    page.genres = res.genres;
    if (res.top) page.top = res.top;
    if (res.interpretation) page.interpretation = res.interpretation;
    if (res.corrected) page.corrected = res.corrected;
  }
  return page;
}

export function docFromSummary(t: TitleSummary, themes?: string[]): SearchDoc {
  return {
    id: t.id, kind: t.kind, title: t.title, ...(t.originalTitle ? { originalTitle: t.originalTitle } : {}), overview: t.overview, genres: t.genres, studios: t.studio ? [t.studio] : [], collection: t.collection, themes,
    year: t.year, library: isOnNas(t), popularity: t.popularity, ref: t,
  };
}

/** the taxonomy as groups of chips plus what is in season at `now` (kids profiles never see themes marked kids:false) */
export function buildThemeList(now: Date, opts: { kids?: boolean } = {}): ThemeList {
  const live = themesInSeason(now, { kids: opts.kids });
  const liveIds = new Set(live.map((t) => t.id));
  const ok = (t: ThemeDef) => !(opts.kids && t.kids === false);
  return {
    groups: GROUP_ORDER.map((g) => ({ id: g, title: GROUP_TITLES[g], themes: THEMES.filter((t) => t.group === g && ok(t)).map((t) => themeChip(t, liveIds.has(t.id))) })).filter((g) => g.themes.length),
    inSeason: live.map((t) => themeChip(t, true)),
  };
}
