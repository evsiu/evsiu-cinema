// The demo's discovery rows use REAL titles only:
//  • Netflix's official Top 10 for the week of 2026-10-04 (US chart + the global English / non-English lists).
//    Netflix publishes titles and ranks only, so everything else is left out or, for a handful of widely known chart
//    titles, a hand-assigned year / genres / US rating (KNOWN below; anything not there gets no year and no genre
//    rather than a guess, and is hidden from Kids).
//  • A bundled metadata snapshot of widely known popular titles (popular-snapshot.ts: title, year, type, genres, US
//    certification, runtime) so every category row has correctly categorized titles without a TMDB key.
// Art is a generated placeholder — the title set in Jost on a Wright geometric field — never an imitation of the real
// poster. With a TMDB key (Settings) the demo switches to live TMDB data instead. The fictional titles in catalog.ts
// are the demo's NAS library (placeholders) and never appear in these popularity / category rows.
import type { Candidate } from '../../../../shared/catalog/merge';
import { netflixKey, normTitle, splitSeason } from '../../../../shared/catalog/netflix';
import type { CatalogBackend, DiscoverQuery, OfficialLists } from '../../../../shared/catalog/plan';
import { certLevel } from '../../../../shared/filters';
import { GENRES } from '../../../../shared/genres';
import type { TitleDetail, TitleKind } from '../../../../shared/types';
import { proc } from '../../art/procedural';
import { NETFLIX_SNAPSHOT as NF } from './netflix-snapshot';
import { POPULAR, POPULAR_SNAPSHOT_AS_OF } from './popular-snapshot';
import { COLLECTION_LISTS } from './collections-snapshot';

const WEEK_LABEL = 'Oct 4, 2026';

/** Hand-assigned facts for well-known chart titles only (year, US rating, broad genres). Unknown → left blank (and hidden from Kids). */
const KNOWN: Record<string, { year?: number; cert?: string; genres: string[]; language?: string; anime?: boolean; runtime?: number }> = {
  'horton hears a who': { cert: 'G', year: 2008, genres: ['Animation', 'Family', 'Comedy'], runtime: 86 },
  'thicket': { cert: 'R', year: 2024, genres: ['Western', 'Thriller'] },
  'whats your number': { cert: 'R', year: 2011, genres: ['Comedy', 'Romance'], runtime: 106 },
  'demon slayer kimetsu no yaiba infinity castle i': { cert: 'R', year: 2025, genres: ['Animation', 'Action', 'Fantasy'], language: 'ja', anime: true },
  'top gun maverick': { cert: 'PG-13', year: 2022, genres: ['Action', 'Drama'], runtime: 131 },
  'equalizer 3': { cert: 'R', year: 2023, genres: ['Action', 'Thriller', 'Crime'], runtime: 109 },
  'minecraft movie': { cert: 'PG', year: 2025, genres: ['Family', 'Comedy', 'Adventure', 'Fantasy'], runtime: 101 },
  'kpop demon hunters': { cert: 'PG', year: 2025, genres: ['Animation', 'Fantasy', 'Music', 'Family'] },
  'great british baking show': { genres: ['Reality'] },
  'monster the lizzie borden story': { genres: ['Crime', 'Drama'] },
  'murder in a small town': { genres: ['Crime', 'Drama'] },
  'raw': { genres: ['Sports'] },
  'ms rachel': { cert: 'TV-Y', genres: ['Family'] },
  'danny go': { cert: 'TV-Y', genres: ['Family'] },
  'lego one piece': { genres: ['Animation', 'Family'] },
  'gabbys dollhouse': { cert: 'TV-Y', genres: ['Animation', 'Family'] },
  'gentlemen': { genres: ['Crime', 'Comedy'] },
  'east of eden': { genres: ['Drama'] },
  'different world': { genres: ['Comedy'] },
  'steel ball run jojos bizarre adventure': { genres: ['Animation', 'Action'], language: 'ja', anime: true },
};

/** evsiu genre name → TMDB genre ids, per media type (TV merges Action & Adventure, Sci-Fi & Fantasy, War & Politics). */
const TMDB_MOVIE: Record<string, number[]> = {
  Action: [28], Adventure: [12], Animation: [16], Comedy: [35], Crime: [80], Documentary: [99], Drama: [18], Family: [10751], Fantasy: [14], History: [36],
  Horror: [27], Music: [10402], Mystery: [9648], Romance: [10749], 'Sci-Fi': [878], Thriller: [53], War: [10752], Western: [37],
};
const TMDB_TV: Record<string, number[]> = {
  Action: [10759], Adventure: [10759], Animation: [16], Comedy: [35], Crime: [80], Documentary: [99], Drama: [18], Family: [10751], Fantasy: [10765], 'Sci-Fi': [10765],
  Mystery: [9648], War: [10768], History: [10768], Western: [37], Reality: [10764],
};
const tmdbGenres = (kind: TitleKind, names: string[], kids = false): number[] => {
  const map = kind === 'movie' ? TMDB_MOVIE : TMDB_TV;
  const ids = [...new Set(names.flatMap((g) => map[g] ?? []))];
  return kids ? [...ids, 10762] : ids;
};

export interface RealEntry {
  detail: TitleDetail;
  candidate: Candidate<TitleDetail>;
  /** Japanese animation (the Anime row's keyword) */
  anime: boolean;
  /** on Netflix: on its official chart, or a Netflix original */
  netflix: boolean;
}

/** Ids of real (non-placeholder) titles in the demo: the Netflix chart (`nf-`) and the popular snapshot (`pop-`). */
export const isRealTitleId = (id: string) => id.startsWith('nf-') || id.startsWith('pop-');

const slug = (s: string) => normTitle(s).replace(/ /g, '-').slice(0, 48);

function entry(rawTitle: string, kind: TitleKind, how: string, season?: string, english = true): RealEntry {
  const { title, season: folded } = splitSeason(rawTitle);
  const k = KNOWN[normTitle(title)];
  const id = `nf-${kind === 'movie' ? 'm' : 's'}-${slug(title)}`;
  const s = season ?? folded;
  const language = k?.language ?? (english ? 'en' : 'xx');
  const detail: TitleDetail = {
    id,
    kind,
    title,
    year: k?.year ?? 0,
    genres: k?.genres ?? [],
    cert: k?.cert,
    runtimeMin: k?.runtime,
    overview: `${how}${s && s !== 'N/A' ? ` (${s})` : ''}`,
    poster: proc(id, title, 'poster'),
    backdrop: proc(id, title, 'backdrop'),
    availability: { state: 'ondemand', etaSec: 60, tier: 'usenet' },
    language,
    providers: ['netflix'],
    cast: [],
    crew: [],
    audioLanguages: [language === 'en' ? 'English' : 'Original language'],
    subtitleLanguages: ['English'],
    extras: [],
    tagline: s && s !== 'N/A' ? s : undefined,
  };
  const genreIds = tmdbGenres(kind, k?.genres ?? [], k?.cert === 'TV-Y' || k?.cert === 'TV-Y7');
  const candidate: Candidate<TitleDetail> = {
    key: netflixKey({ title, kind: kind === 'movie' ? 'movie' : 'tv' }),
    kind: kind === 'movie' ? 'movie' : 'tv',
    title,
    hasPoster: true,
    language,
    genreIds: k?.anime ? [...new Set([...genreIds, 16])] : genreIds,
    cert: k?.cert,
    data: detail,
  };
  return { detail, candidate, anime: !!k?.anime, netflix: true };
}

/** A title from the popular-titles snapshot. */
function popularEntry(row: (typeof POPULAR)[number]): RealEntry {
  const [k, title, year, cert, runtime, genreStr, language, flagStr = ''] = row;
  const kind: TitleKind = k === 'm' ? 'movie' : 'show';
  const flags = new Set(flagStr.split(/\s+/).filter(Boolean));
  const genres = genreStr.split('|');
  const id = `pop-${k}-${slug(title)}-${year}`;
  const detail: TitleDetail = {
    id,
    kind,
    title,
    year,
    genres: flags.has('kids') && !genres.includes('Family') ? [...genres, 'Family'] : genres,
    cert: cert || undefined,
    runtimeMin: runtime || undefined,
    overview: `${kind === 'movie' ? 'Film' : 'Series'}, ${year}${flags.has('nf') ? ' · a Netflix original' : ''}. Title facts from the demo's bundled snapshot of popular titles — connect TMDB in Settings for the synopsis, cast and artwork.`,
    poster: proc(id, title, 'poster'),
    backdrop: proc(id, title, 'backdrop'),
    availability: { state: 'ondemand', etaSec: 60, tier: 'usenet' },
    language,
    providers: flags.has('nf') ? ['netflix'] : undefined,
    cast: [],
    crew: [],
    audioLanguages: [language === 'en' ? 'English' : 'Original language'],
    subtitleLanguages: ['English'],
    extras: [],
  };
  const ids = tmdbGenres(kind, genres, flags.has('kids'));
  const candidate: Candidate<TitleDetail> = {
    key: `p:${kind === 'movie' ? 'movie' : 'tv'}:${normTitle(title)}:${year}`,
    kind: kind === 'movie' ? 'movie' : 'tv',
    title,
    date: `${year}-01-01`,
    hasPoster: true,
    language,
    genreIds: flags.has('anime') && !ids.includes(16) ? [...ids, 16] : ids,
    cert: cert || undefined,
    data: detail,
  };
  return { detail, candidate, anime: flags.has('anime'), netflix: flags.has('nf') };
}

function build() {
  const all = new Map<string, RealEntry>();
  const add = (e: RealEntry) => {
    const prev = all.get(e.candidate.key);
    if (prev) {
      // the same title on several charts: one record, every chart listed
      prev.detail.overview += `; ${e.detail.overview.replace(/^No\./, 'no.')}`;
      return prev;
    }
    all.set(e.candidate.key, e);
    return e;
  };
  const ranked = (e: RealEntry, rank: number) => ((e.detail.official ??= { netflix: rank }), e);
  const usFilms = NF.us.films.map((t, i) => ranked(add(entry(t, 'movie', `No. ${i + 1} in Netflix's US Top 10 films for the week of ${WEEK_LABEL}`)), i + 1));
  const usTv = NF.us.tv.map(([t, s], i) => ranked(add(entry(t, 'show', `No. ${i + 1} in Netflix's US Top 10 shows for the week of ${WEEK_LABEL}`, s)), i + 1));
  const g = NF.global;
  const globalLists = {
    filmsEn: g.films_en.map((t, i) => add(entry(t, 'movie', `No. ${i + 1} in Netflix's global Top 10 English films, week of ${WEEK_LABEL}`))),
    filmsNonEn: g.films_non_en.map((t, i) => add(entry(t, 'movie', `No. ${i + 1} in Netflix's global Top 10 non-English films, week of ${WEEK_LABEL}`, undefined, false))),
    tvEn: g.tv_en.map((t, i) => add(entry(t, 'show', `No. ${i + 1} in Netflix's global Top 10 English shows, week of ${WEEK_LABEL}`))),
    tvNonEn: g.tv_non_en.map((t, i) => add(entry(t, 'show', `No. ${i + 1} in Netflix's global Top 10 non-English shows, week of ${WEEK_LABEL}`, undefined, false))),
  };
  for (const e of all.values()) e.detail.overview += '. Netflix publishes titles and ranks only — connect TMDB in Settings for the synopsis, cast and artwork.';
  // the popular-titles snapshot (a title already on a chart keeps its chart record)
  const charted = new Set([...all.values()].map((e) => netflixKey({ title: e.detail.title, kind: e.candidate.kind })));
  const popular: RealEntry[] = [];
  for (const row of POPULAR) {
    const e = popularEntry(row);
    if (charted.has(netflixKey({ title: e.detail.title, kind: e.candidate.kind })) && !e.detail.year) continue;
    if (all.has(e.candidate.key)) continue;
    all.set(e.candidate.key, e);
    popular.push(e);
  }
  // the curated collections' titles (collections-snapshot.ts): in the catalog (title pages, search), but not in the
  // category / popularity lists above — those keep exactly the rows they had
  const collections = new Map<string, RealEntry[]>();
  for (const [id, rows] of Object.entries(COLLECTION_LISTS)) {
    collections.set(id, rows.map((row) => {
      const e = popularEntry(row);
      const prev = all.get(e.candidate.key);
      if (prev) return prev;
      all.set(e.candidate.key, e);
      return e;
    }));
  }
  return { all, usFilms, usTv, globalLists, popular, collections };
}

export const REAL = build();
export const REAL_WEEK = NF.week;

const GENRE_IDS_FOR_EVSIU = new Map(GENRES.map((g) => [g.name, g.id]));
export const evsiuGenreId = (name: string) => GENRE_IDS_FOR_EVSIU.get(name);

const PAGE = 20;
const ANIME_KEYWORD = '210024';

/**
 * A catalog backend over the snapshot. `scope: 'all'` (Home, Movies, TV Shows): category queries see every real title;
 * `scope: 'netflix'` (the Netflix service page): only titles that are on Netflix (its chart + Netflix originals).
 * A query without a genre or keyword is a service-popularity query and is always Netflix-only — the demo has no other
 * service's data. Results come in chart order, then the popular snapshot's order, 20 per page.
 */
export class SnapshotBackend implements CatalogBackend<TitleDetail> {
  readonly trendingLabel = { title: 'Trending on Netflix Worldwide', note: `Netflix global Top 10 · English films & shows · week of ${WEEK_LABEL}` };
  readonly popularityNote = 'Ranked by popularity · Netflix chart + Netflix originals (bundled snapshot)';
  constructor(private scope: 'all' | 'netflix' = 'all') {}
  private ordered(): RealEntry[] {
    // chart order: US lists first, then the global lists interleaved, then the popular snapshot
    const g = REAL.globalLists;
    const seq = [...REAL.usFilms, ...REAL.usTv];
    for (let i = 0; i < 10; i++) for (const l of [g.filmsEn, g.tvEn, g.filmsNonEn, g.tvNonEn]) if (l[i]) seq.push(l[i]);
    seq.push(...REAL.popular);
    const seen = new Set<string>();
    return seq.filter((e) => !seen.has(e.candidate.key) && seen.add(e.candidate.key));
  }
  async discover(q: DiscoverQuery): Promise<Candidate<TitleDetail>[]> {
    if (q.dateGte) return []; // no release dates this month in a bundled snapshot
    const genres = q.genres ? q.genres.split('|').map(Number) : null;
    const netflixOnly = this.scope === 'netflix' || (!genres && !q.keywords);
    const ceiling = q.certLte ? certLevel(q.certLte) : undefined;
    const hits = this.ordered().filter((e) => {
      const c = e.candidate;
      if (c.kind !== q.kind) return false;
      if (netflixOnly && !e.netflix) return false;
      if (genres && !c.genreIds?.some((g) => genres.includes(g))) return false;
      if (q.keywords && (q.keywords !== ANIME_KEYWORD || !e.anime)) return false;
      // kids: like TMDB's certification.lte, a title without a US certification never matches
      if (ceiling !== undefined && (!c.cert || certLevel(c.cert) > ceiling)) return false;
      return true;
    });
    const page = Math.max(1, q.page ?? 1);
    return hits.slice((page - 1) * PAGE, page * PAGE).map((e) => e.candidate);
  }
  /** a curated collection's titles (collections-snapshot.ts); null when the snapshot has none */
  async curated(id: string): Promise<Candidate<TitleDetail>[] | null> {
    const list = REAL.collections.get(id);
    return list?.length ? list.map((e) => e.candidate) : null;
  }
  async trending(): Promise<Candidate<TitleDetail>[]> {
    // Netflix's global English lists are the closest thing to "trending" in a snapshot (labelled as such: trendingLabel)
    const g = REAL.globalLists;
    const out: Candidate<TitleDetail>[] = [];
    for (let i = 0; i < 10; i++) for (const l of [g.filmsEn, g.tvEn]) if (l[i]) out.push(l[i].candidate);
    return out;
  }
  async netflix(): Promise<OfficialLists<TitleDetail>> {
    const g = REAL.globalLists;
    return {
      week: REAL_WEEK,
      films: REAL.usFilms.map((e, i) => ({ ...e.candidate, chartRank: i + 1 })),
      tv: REAL.usTv.map((e, i) => ({ ...e.candidate, chartRank: i + 1 })),
      nonEnglish: [...g.filmsNonEn, ...g.tvNonEn].map((e) => e.candidate),
    };
  }
}

export const POPULAR_AS_OF = POPULAR_SNAPSHOT_AS_OF;

/** Find a real snapshot entry by display title (for the TMDB matcher when a key is connected). */
export function realByTitle(title: string, kind: 'movie' | 'tv'): RealEntry | undefined {
  return REAL.all.get(netflixKey({ title, kind }));
}
