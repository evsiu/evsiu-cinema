// Synthetic Christmas catalog for the search-coverage tests (fictional titles only).
//  · TMDB side (what Seerr's /search and /discover answer): 60 films + 20 series that are about Christmas, in four kinds of match:
//      0-29   "Christmas" in the title            30-39  Xmas / Santa / Noel / Yuletide in the title
//      40-49  only the overview says Christmas   50-59  only the TMDB keyword "christmas" (id 207317) says so
//  · Jellyfin side (the library): a subset of those plus 200 unrelated fillers; some Christmas items carry it only in Tags / Overview / Genres.
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';

export const CHRISTMAS_KEYWORD_ID = 207317;
const FILM0 = 710000;
const SHOW0 = 720000;

const TITLE_A = ['Christmas Crossing', 'A Christmas Detour', 'Christmas at Maple Hollow', 'Mistletoe Lane', 'The Christmas Ledger', 'Christmas in Larkspur', 'Last Christmas Train', 'Christmas Wishes for Ada', 'Big City Christmas', 'The Christmas Inheritance'];
const TITLE_B = ['Xmas Eve Express', 'Santa Swap', 'Noel Nights', 'Yuletide Rescue', 'Santa vs. the Snowplow', 'Xmas Heist'];
const NEUTRAL = ['Snow Day Reunion', 'The Gingerbread Pact', 'Home for the Holidays Again', 'Winter Lights', 'The Last Homecoming', 'A Quiet December', 'Frostbite Falls', 'Reindeer Road', 'Candle in the Window', 'The Long Night Before'];

export function filmTitle(i: number): string {
  if (i < 30) return `${TITLE_A[i % TITLE_A.length]}${i >= 10 ? ` ${Math.floor(i / 10) + 1}` : ''}`;
  if (i < 40) return `${TITLE_B[i % TITLE_B.length]} ${i}`;
  return `${NEUTRAL[i % NEUTRAL.length]} ${i}`;
}
export const showTitle = (i: number): string => (i < 10 ? `Christmas Town ${i + 1}` : `Midwinter Tales ${i + 1}`);
const overviewFor = (i: number): string => (i >= 40 && i < 50 ? 'A family gathers at Christmas and old secrets come out.' : i >= 50 ? 'Neighbours learn what a season of giving means.' : i >= 30 ? 'A holiday comedy about a mix-up in the weeks before December 25.' : 'A warm story set during the holidays.');

export const seerrFilm = (i: number, inLibrary = false) => ({
  id: FILM0 + i, mediaType: 'movie', title: filmTitle(i), originalTitle: filmTitle(i), releaseDate: `${2000 + (i % 25)}-11-${10 + (i % 15)}`, overview: overviewFor(i),
  posterPath: `/xm${i}.jpg`, backdropPath: `/xmb${i}.jpg`, genreIds: [35, 10751], popularity: 300 - i, voteAverage: 6.2 + (i % 20) / 10, voteCount: 500, originalLanguage: 'en', adult: false, video: false,
  ...(inLibrary ? { mediaInfo: { id: 7000 + i, tmdbId: FILM0 + i, status: 5, mediaType: 'movie', jellyfinMediaId: jfFilmId(i), requests: [], downloadStatus: [] } } : {}),
});
export const seerrShow = (i: number, inLibrary = false) => ({
  id: SHOW0 + i, mediaType: 'tv', name: showTitle(i), originalName: showTitle(i), firstAirDate: `${2005 + i}-12-01`, overview: 'A winter holiday series.', posterPath: `/xs${i}.jpg`, backdropPath: `/xsb${i}.jpg`,
  genreIds: [18], popularity: 200 - i, voteAverage: 7.1, voteCount: 300, originalLanguage: 'en', originCountry: ['US'],
  ...(inLibrary ? { mediaInfo: { id: 8000 + i, tmdbId: SHOW0 + i, status: 5, mediaType: 'tv', jellyfinMediaId: jfShowId(i), requests: [], downloadStatus: [] } } : {}),
});
const hex = (n: number): string => n.toString(16).padStart(4, '0');
export const jfFilmId = (i: number): string => `bbbbbbbbbbbbccccddddeeeeeeee${hex(i).padStart(4, '0')}`;
export const jfShowId = (i: number): string => `bbbbbbbbbbbbccccddddeeee0000${hex(i).padStart(4, '0')}`;
const jfFillerId = (i: number): string => `ffffffffbbbbccccddddeeee${hex(i).padStart(8, '0')}`;

/** which Christmas films / shows the library owns */
export const LIB_FILMS = [...Array.from({ length: 12 }, (_, i) => i), ...[30, 31, 32, 33, 34, 35], ...[40, 41, 42, 43, 44, 45], 50, 51, 52, 53];
export const LIB_SHOWS = [0, 1, 2, 3, 4, 5, 10, 11];

const base = (id: string, name: string, type: 'Movie' | 'Series', tmdb: number, extra: Partial<BaseItemDto> = {}): BaseItemDto => ({
  Id: id, Name: name, SortName: name.toLowerCase(), Type: type, ProductionYear: 2010, OfficialRating: 'PG', Overview: 'A film.', Genres: ['Drama'], CommunityRating: 7, ProviderIds: { Tmdb: String(tmdb) },
  ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'], DateCreated: '2026-10-01T10:00:00Z', ...extra,
});

export function libraryItems(): BaseItemDto[] {
  const out: BaseItemDto[] = [];
  for (const i of LIB_FILMS) {
    out.push(base(jfFilmId(i), filmTitle(i), 'Movie', FILM0 + i, {
      Overview: overviewFor(i), ProductionYear: 2000 + (i % 25), Genres: i >= 50 ? ['Comedy', 'Family'] : ['Comedy'],
      // 50-53: nothing but a Tag says Christmas (the library's own metadata, no TMDB needed)
      Tags: i >= 50 ? ['Christmas'] : [], DateCreated: `2026-0${1 + (i % 9)}-15T10:00:00Z`,
    }));
  }
  for (const i of LIB_SHOWS) out.push(base(jfShowId(i), showTitle(i), 'Series', SHOW0 + i, { Overview: 'A winter holiday series.', Genres: ['Drama'], ProductionYear: 2005 + i }));
  // two library items that only the Genres field marks as holiday ("Holiday" genre is a Jellyfin genre in many libraries)
  out.push(base(jfFillerId(9001), 'Gift Wrapped', 'Movie', 790001, { Genres: ['Holiday', 'Romance'], Overview: 'Two rivals.' }));
  out.push(base(jfFillerId(9002), 'Silent Sleigh', 'Movie', 790002, { Genres: ['Holiday'], Overview: 'A sleigh. A secret.' }));
  const WORDS = ['Harbor', 'Midnight', 'Orchard', 'Signal', 'Paper', 'Glass', 'River', 'Atlas', 'Ember', 'Copper', 'Garden', 'Summit', 'Cinder', 'Meadow', 'Tide', 'Quarry'];
  for (let n = 0; n < 200; n++) out.push(base(jfFillerId(n), `${WORDS[n % WORDS.length]} ${WORDS[(n * 7 + 3) % WORDS.length]} ${n}`, n % 5 === 0 ? 'Series' : 'Movie', 780000 + n, { Overview: 'Nothing seasonal here.', Genres: [n % 2 ? 'Action' : 'Thriller'], ProductionYear: 1980 + (n % 45) }));
  return out;
}

/** Seerr GET /search?query=christmas: 20 results a page, relevance order, films / series / people mixed like TMDB's multi-search */
export function seerrSearch(query: string, page: number): unknown {
  if (!/christ|xmas|santa/i.test(query)) return { page: 1, totalPages: 1, totalResults: 0, results: [] };
  const mixed: unknown[] = [];
  let f = 0;
  let s = 0;
  const libF = new Set(LIB_FILMS);
  const libS = new Set(LIB_SHOWS);
  // 100 results: a person after every 9th entry, one series in three, the rest films (title matches first, then the rest)
  const titleMatches = Array.from({ length: 40 }, (_, i) => i);
  for (let n = 0; n < 100; n++) {
    if (n % 10 === 9) mixed.push({ id: 800100 + n, mediaType: 'person', name: `Christopher Noel ${n}`, profilePath: '/p.jpg', knownForDepartment: 'Acting', knownFor: [] });
    else if (n % 3 === 2 && s < 20) mixed.push(seerrShow(s, libS.has(s++ - 0)));
    else if (f < titleMatches.length) mixed.push(seerrFilm(f, libF.has(f++)));
  }
  const results = mixed.slice((page - 1) * 20, page * 20);
  return { page, totalPages: 5, totalResults: 100, results };
}

/** Seerr GET /discover/{movies,tv}?keywords=207317: the keyword's whole catalogue, 20 a page */
export function seerrDiscover(kind: 'movie' | 'tv', q: Record<string, string>): unknown {
  const page = Number(q.page ?? 1);
  const all = kind === 'movie' ? Array.from({ length: 60 }, (_, i) => seerrFilm(i, LIB_FILMS.includes(i))) : Array.from({ length: 20 }, (_, i) => seerrShow(i, LIB_SHOWS.includes(i)));
  return { page, totalPages: Math.ceil(all.length / 20), totalResults: all.length, results: all.slice((page - 1) * 20, page * 20) };
}
