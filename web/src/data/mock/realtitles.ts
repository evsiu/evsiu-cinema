// The demo's discovery rows use REAL titles: Netflix's official Top 10 for the week of 2026-10-04 (US chart + the
// global English / non-English lists). Netflix publishes titles and ranks only, so everything else is either left
// out or, for a handful of widely known titles, a hand-assigned year and genres (listed in KNOWN below; anything not
// there gets no year and no genre rather than a guess). Art is a generated placeholder — the title set in Jost on a
// Wright geometric field — never an imitation of the real poster. With a TMDB key (Settings) the demo switches to
// live TMDB data instead.
import type { Candidate } from '../../../../shared/catalog/merge';
import { netflixKey, normTitle, splitSeason } from '../../../../shared/catalog/netflix';
import type { CatalogBackend, DiscoverQuery, OfficialLists } from '../../../../shared/catalog/plan';
import { GENRES } from '../../../../shared/genres';
import type { TitleDetail, TitleKind } from '../../../../shared/types';
import { proc } from '../../art/procedural';
import { NETFLIX_SNAPSHOT as NF } from './netflix-snapshot';

const WEEK_LABEL = 'Oct 4, 2026';

/** Hand-assigned facts for well-known titles only (year, US rating, broad genres). Unknown → left blank (and hidden from Kids). */
const KNOWN: Record<string, { year?: number; cert?: string; genres: string[]; language?: string; anime?: boolean }> = {
  'horton hears a who': { cert: 'G', year: 2008, genres: ['Animation', 'Family', 'Comedy'] },
  'thicket': { cert: 'R', year: 2024, genres: ['Western', 'Thriller'] },
  'whats your number': { cert: 'R', year: 2011, genres: ['Comedy', 'Romance'] },
  'demon slayer kimetsu no yaiba infinity castle i': { cert: 'R', year: 2025, genres: ['Animation', 'Action', 'Fantasy'], language: 'ja', anime: true },
  'top gun maverick': { cert: 'PG-13', year: 2022, genres: ['Action', 'Drama'] },
  'equalizer 3': { cert: 'R', year: 2023, genres: ['Action', 'Thriller', 'Crime'] },
  'minecraft movie': { cert: 'PG', year: 2025, genres: ['Family', 'Comedy', 'Adventure', 'Fantasy'] },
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

const TMDB_GENRE: Record<string, number[]> = {
  Action: [28, 10759], Adventure: [12, 10759], Animation: [16], Comedy: [35], Crime: [80], Drama: [18], Family: [10751, 10762], Fantasy: [14, 10765],
  Thriller: [53], Romance: [10749], Western: [37], Music: [10402], Reality: [10764], Sports: [],
};

export interface RealEntry {
  detail: TitleDetail;
  candidate: Candidate<TitleDetail>;
}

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
  const genreIds = (k?.genres ?? []).flatMap((g) => TMDB_GENRE[g] ?? []);
  const candidate: Candidate<TitleDetail> = {
    key: netflixKey({ title, kind: kind === 'movie' ? 'movie' : 'tv' }),
    kind: kind === 'movie' ? 'movie' : 'tv',
    title,
    hasPoster: true,
    language,
    genreIds: k?.anime ? [...genreIds, 16] : genreIds,
    data: detail,
  };
  return { detail, candidate };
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
  return { all, usFilms, usTv, globalLists };
}

export const REAL = build();
export const REAL_WEEK = NF.week;

const GENRE_IDS_FOR_EVSIU = new Map(GENRES.map((g) => [g.name, g.id]));
export const evsiuGenreId = (name: string) => GENRE_IDS_FOR_EVSIU.get(name);

/** A catalog backend over the snapshot: "discover" filters the real titles by media type and genre, in chart order. */
export class SnapshotBackend implements CatalogBackend<TitleDetail> {
  private ordered(): Candidate<TitleDetail>[] {
    // chart order: US lists first, then the global lists interleaved
    const g = REAL.globalLists;
    const seq = [...REAL.usFilms, ...REAL.usTv];
    for (let i = 0; i < 10; i++) for (const l of [g.filmsEn, g.tvEn, g.filmsNonEn, g.tvNonEn]) if (l[i]) seq.push(l[i]);
    const seen = new Set<string>();
    return seq.filter((e) => !seen.has(e.candidate.key) && seen.add(e.candidate.key)).map((e) => e.candidate);
  }
  async discover(q: DiscoverQuery): Promise<Candidate<TitleDetail>[]> {
    if (q.dateGte || q.keywords) return []; // release dates aren't in Netflix's lists; keyword search needs TMDB
    const genres = q.genres ? q.genres.split('|').map(Number) : null;
    return this.ordered().filter((c) => c.kind === q.kind && (!genres || c.genreIds?.some((g) => genres.includes(g))) && (!q.certLte || c.genreIds?.some((g) => g === 16 || g === 10751 || g === 10762)));
  }
  async trending(): Promise<Candidate<TitleDetail>[]> {
    // Netflix's global English lists are the closest thing to "trending" in a snapshot
    const g = REAL.globalLists;
    const out: Candidate<TitleDetail>[] = [];
    for (let i = 0; i < 10; i++) for (const l of [g.filmsEn, g.tvEn]) if (l[i]) out.push(l[i].candidate);
    return out;
  }
  async netflix(): Promise<OfficialLists<TitleDetail>> {
    const g = REAL.globalLists;
    return { week: REAL_WEEK, films: REAL.usFilms.map((e) => e.candidate), tv: REAL.usTv.map((e) => e.candidate), nonEnglish: [...g.filmsNonEn, ...g.tvNonEn].map((e) => e.candidate) };
  }
}

/** Find a real snapshot entry by display title (for the TMDB matcher when a key is connected). */
export function realByTitle(title: string, kind: 'movie' | 'tv'): RealEntry | undefined {
  return REAL.all.get(netflixKey({ title, kind }));
}
