// Collections: curated, data-driven rows beyond the broad genre categories — micro-genres ("Heist", "Mind-Bending
// Sci-Fi"), moods, occasions, acclaim, eras, franchise and studio hubs, and seasonal programming that is only live in
// its window (Halloween, Christmas, Valentine's …). The research behind the list is in COLLECTIONS.md.
//
// Every collection is DATA: a TMDB discover recipe (genres, keyword NAMES, company NAMES, runtime, vote floors,
// release windows, original language), a curated title list (resolved by title + year through search), or a seed
// title whose TMDB collection / TV network is read at runtime. Keyword, company, collection and network ids are never
// hard-coded: TMDB renumbers and merges them, so they are resolved BY NAME through Seerr (/search/keyword,
// /search/company, a seed title's detail) and cached. A recipe whose keyword / company / seed doesn't resolve is hidden
// (fail closed) instead of showing a plain genre list under a specific title.
//
// Pure and dependency-free (shared by the BFF, the demo and tests).
import type { MediaKind } from './merge';
import { dayNum, eventSpans, fromDayNum, type EventId } from './season-calendar';
import { companiesOf, entityById } from './owners';

export type CollectionGroup = 'seasonal' | 'genres' | 'moods' | 'occasions' | 'acclaim' | 'eras' | 'franchises' | 'studios';

export const GROUPS: { id: CollectionGroup; title: string; blurb: string }[] = [
  { id: 'seasonal', title: 'In Season', blurb: 'Holidays and the time of year — only while they’re on' },
  { id: 'genres', title: 'Genres', blurb: 'Micro-genres, sub-genres and world cinema' },
  { id: 'moods', title: 'Moods', blurb: 'However you feel tonight' },
  { id: 'occasions', title: 'Occasions', blurb: 'Date night, family night, one sitting' },
  { id: 'acclaim', title: 'Acclaim', blurb: 'Winners, festival favourites, cult classics, hidden gems' },
  { id: 'eras', title: 'Eras', blurb: 'Decade by decade' },
  { id: 'franchises', title: 'Franchises', blurb: 'Universes and sagas, in order' },
  { id: 'studios', title: 'Studios', blurb: 'The houses with a signature' },
];

/** Decoration themes (row-header ornament + accent colour); see web/src/styles/seasonal.css. */
export type SeasonTheme =
  | 'halloween' | 'harvest' | 'christmas' | 'newyear' | 'valentine' | 'heritage' | 'awards' | 'spring' | 'pride' | 'summer' | 'school'
  | 'patriotic' | 'lunar' | 'lights' | 'diya' | 'seder' | 'crescent' | 'sports' | 'winter' | 'family' | 'earth' | 'autumn' | 'blossom' | 'ocean' | 'blackfriday'
  | 'muertos' | 'shamrock' | 'galaxy' | 'koinobori';

/** One media kind's part of a discover recipe. */
export interface KindQuery {
  /** TMDB genre ids as TMDB's with_genres: `|` = OR, `,` = AND */
  genres?: string;
  /** keep only titles carrying one of these TMDB genre ids (checked on results; trending / curated lists too) */
  requireGenres?: number[];
  /** drop titles carrying any of these (Seerr's discover has no without_genres) */
  excludeGenres?: number[];
}

/** A title the source is anchored to: its TMDB collection (film sagas) or its TV network is read from its detail. */
export interface Seed {
  kind: MediaKind;
  title: string;
  year: number;
  take: 'collection' | 'network';
  /** take every network of the series whose NAME matches this pattern (a brand with several channels: BBC One / Two / Three / Four), not only the first */
  match?: string;
}

/** [kind, title, year, tmdbId?]: the optional TMDB id pins a title the name search cannot tell apart (it is fetched by id, never searched) */
export type TitleRef = readonly [kind: 'm' | 's', title: string, year: number, tmdbId?: number];

/** the awards a collection can list */
export type AwardId = 'best-picture' | 'palme-dor';

export interface CollectionSource {
  /** offered for films (with this part of the recipe); absent = not for films */
  movie?: KindQuery;
  /** offered for series */
  tv?: KindQuery;
  /** keyword NAMES, OR-ed: every one TMDB has counts (a name it has dropped is skipped). */
  keywords?: string[];
  excludeKeywords?: string[];
  /** company NAMES, or `#id` where a name is ambiguous; `a|b` aliases: the first that resolves wins. Series by company need TMDB's own discover (Seerr's filters films only) */
  companies?: string[];
  /**
   * a studio from the ownership catalog (shared/catalog/owners.ts): its TMDB companies AND those of everything it owns on
   * the day the row is built (Warner Bros. = Warner + New Line + Castle Rock …), films and series. Studio rows use this,
   * never a hand-typed company list, so a merger or sale is one dated line in owners.ts.
   */
  owner?: string;
  /** TMDB watch-provider ids in the region, for a big streaming service the server added on its own (tile-scout.ts) */
  providers?: number[];
  seeds?: Seed[];
  /** a curated list, resolved by exact title + year through search. With `keywords` beside it, what TMDB tags for them follows the list, so it keeps growing */
  titles?: readonly TitleRef[];
  /** every winner of an award, newest first (Wikidata, server/src/catalog/awards.ts) */
  award?: AwardId;
  /** original languages (ISO 639-1), one discover list each; results must match */
  languages?: string[];
  runtime?: { gte?: number; lte?: number };
  voteAverageGte?: number;
  /** the highest US film rating that suits the shelf (no R-rated film among cozy ones). TMDB can ask this for films only: series go by genre */
  filmCert?: 'PG' | 'PG-13';
  /** vote-count floor per kind (default FLOORS) and an optional ceiling (hidden gems) */
  votes?: { movie?: number; tv?: number; lte?: number };
  /** release / first-air window (ISO dates) */
  released?: { gte?: string; lte?: string };
  /** released in these months of any year, inclusive (summer blockbusters: May to August) */
  months?: readonly [from: number, to: number];
  sortBy?: 'popularity.desc' | 'vote_average.desc' | 'vote_count.desc';
  /** franchise rows read in release order */
  order?: 'release';
}

/** An annual window in America/Phoenix, inclusive, as MM-DD; `from` > `to` wraps the new year. */
export interface FixedWindow {
  from: string;
  to: string;
}
/** A window around a holiday that moves every year (season-calendar.ts): `before` days ahead of it, `after` days past its last day. */
export interface EventWindow {
  event: EventId;
  before: number;
  after: number;
}
export type Window = FixedWindow | EventWindow;
export const isEventWindow = (w: Window): w is EventWindow => 'event' in w;

export interface CollectionDef {
  id: string;
  title: string;
  subtitle: string;
  group: CollectionGroup;
  source: CollectionSource;
  /** offered on a kids profile (the profile's certification ceiling still applies to every title) */
  kids?: boolean;
  /** only live in this window (seasonal programming) */
  window?: Window;
  /**
   * the occasion's own day(s) inside a fixed window, when they differ from it (Christmas is the 25th; its collections run 25 Nov-31 Dec):
   * the card counts down to this and leaves once it has passed. Default: an event window's event, a fixed window's whole span.
   */
  day?: FixedWindow;
  /** decoration theme (seasonal rows and hub tiles) */
  theme?: SeasonTheme;
  /** the season tile's name while this is live (default: the theme's own name) — a theme can serve several occasions */
  label?: string;
  /** a season-wide collection (the Fall / Winter / Spring / Summer card); everything else with a window is a holiday or observance with a card of its own */
  season?: 'fall' | 'winter' | 'spring' | 'summer';
  /** which season leads the tile / backdrop when several are live (default: by how short and specific its window is) */
  priority?: number;
}

const COLLECTIONS_TZ = 'America/Phoenix';

const M = (genres?: string, extra: Omit<KindQuery, 'genres'> = {}): KindQuery => ({ ...(genres ? { genres } : {}), ...extra });
const BOTH = (movie?: string, tv?: string) => ({ movie: M(movie), tv: M(tv) });

// TMDB genre ids — films: 28 Action, 12 Adventure, 16 Animation, 35 Comedy, 80 Crime, 99 Documentary, 18 Drama,
// 10751 Family, 14 Fantasy, 36 History, 27 Horror, 10402 Music, 9648 Mystery, 10749 Romance, 878 Sci-Fi, 53 Thriller,
// 10752 War, 37 Western. Series: 10759 Action & Adventure, 16, 35, 80, 99, 18, 10751, 10762 Kids, 9648, 10764 Reality,
// 10765 Sci-Fi & Fantasy, 10768 War & Politics, 37.
const KIDS_TV = '10751|10762|16';
/** Christmas as TMDB tags it (Dec 2026 check of 92 well-known Christmas films: "christmas" alone missed Die Hard, Carry-On, Falling for
 * Christmas...; these narrower tags catch them). Never the generic "holiday" tag: that is Coco, Groundhog Day and Thanksgiving too. */
export const XMAS: string[] = ['christmas', 'santa claus', 'christmas eve', 'christmas party', 'christmas spirit', 'christmas tree', 'xmas', 'saving christmas', 'christmas romance', 'christmas music'];
/** series about Christmas are comedies, animation or family shows; one Christmas scene gets a crime drama the tag too (Coyote) */
const FESTIVE_TV = '35|16|10751|10762';
const PRIDE = ['gay theme', 'gay relationship', 'gay romance', 'lesbian relationship', 'transgender', 'coming out', 'lgbt teen', 'sapphic', 'gay rights', 'lgbt rights'];
/** talk shows and news */
const TALK_NEWS = [10767, 10763];
/** a comedy TMDB tags so is no comfort */
const SOUR = ['dark comedy', 'black comedy', 'satire', 'suicide', 'pedophilia'];
/** horror, thriller, crime */
const DARK = [27, 53, 80];


const NEON_HITS: readonly TitleRef[] = [
  ['m', 'Anora', 2024], ['m', 'Parasite', 2019], ['m', 'Longlegs', 2024], ['m', 'Anatomy of a Fall', 2023], ['m', 'Triangle of Sadness', 2022], ['m', 'Titane', 2021],
  ['m', 'Portrait of a Lady on Fire', 2019], ['m', 'I, Tonya', 2017], ['m', 'Spencer', 2021], ['m', 'Pig', 2021], ['m', 'Flee', 2021], ['m', 'Memoria', 2021],
  ['m', 'The Monkey', 2025], ['m', 'Immaculate', 2024], ['m', 'Infinity Pool', 2023], ['m', 'Crimes of the Future', 2022], ['m', 'Palm Springs', 2020],
  ['m', 'Three Identical Strangers', 2018], ['m', 'Border', 2018], ['m', 'Colossal', 2016], ['m', 'Ingrid Goes West', 2017], ['m', 'Cuckoo', 2024],
];

/** midnight movies and word-of-mouth favourites (TMDB's "cult film" keyword is only on a handful of titles, so this is a hand-picked list) */
const CULT_CLASSICS: readonly TitleRef[] = [
  ['m', 'The Rocky Horror Picture Show', 1975], ['m', 'The Big Lebowski', 1998], ['m', 'Donnie Darko', 2001], ['m', 'Fight Club', 1999], ['m', 'Office Space', 1999],
  ['m', 'Heathers', 1988], ['m', 'Repo Man', 1984], ['m', 'Blade Runner', 1982], ['m', 'The Evil Dead', 1981], ['m', 'Evil Dead II', 1987],
  ['m', 'Clerks', 1994], ['m', 'Napoleon Dynamite', 2004], ['m', 'Withnail & I', 1987], ['m', 'Eraserhead', 1977], ['m', 'Re-Animator', 1985],
  ['m', 'They Live', 1988], ['m', 'Escape from New York', 1981], ['m', 'Big Trouble in Little China', 1986], ['m', 'The Warriors', 1979],
  ['m', 'Harold and Maude', 1971], ['m', 'A Clockwork Orange', 1971], ['m', 'Monty Python and the Holy Grail', 1975], ['m', 'Rushmore', 1998],
  ['m', 'Pee-wee\u2019s Big Adventure', 1985], ['m', 'Dazed and Confused', 1993], ['m', 'Primer', 2004], ['m', 'Videodrome', 1983], ['m', 'Brazil', 1985],
  ['m', 'Hot Rod', 2007], ['m', 'Wet Hot American Summer', 2001], ['m', 'Boogie Nights', 1997], ['m', 'Natural Born Killers', 1994],
];

const decade = (id: string, title: string, from: number, to: number): CollectionDef => ({
  id, title, subtitle: `The most-watched films and series of ${from}–${to}`, group: 'eras',
  source: { ...BOTH(), released: { gte: `${from}-01-01`, lte: `${to}-12-31` }, votes: { movie: 1500, tv: 300 } },
});

// ---- curated seasonal lists (title as TMDB spells it + first-release year): hand-picked so every holiday page is on-theme ----
const T_LUNAR_NEW_YEAR: readonly TitleRef[] = [['m', 'Crouching Tiger, Hidden Dragon', 2000], ['m', 'Hero', 2002], ['m', 'House of Flying Daggers', 2004], ['m', 'The Farewell', 2019], ['m', 'Kung Fu Panda', 2008], ['m', 'Mulan', 1998], ['m', 'Turning Red', 2022], ['m', 'Shang-Chi and the Legend of the Ten Rings', 2021], ['m', 'Crazy Rich Asians', 2018], ['m', 'Everything Everywhere All at Once', 2022], ['m', 'Ip Man', 2008], ['m', 'Eat Drink Man Woman', 1994], ['m', 'The Wedding Banquet', 1993], ['m', 'Train to Busan', 2016], ['m', 'Parasite', 2019], ['m', 'Minari', 2020], ['m', 'Kung Fu Hustle', 2004], ['m', 'Raya and the Last Dragon', 2021], ['m', 'Past Lives', 2023], ['s', 'Pachinko', 2022], ['s', 'Squid Game', 2021], ['s', 'Beef', 2023]];
const T_ANTI_VALENTINES: readonly TitleRef[] = [['m', 'Eternal Sunshine of the Spotless Mind', 2004], ['m', '(500) Days of Summer', 2009], ['m', 'Marriage Story', 2019], ['m', 'Blue Valentine', 2010], ['m', 'Gone Girl', 2014], ['m', 'The War of the Roses', 1989], ['m', 'Revolutionary Road', 2008], ['m', 'Her', 2013], ['m', 'Scott Pilgrim vs. the World', 2010], ['m', 'Bridesmaids', 2011], ['m', 'How to Be Single', 2016], ['m', "He's Just Not That Into You", 2009], ['m', 'Forgetting Sarah Marshall', 2008], ['m', 'The Break-Up', 2006], ['m', 'Someone Great', 2019], ['m', 'Palm Springs', 2020], ['m', 'Waiting to Exhale', 1995], ['m', 'Obvious Child', 2014], ['s', 'Fleabag', 2016]];
const T_ST_PATRICKS: readonly TitleRef[] = [['m', 'The Quiet Man', 1952], ['m', 'Brooklyn', 2015], ['m', 'The Banshees of Inisherin', 2022], ['m', 'In Bruges', 2008], ['m', 'Once', 2007], ['m', 'The Commitments', 1991], ['m', 'Song of the Sea', 2014], ['m', 'Wolfwalkers', 2020], ['m', 'The Secret of Kells', 2009], ['m', 'Waking Ned', 1998], ['m', 'Michael Collins', 1996], ['m', 'In the Name of the Father', 1993], ['m', 'Sing Street', 2016], ['m', 'The Guard', 2011], ['m', 'Belfast', 2021], ['m', 'Calvary', 2014], ['m', "Darby O'Gill and the Little People", 1959], ['m', 'Far and Away', 1992], ['m', 'Philomena', 2013], ['s', 'Derry Girls', 2018], ['s', 'Normal People', 2020]];
const T_RAMADAN: readonly TitleRef[] = [['m', 'The Message', 1976], ['m', 'Lion of the Desert', 1981], ['m', 'Mogul Mowgli', 2020], ['m', "Ali's Wedding", 2017], ['m', 'The Big Sick', 2017], ['m', 'Hala', 2019], ['s', 'Ms. Marvel', 2022], ['s', 'Ramy', 2019], ['s', 'Little Mosque on the Prairie', 2007], ['s', 'Diriliş: Ertuğrul', 2014], ['s', 'Kuruluş: Osman', 2019], ['s', 'Rise of Empires: Ottoman', 2020]];
const T_PASSOVER: readonly TitleRef[] = [['m', 'The Prince of Egypt', 1998], ['m', 'The Ten Commandments', 1956], ['m', 'Exodus: Gods and Kings', 2014], ['m', 'Fiddler on the Roof', 1971], ['m', 'Yentl', 1983], ['m', 'Joseph: King of Dreams', 2000], ['m', 'Ben-Hur', 1959], ['m', 'Hava Nagila: The Movie', 2012], ['m', 'Hester Street', 1975], ['m', 'Jesus of Nazareth', 1977], ['s', 'Unorthodox', 2020], ['s', 'Shtisel', 2013], ['s', 'The Chosen', 2017]];
const T_JUNETEENTH: readonly TitleRef[] = [['m', 'Selma', 2014], ['m', '12 Years a Slave', 2013], ['m', 'Harriet', 2019], ['m', 'Glory', 1989], ['m', 'Amistad', 1997], ['m', 'Django Unchained', 2012], ['m', 'The Birth of a Nation', 2016], ['m', 'Lincoln', 2012], ['m', 'Belle', 2013], ['m', 'Emancipation', 2022], ['m', 'Free State of Jones', 2016], ['m', 'Beloved', 1998], ['m', '13th', 2016], ['m', 'Just Mercy', 2019], ['m', 'Hidden Figures', 2016], ['m', 'The Color Purple', 1985], ['s', 'Roots', 1977], ['s', 'Roots', 2016], ['s', 'Underground', 2016], ['s', 'The Underground Railroad', 2021]];
const T_WORLD_CUP: readonly TitleRef[] = [['m', 'Bend It Like Beckham', 2002], ['m', 'Goal!', 2005], ['m', 'The Damned United', 2009], ['m', 'Pelé: Birth of a Legend', 2016], ['m', 'Diego Maradona', 2019], ['m', 'Fever Pitch', 1997], ['m', 'Shaolin Soccer', 2001], ['m', 'Escape to Victory', 1981], ['m', 'Looking for Eric', 2009], ['m', 'Mike Bassett: England Manager', 2001], ['m', 'Next Goal Wins', 2023], ['m', 'Offside', 2006], ['m', 'The Two Escobars', 2010], ['m', 'Gracie', 2007], ['s', 'Ted Lasso', 2020], ['s', "Sunderland 'Til I Die", 2018], ['s', 'Welcome to Wrexham', 2022]];
const T_OLYMPICS: readonly TitleRef[] = [['m', 'Chariots of Fire', 1981], ['m', 'Cool Runnings', 1993], ['m', 'Eddie the Eagle', 2016], ['m', 'I, Tonya', 2017], ['m', 'Miracle', 2004], ['m', 'Race', 2016], ['m', 'Foxcatcher', 2014], ['m', 'Without Limits', 1998], ['m', 'Prefontaine', 1997], ['m', 'One Day in September', 1999], ['m', 'Munich', 2005], ['m', 'The Cutting Edge', 1992], ['m', 'Unbroken', 2014], ['m', 'I Am Bolt', 2016], ['m', 'Fast Girls', 2012], ['m', 'Rush', 2013]];
const T_FOURTH_OF_JULY: readonly TitleRef[] = [['m', '1776', 1972], ['m', 'Independence Day', 1996], ['m', 'Hamilton', 2020], ['m', 'Jaws', 1975], ['m', 'Yankee Doodle Dandy', 1942], ['m', 'Born on the Fourth of July', 1989], ['m', 'National Treasure', 2004], ['m', 'The Patriot', 2000], ['m', 'Captain America: The First Avenger', 2011], ['m', 'Top Gun: Maverick', 2022], ['m', 'Apollo 13', 1995], ['m', 'Mr. Smith Goes to Washington', 1939], ['m', 'Lincoln', 2012], ['s', 'John Adams', 2008], ['s', 'Band of Brothers', 2001], ['s', "Turn: Washington's Spies", 2014]];
const T_DIWALI: readonly TitleRef[] = [['m', 'Kabhi Khushi Kabhie Gham...', 2001, 10757], ['m', 'Dilwale Dulhania Le Jayenge', 1995, 19404], ['m', 'Hum Aapke Hain Koun..!', 1994, 46387], ['m', 'Kal Ho Naa Ho', 2003, 4254], ['m', 'Om Shanti Om', 2007, 8079], ['m', 'Baahubali: The Beginning', 2015, 256040], ['m', 'Lagaan', 2001, 19666], ['m', 'Swades', 2004, 15774], ['m', 'Bajirao Mastani', 2015, 362045], ['m', 'RRR', 2022, 579974], ['m', 'Padmaavat', 2018, 432527], ['m', 'Jodhaa Akbar', 2008, 14073], ['m', 'Monsoon Wedding', 2001, 480], ['m', 'Mohabbatein', 2000, 11518], ['m', 'Ramayana: The Legend of Prince Rama', 1992, 84092], ['m', 'Chennai Express', 2013, 205022], ['m', 'Zindagi Na Milegi Dobara', 2011, 61202], ['m', 'Dil Chahta Hai', 2001, 14752], ['m', '3 Idiots', 2009, 20453], ['m', 'Dangal', 2016, 360814], ['m', 'Bajrangi Bhaijaan', 2015, 348892], ['m', 'Bend It Like Beckham', 2002, 455]];
const T_BOLLYWOOD_CLASSICS: readonly TitleRef[] = [['m', 'Sholay', 1975], ['m', 'Mughal-E-Azam', 1960], ['m', 'Mother India', 1957], ['m', 'Pyaasa', 1957], ['m', 'Devdas', 2002], ['m', 'Taare Zameen Par', 2007], ['m', 'Rang De Basanti', 2006], ['m', 'Queen', 2013], ['m', 'Barfi!', 2012], ['m', 'PK', 2014], ['m', 'Andaz Apna Apna', 1994], ['m', 'Munna Bhai M.B.B.S.', 2003], ['m', 'Lage Raho Munna Bhai', 2006], ['m', 'Haider', 2014], ['m', 'Gangs of Wasseypur', 2012], ['m', 'Veer-Zaara', 2004], ['m', 'Anand', 1971], ['m', 'Chak De! India', 2007], ['m', 'Kahaani', 2012], ['m', 'Gully Boy', 2019], ['m', 'Black', 2005], ['m', 'Devdas', 1955]];
const T_DIWALI_SOUTH: readonly TitleRef[] = [['m', 'RRR', 2022], ['m', 'Baahubali: The Beginning', 2015, 256040], ['m', 'Baahubali 2: The Conclusion', 2017, 350312], ['m', 'K.G.F: Chapter 2', 2022], ['m', 'Pushpa: The Rise - Part 1', 2021], ['m', 'Vikram', 2022], ['m', 'Kantara', 2022], ['m', 'Jai Bhim', 2021], ['m', 'Ponniyin Selvan: Part One', 2022], ['m', 'Master', 2021], ['m', 'Soorarai Pottru', 2020], ['m', 'Drishyam', 2013], ['m', 'Premam', 2015], ['m', 'Enthiran', 2010], ['m', 'Ala Vaikunthapurramuloo', 2020], ['m', 'Sita Ramam', 2022], ['m', 'Kalki 2898 AD', 2024], ['m', 'Salaar: Part 1 – Ceasefire', 2023], ['m', 'Bangalore Days', 2014]];
const T_CINCO: readonly TitleRef[] = [['m', 'Coco', 2017], ['m', 'The Book of Life', 2014], ['m', 'Selena', 1997], ['m', 'Frida', 2002], ['m', 'Roma', 2018], ['m', 'Instructions Not Included', 2013], ['m', 'Desperado', 1995], ['m', 'El Mariachi', 1992], ['m', 'Machete', 2010], ['m', 'The Three Amigos', 1986], ['m', 'Real Women Have Curves', 2002], ['m', 'Like Water for Chocolate', 1992], ['m', 'The Mask of Zorro', 1998], ['m', 'Spy Kids', 2001], ['m', 'Under the Same Moon', 2007]];
const T_MUERTOS: readonly TitleRef[] = [['m', 'Coco', 2017], ['m', 'The Book of Life', 2014], ['m', 'Frida', 2002], ['m', 'Like Water for Chocolate', 1992], ['m', 'Roma', 2018], ['m', "Pan's Labyrinth", 2006], ['m', 'Amores Perros', 2000], ['m', 'Y Tu Mamá También', 2001], ['m', 'Macario', 1960], ['m', 'Spectre', 2015]];
const T_BASTILLE: readonly TitleRef[] = [['m', 'Amélie', 2001], ['m', 'Midnight in Paris', 2011], ['m', 'The Intouchables', 2011], ['m', 'Les Misérables', 2019], ['m', 'Amour', 2012], ['m', 'La Haine', 1995], ['m', 'Ratatouille', 2007], ['s', 'Lupin', 2021], ['s', 'Call My Agent!', 2015], ['m', 'Portrait of a Lady on Fire', 2019], ['m', 'Cyrano de Bergerac', 1990], ['m', 'Breathless', 1960]];
const T_CANADA: readonly TitleRef[] = [['m', 'Scott Pilgrim vs. the World', 2010], ['m', 'Room', 2015], ['m', 'Incendies', 2010], ['m', 'Goon', 2011], ['m', 'The Sweet Hereafter', 1997], ['s', "Schitt's Creek", 2015], ['s', 'Letterkenny', 2016], ['s', 'Trailer Park Boys', 2001], ['s', 'Anne with an E', 2017], ['s', "Kim's Convenience", 2016], ['s', 'Orphan Black', 2013]];
const T_HOLI: readonly TitleRef[] = [['m', 'Yeh Jawaani Hai Deewani', 2013], ['m', 'Sholay', 1975], ['m', 'Goliyon Ki Raasleela Ram-Leela', 2013], ['m', 'Dilwale Dulhania Le Jayenge', 1995], ['m', 'Baghban', 2003], ['m', 'Mohabbatein', 2000], ['m', 'Lagaan', 2001], ['m', 'Zindagi Na Milegi Dobara', 2011], ['m', 'Kal Ho Naa Ho', 2003], ['m', 'Barfi!', 2012], ['m', 'Queen', 2013], ['m', '3 Idiots', 2009], ['m', 'Dangal', 2016]];
const T_EID_ADHA: readonly TitleRef[] = [['m', 'The Message', 1976], ['m', 'Lion of the Desert', 1981], ['m', 'Mohammad: Messenger of God', 1976], ['m', 'Yomeddine', 2018], ['m', 'Wadjda', 2012], ['m', 'Theeb', 2014], ['m', 'The Blue Caftan', 2022], ['s', 'Ramy', 2019], ['s', 'Ms. Marvel', 2022], ['s', 'Little Mosque on the Prairie', 2007]];
const T_GOLDEN_WEEK: readonly TitleRef[] = [['m', 'Spirited Away', 2001], ['m', 'My Neighbor Totoro', 1988], ['m', 'Seven Samurai', 1954], ['m', 'Your Name.', 2016], ['m', 'Tokyo Story', 1953], ['m', 'Departures', 2008], ['m', 'Shoplifters', 2018], ['m', 'Drive My Car', 2021], ['m', 'Godzilla Minus One', 2023], ['m', 'Perfect Days', 2023], ['m', 'Kiki’s Delivery Service', 1989], ['m', 'Princess Mononoke', 1997], ['s', 'Midnight Diner', 2009], ['s', 'Terrace House: Boys & Girls in the City', 2012], ['s', 'Shogun', 2024]];
/** Titles TMDB tags with its "hanukkah" keyword (7328), most-voted first, plus The O.C. ("The Best Chrismukkah Ever"). Culture picks with no Hanukkah in them live in Jewish Voices. */
const T_HANUKKAH: readonly TitleRef[] = [['m', 'Eight Crazy Nights', 2002], ['m', 'The Night Before', 2015], ['m', 'An American Tail', 1986, 4978], ['m', 'The Hebrew Hammer', 2003], ['m', 'A Rugrats Chanukah', 1996], ['m', 'Double Holiday', 2019], ['m', 'Mistletoe & Menorahs', 2019], ['m', 'Love, Lights, Hanukkah!', 2020], ['m', 'Eight Gifts of Hanukkah', 2021], ['m', 'Hanukkah on Rye', 2022], ['m', 'Round and Round', 2023], ['m', 'Holiday Crashers', 2024], ['s', 'The O.C.', 2003]];
const T_HANUKKAH_FAMILY: readonly TitleRef[] = [['m', 'The Prince of Egypt', 1998, 9837], ['m', 'Joseph: King of Dreams', 2000, 16366], ['m', 'A Rugrats Chanukah', 1996, 721820], ['m', 'Love, Lights, Hanukkah!', 2020], ['m', 'Fiddler on the Roof', 1971, 14811], ['m', 'An American Tail', 1986, 4978], ['m', 'An American Tail: Fievel Goes West', 1991, 10380], ['s', 'Shalom Sesame', 1986]];
const T_FALL_MYSTERIES: readonly TitleRef[] = [['m', 'Gone Girl', 2014], ['m', 'Knives Out', 2019], ['m', 'Glass Onion: A Knives Out Mystery', 2022], ['m', 'Murder on the Orient Express', 2017], ['m', 'Death on the Nile', 2022], ['m', 'Zodiac', 2007], ['m', 'Prisoners', 2013], ['m', 'Mystic River', 2003], ['m', 'Se7en', 1995], ['m', 'Rear Window', 1954], ['m', 'Clue', 1985], ['m', 'The Girl with the Dragon Tattoo', 2011], ['m', 'Shutter Island', 2010], ['m', 'Gosford Park', 2001], ['m', 'Chinatown', 1974], ['m', 'Memories of Murder', 2003], ['m', 'Wind River', 2017], ['s', 'Broadchurch', 2013], ['s', 'Twin Peaks', 1990], ['s', 'True Detective', 2014], ['s', 'Only Murders in the Building', 2021], ['s', 'Mare of Easttown', 2021], ['s', 'Sharp Objects', 2018], ['s', 'Poker Face', 2023], ['s', 'Slow Horses', 2022]];
const T_FALL_ROMANCE: readonly TitleRef[] = [['m', 'When Harry Met Sally...', 1989], ['m', "You've Got Mail", 1998], ['m', 'Kate & Leopold', 2001], ['m', 'Autumn in New York', 2000], ['m', 'Practical Magic', 1998], ['m', 'Little Women', 2019], ['m', 'Pride & Prejudice', 2005], ['m', 'Moonstruck', 1987], ['m', 'Serendipity', 2001], ['m', 'Sweet Home Alabama', 2002], ['m', 'Dan in Real Life', 2007], ['m', "Bridget Jones's Diary", 2001], ['m', 'Notting Hill', 1999], ['m', 'The Proposal', 2009], ['m', 'Love Story', 1970], ['m', 'Elizabethtown', 2005], ['s', 'Gilmore Girls', 2000]];
const T_FALL_FAMILY: readonly TitleRef[] = [['m', 'Hocus Pocus', 1993], ['m', 'Coraline', 2009], ['m', 'Hotel Transylvania', 2012], ['m', 'Fantastic Mr. Fox', 2009], ['m', 'ParaNorman', 2012], ['m', 'The Addams Family', 2019], ['m', 'Casper', 1995], ['m', 'Halloweentown', 1998], ['m', "Harry Potter and the Philosopher's Stone", 2001], ['m', 'Matilda', 1996], ['m', 'Monster House', 2006], ['m', 'Corpse Bride', 2005], ['m', 'Frankenweenie', 2012], ['m', 'The Nightmare Before Christmas', 1993], ['m', "It's the Great Pumpkin, Charlie Brown", 1966], ['m', 'Bridge to Terabithia', 2007], ['s', 'Over the Garden Wall', 2014], ['s', 'Gravity Falls', 2012]];
const T_COZY_AUTUMN: readonly TitleRef[] = [['m', 'Dead Poets Society', 1989], ['m', 'Little Women', 2019], ['m', 'Pride & Prejudice', 2005], ['m', 'Dan in Real Life', 2007], ['m', 'Fantastic Mr. Fox', 2009], ['m', 'When Harry Met Sally...', 1989], ['m', 'Practical Magic', 1998], ['m', 'Good Will Hunting', 1997], ['m', 'Knives Out', 2019], ['m', "Harry Potter and the Philosopher's Stone", 2001], ['m', 'Little Miss Sunshine', 2006], ['m', 'Garden State', 2004], ['m', 'Hocus Pocus', 1993], ['m', 'Sweet Home Alabama', 2002], ['s', 'Gilmore Girls', 2000], ['s', 'Parks and Recreation', 2009], ['s', 'The Great British Bake Off', 2010], ['s', "Schitt's Creek", 2015], ['s', 'Friday Night Lights', 2006], ['s', 'Ted Lasso', 2020]];
const T_FALL_COMFORT: readonly TitleRef[] = [['s', 'The Office', 2005], ['s', 'Parks and Recreation', 2009], ['s', 'Brooklyn Nine-Nine', 2013], ['s', 'Friends', 1994], ['s', 'Frasier', 1993], ['s', "Schitt's Creek", 2015], ['s', 'Cheers', 1982], ['s', 'Seinfeld', 1989], ['s', 'Modern Family', 2009], ['s', 'New Girl', 2011], ['s', 'How I Met Your Mother', 2005], ['s', 'Community', 2009], ['s', 'Gilmore Girls', 2000], ['s', 'Ted Lasso', 2020], ['s', 'The Great British Bake Off', 2010], ['s', 'Abbott Elementary', 2021], ['s', '30 Rock', 2006], ['s', "Bob's Burgers", 2011], ['s', 'Everybody Loves Raymond', 1996]];
const T_NATIVE_HERITAGE: readonly TitleRef[] = [['m', 'Smoke Signals', 1998], ['m', 'Prey', 2022], ['m', 'Wind River', 2017], ['m', 'Killers of the Flower Moon', 2023], ['m', 'Blood Quantum', 2019], ['m', 'Neither Wolf Nor Dog', 2016], ['m', 'Atanarjuat: The Fast Runner', 2001], ['m', 'Skins', 2002], ['m', 'Fancy Dance', 2023], ['m', 'Frybread Face and Me', 2023], ['m', 'Songs My Brothers Taught Me', 2015], ['m', 'Powwow Highway', 1989], ['m', 'Dance Me Outside', 1994], ['s', 'Reservation Dogs', 2021], ['s', 'Dark Winds', 2022], ['s', 'Alaska Daily', 2022]];
const T_NATIVE_DOCS: readonly TitleRef[] = [['m', 'Reel Injun', 2010], ['m', 'Rumble: The Indians Who Rocked the World', 2017], ['m', 'Mankiller', 2017], ['m', 'Gather', 2020], ['m', 'Awake, a Dream from Standing Rock', 2017], ['m', 'Warrior Women', 2018], ['m', 'Dawnland', 2018], ['s', 'Exterminate All the Brutes', 2021], ['s', 'Basketball or Nothing', 2019], ['s', 'Sitting Bull', 2025]];
const T_THANKSGIVING_FEAST: readonly TitleRef[] = [['m', 'Julie & Julia', 2009], ['m', 'Ratatouille', 2007], ['m', 'Chef', 2014], ['m', 'Big Night', 1996], ['m', "Babette's Feast", 1987], ['m', 'Eat Drink Man Woman', 1994], ['m', 'Like Water for Chocolate', 1992], ['m', 'The Hundred-Foot Journey', 2014], ['m', 'Burnt', 2015], ['m', 'Soul Food', 1997], ['m', 'Tampopo', 1985], ['m', 'Fried Green Tomatoes', 1991], ['m', 'Jiro Dreams of Sushi', 2011], ['m', 'Planes, Trains and Automobiles', 1987], ['s', 'The Bear', 2022], ['s', "Chef's Table", 2015], ['s', 'Salt Fat Acid Heat', 2018], ['s', 'Somebody Feed Phil', 2018]];
/** Black Friday, the stay-home cut: comfort rewatches and easy binges for four days indoors. Title + year only (resolved by search); no TMDB ids are pinned because none could be verified offline. */
const T_BLACK_FRIDAY_HOME: readonly TitleRef[] = [['m', 'Home Alone', 1990], ['m', 'Elf', 2003], ['m', 'Knives Out', 2019], ['m', 'The Princess Bride', 1987], ['m', 'Back to the Future', 1985], ['m', 'Paddington 2', 2017], ['m', 'The Holiday', 2006], ['s', 'The Office', 2005], ['s', 'Parks and Recreation', 2009], ['s', "Schitt's Creek", 2015], ['s', 'Ted Lasso', 2020]];
const T_NEW_YEAR: readonly TitleRef[] = [['m', 'When Harry Met Sally...', 1989], ['m', "New Year's Eve", 2011], ['m', "Bridget Jones's Diary", 2001], ['m', 'Trading Places', 1983], ['m', 'Ghostbusters II', 1989], ['m', 'The Apartment', 1960], ['m', 'About Time', 2013], ['m', 'Midnight in Paris', 2011], ['m', 'Strange Days', 1995], ['m', 'Four Rooms', 1995], ['m', 'The Poseidon Adventure', 1972], ['m', 'One Day', 2011], ['m', 'Hook', 1991]];
const T_VALENTINES: readonly TitleRef[] = [['m', 'Casablanca', 1942], ['m', 'The Notebook', 2004], ['m', 'Pride & Prejudice', 2005], ['m', 'Titanic', 1997], ['m', 'When Harry Met Sally...', 1989], ['m', 'Romeo + Juliet', 1996], ['m', 'La La Land', 2016], ['m', 'Before Sunrise', 1995], ['m', 'Roman Holiday', 1953], ['m', 'Dirty Dancing', 1987], ['m', 'Moulin Rouge!', 2001], ['m', 'Pretty Woman', 1990], ['m', 'Crazy, Stupid, Love.', 2011], ['m', 'Call Me by Your Name', 2017], ['m', 'Portrait of a Lady on Fire', 2019], ['m', 'Notting Hill', 1999], ['m', 'Love Actually', 2003], ['m', 'Sleepless in Seattle', 1993], ['m', 'The Princess Bride', 1987], ['m', 'Ghost', 1990], ['m', 'Say Anything...', 1989], ['m', '10 Things I Hate About You', 1999], ['m', 'Past Lives', 2023], ['m', 'Brokeback Mountain', 2005], ['m', 'Silver Linings Playbook', 2012], ['m', 'Beauty and the Beast', 1991]];
const T_MOTHERS_DAY: readonly TitleRef[] = [['m', 'Mamma Mia!', 2008], ['m', 'Mrs. Doubtfire', 1993], ['m', 'Terms of Endearment', 1983], ['m', 'Lady Bird', 2017], ['m', 'Steel Magnolias', 1989], ['m', 'Freaky Friday', 2003], ['m', 'The Joy Luck Club', 1993], ['m', 'Brave', 2012], ['m', 'Turning Red', 2022], ['m', 'Mamma Mia! Here We Go Again', 2018], ['m', 'Erin Brockovich', 2000], ['m', 'Stepmom', 1998], ['m', 'Coco', 2017], ['m', 'Tangled', 2010], ['m', 'Hidden Figures', 2016], ['m', 'Mother', 2009], ['m', 'Fried Green Tomatoes', 1991], ['s', 'Gilmore Girls', 2000], ['s', 'This Is Us', 2016]];
const T_FATHERS_DAY: readonly TitleRef[] = [['m', 'Finding Nemo', 2003], ['m', 'Field of Dreams', 1989], ['m', 'The Pursuit of Happyness', 2006], ['m', 'Big Fish', 2003], ['m', 'Kramer vs. Kramer', 1979], ['m', 'Mrs. Doubtfire', 1993], ['m', 'Life Is Beautiful', 1997], ['m', 'The Lion King', 1994], ['m', 'Up', 2009], ['m', 'Captain Fantastic', 2016], ['m', 'Hook', 1991], ['m', 'Parenthood', 1989], ['m', 'Father of the Bride', 1991], ['m', 'Boyhood', 2014], ['m', 'The Road', 2009], ['m', 'Little Miss Sunshine', 2006], ['m', 'Fatherhood', 2021], ['m', 'Gran Torino', 2008], ['m', 'Interstellar', 2014], ['s', 'Bluey', 2018], ['s', 'Modern Family', 2009], ['s', 'Frasier', 1993], ['s', 'This Is Us', 2016]];
const T_VETERANS_DOCS: readonly TitleRef[] = [['m', 'They Shall Not Grow Old', 2018], ['m', 'Restrepo', 2010], ['m', 'Last Days in Vietnam', 2014], ['m', 'Hearts and Minds', 1974], ['m', 'The Fog of War', 2003], ['m', 'Korengal', 2014], ['m', 'Sir! No Sir!', 2005], ['m', 'The Invisible War', 2012], ['m', 'Armadillo', 2010], ['s', 'The Vietnam War', 2017], ['s', 'The War', 2007], ['s', 'WWII in Color', 2009]];

const T_VET_HOME: readonly TitleRef[] = [['m', 'The Best Years of Our Lives', 1946], ['m', 'Born on the Fourth of July', 1989], ['m', 'The Hurt Locker', 2008], ['m', 'American Sniper', 2014], ['m', 'Coming Home', 1978], ['m', 'The Deer Hunter', 1978], ['m', 'First Blood', 1982], ['m', 'Brothers', 2009], ['m', 'Jarhead', 2005], ['m', 'Taxi Driver', 1976], ['m', 'Thank You for Your Service', 2017], ['m', 'Stop-Loss', 2008], ['m', 'Lone Survivor', 2013], ['m', 'Gran Torino', 2008], ['m', 'Fury', 2014], ['m', 'Hacksaw Ridge', 2016], ['s', 'Band of Brothers', 2001], ['s', 'The Pacific', 2010], ['s', 'The Terminal List', 2022]];
const T_THANKS_FAMILY: readonly TitleRef[] = [['m', 'Free Birds', 2013], ['m', 'A Charlie Brown Thanksgiving', 1973], ['m', 'Planes, Trains and Automobiles', 1987], ['m', 'The Pilgrims', 2015], ['m', 'Coco', 2017], ['m', 'Home for the Holidays', 1995], ['m', 'Hocus Pocus', 1993], ['m', 'Ratatouille', 2007], ['m', 'The Addams Family Values', 1993], ['m', 'Paddington 2', 2017], ['m', 'Bridge to Terabithia', 2007], ['m', 'Matilda', 1996], ['m', "Winnie the Pooh: Seasons of Giving", 1999], ['m', 'The Lion King', 1994], ['m', 'Soul', 2020], ['s', 'Bluey', 2018], ['s', "Bob's Burgers", 2011], ['s', 'Holiday Baking Championship', 2014]];
const T_EASTER_FAMILY: readonly TitleRef[] = [['m', 'Hop', 2011], ['m', 'Peter Rabbit', 2018], ['m', 'Peter Rabbit 2: The Runaway', 2021], ['m', "It's the Easter Beagle, Charlie Brown", 1974], ['m', 'Rise of the Guardians', 2012], ['m', 'The Easter Bunny Is Comin\u2019 to Town', 1977], ['m', 'Ice Age: The Great Egg-Scapade', 2016], ['m', 'Winnie the Pooh: Springtime with Roo', 2004], ['m', 'Zootopia', 2016], ['m', 'Bambi', 1942], ['m', 'Robin Hood', 1973], ['m', 'Babe', 1995], ['m', 'The Secret Garden', 1993], ['m', 'Charlotte\u2019s Web', 2006], ['s', 'Bluey', 2018]];
const T_SPRING_FAMILY: readonly TitleRef[] = [['m', 'Bambi', 1942], ['m', 'Peter Rabbit', 2018], ['m', 'The Secret Garden', 1993], ['m', 'Babe', 1995], ['m', 'Charlotte\u2019s Web', 2006], ['m', 'Winnie the Pooh: Springtime with Roo', 2004], ['m', 'Zootopia', 2016], ['m', 'Ferdinand', 2017], ['m', 'The Little Mermaid', 1989], ['m', 'Winnie the Pooh', 2011], ['m', 'The Wild Robot', 2024], ['m', 'Paddington', 2014], ['m', 'Alice in Wonderland', 1951], ['m', 'Cinderella', 1950], ['m', 'The Lorax', 2012], ['m', 'Hop', 2011], ['m', 'Wallace & Gromit: The Curse of the Were-Rabbit', 2005], ['s', 'Bluey', 2018], ['s', 'Peppa Pig', 2004]];
const T_SNOW_FAMILY: readonly TitleRef[] = [['m', 'Frozen', 2013], ['m', 'Frozen II', 2019], ['m', 'Happy Feet', 2006], ['m', 'Smallfoot', 2018], ['m', 'The Snowman', 1982], ['m', 'Olaf\u2019s Frozen Adventure', 2017], ['m', 'Ice Age', 2002], ['m', 'Snow Buddies', 2008], ['m', 'Balto', 1995], ['m', 'Eight Below', 2006], ['m', 'The Polar Express', 2004], ['m', 'Rise of the Guardians', 2012], ['m', 'Arctic Dogs', 2019], ['m', 'The Snow Queen', 2012], ['m', 'Hoodwinked!', 2005], ['m', 'Mickey\u2019s Once Upon a Christmas', 1999], ['m', 'Home Alone', 1990], ['s', 'Bluey', 2018]];
const T_WINTER_ROMANCE: readonly TitleRef[] = [['m', 'Love Story', 1970], ['m', 'Doctor Zhivago', 1965], ['m', 'The Holiday', 2006], ['m', 'Serendipity', 2001], ['m', 'Eternal Sunshine of the Spotless Mind', 2004], ['m', 'Brokeback Mountain', 2005], ['m', 'The Age of Adaline', 2015], ['m', 'Letters to Juliet', 2010], ['m', 'Last Holiday', 2006], ['m', 'Edward Scissorhands', 1990], ['m', 'Ice Castles', 1978], ['m', 'Jack Frost', 1998], ['m', 'The Mountain Between Us', 2017], ['m', 'Moonstruck', 1987], ['m', 'Carol', 2015], ['m', 'Pride & Prejudice', 2005], ['m', 'Titanic', 1997], ['m', 'The Cutting Edge', 1992]];
const T_WOMENS_HISTORY: readonly TitleRef[] = [['m', 'Hidden Figures', 2016], ['m', 'Little Women', 2019], ['m', 'On the Basis of Sex', 2018], ['m', 'She Said', 2022], ['m', 'Erin Brockovich', 2000], ['m', 'A League of Their Own', 1992], ['m', 'Frida', 2002], ['m', 'Harriet', 2019], ['m', 'Nyad', 2023], ['m', 'North Country', 2005], ['m', 'RBG', 2018], ['m', 'The Iron Lady', 2011], ['m', 'Colette', 2018], ['m', 'Radioactive', 2020], ['m', 'The Woman King', 2022], ['m', 'Women Talking', 2022], ['s', 'Mrs. America', 2020], ['s', 'GLOW', 2017], ['s', 'Call the Midwife', 2012], ['s', 'The Queen\'s Gambit', 2020]];
const T_HISPANIC_HERITAGE: readonly TitleRef[] = [['m', 'Coco', 2017], ['m', 'Encanto', 2021], ['m', 'In the Heights', 2021], ['m', 'West Side Story', 2021], ['m', 'Selena', 1997], ['m', 'Stand and Deliver', 1988], ['m', 'Real Women Have Curves', 2002], ['m', 'La Bamba', 1987], ['m', 'Frida', 2002], ['m', 'Roma', 2018], ['m', 'Y Tu Mamá También', 2001], ['m', 'The Motorcycle Diaries', 2004], ['m', 'El Norte', 1983], ['m', 'My Family', 1995], ['m', 'Like Water for Chocolate', 1992], ['m', 'Radical', 2023], ['m', 'A Million Miles Away', 2023], ['m', 'Instructions Not Included', 2013], ['m', 'Cesar Chavez', 2014], ['m', 'Problemista', 2024], ['s', 'Jane the Virgin', 2014], ['s', 'One Day at a Time', 2017], ['s', 'On My Block', 2018], ['s', 'Gentefied', 2020], ['s', 'Vida', 2018], ['s', 'Ugly Betty', 2006], ['s', 'Los Espookys', 2019], ['s', 'George Lopez', 2002]];
const LUCASFILM = ['#1', '#108270'];
/** Star Wars by rule, not by list: the saga's TMDB collection plus Lucasfilm's space operas (Rogue One, Solo, The Mandalorian and Grogu), no documentaries */
const STAR_WARS_FILMS: CollectionSource = { movie: M('', { excludeGenres: [99] }), seeds: [{ kind: 'movie', title: 'Star Wars', year: 1977, take: 'collection' }], companies: LUCASFILM, keywords: ['space opera'], votes: { movie: 300 }, order: 'release' };
/** TMDB keeps the series in no collection and tags them unevenly: they are Lucasfilm's sci-fi series, less Willow (high fantasy), Young Indiana Jones (treasure hunter) and the making-ofs */
const STAR_WARS_SERIES: CollectionSource = { tv: M('10765', { excludeGenres: [99] }), companies: LUCASFILM, excludeKeywords: ['high fantasy', 'sword and sorcery', 'treasure hunter', 'making of', 'behind the scenes'], votes: { tv: 30 }, order: 'release' };
const T_SUMMER_ROMANCE: readonly TitleRef[] = [['m', '(500) Days of Summer', 2009], ['m', 'Call Me by Your Name', 2017], ['m', 'Mamma Mia!', 2008], ['m', 'Dirty Dancing', 1987], ['m', 'Crazy Rich Asians', 2018], ['m', 'Before Sunset', 2004], ['m', 'Vicky Cristina Barcelona', 2008], ['m', 'The Sandlot', 1993], ['m', 'Grease', 1978], ['m', 'The Notebook', 2004], ['m', 'Roman Holiday', 1953], ['m', 'Sweet Home Alabama', 2002], ['m', 'Beginners', 2010], ['m', 'To All the Boys I\u2019ve Loved Before', 2018], ['m', 'Palm Springs', 2020], ['m', 'The Big Sick', 2017], ['m', 'Isn\u2019t It Romantic', 2019], ['m', 'Set It Up', 2018], ['m', 'Hitch', 2005], ['m', 'The Lost City', 2022], ['s', 'The Summer I Turned Pretty', 2022]];
const T_HANUKKAH_VOICES: readonly TitleRef[] = [['m', 'A Serious Man', 2009], ['m', 'Marty Supreme', 2025], ['m', 'A Real Pain', 2024], ['m', 'Crimes and Misdemeanors', 1989], ['m', 'Annie Hall', 1977], ['m', 'The Producers', 1967], ['m', 'Blazing Saddles', 1974], ['m', 'Young Frankenstein', 1974], ['m', 'Funny Girl', 1968], ['m', 'Yentl', 1983], ['m', 'Hester Street', 1975], ['m', 'Hannah and Her Sisters', 1986], ['m', 'Are You There God? It\u2019s Me, Margaret.', 2023], ['m', 'Licorice Pizza', 2021], ['m', 'Fiddler on the Roof', 1971], ['m', 'The Hebrew Hammer', 2003], ['m', 'Keeping the Faith', 2000], ['s', 'The Marvelous Mrs. Maisel', 2017], ['s', 'Unorthodox', 2020], ['s', 'Shtisel', 2013], ['s', 'Broad City', 2014], ['s', 'Curb Your Enthusiasm', 2000], ['s', 'Seinfeld', 1989]];
const T_ANIME_ESSENTIALS: readonly TitleRef[] = [['s', 'Fullmetal Alchemist: Brotherhood', 2009], ['s', 'Death Note', 2006], ['s', 'Cowboy Bebop', 1998], ['s', 'Neon Genesis Evangelion', 1995], ['s', 'Naruto', 2002], ['s', 'Dragon Ball Z', 1989], ['s', 'One Piece', 1999], ['s', 'Code Geass: Lelouch of the Rebellion', 2006], ['s', 'Hunter x Hunter', 2011], ['s', 'My Hero Academia', 2016], ['s', 'Attack on Titan', 2013], ['s', 'Demon Slayer: Kimetsu no Yaiba', 2019], ['s', 'Jujutsu Kaisen', 2020], ['m', 'Spirited Away', 2001], ['m', 'Your Name.', 2016], ['m', 'Akira', 1988], ['m', 'Ghost in the Shell', 1995], ['m', 'Princess Mononoke', 1997]];
export const COLLECTIONS: readonly CollectionDef[] = [
  // ---------- seasonal (live only in their window, America/Phoenix) ----------
  { id: 'halloween', title: 'Halloween Haunts', subtitle: 'Costumes, candles and things in the dark', group: 'seasonal', theme: 'halloween', priority: 60, window: { from: '10-01', to: '10-31' }, day: { from: '10-31', to: '10-31' },
    source: { movie: M(), tv: M(), keywords: ['halloween'] } },
  { id: 'halloween-family', title: 'Not-Too-Scary Halloween', subtitle: 'Spooky, silly and fine for everyone', group: 'seasonal', theme: 'halloween', kids: true, priority: 60, window: { from: '10-01', to: '10-31' }, day: { from: '10-31', to: '10-31' },
    source: { movie: M('10751', { excludeGenres: [27] }), tv: M('10751|10762'), keywords: ['halloween', 'trick or treating', 'haunted house', 'haunted mansion', 'vampire', 'werewolf'], votes: { movie: 150, tv: 40 } } },
  { id: 'halloween-supernatural', title: 'Things That Go Bump', subtitle: 'Hauntings, possessions and the supernatural', group: 'seasonal', theme: 'halloween', priority: 60, window: { from: '10-01', to: '10-31' }, day: { from: '10-31', to: '10-31' },
    source: { movie: M('27'), tv: M('9648|10765|18'), keywords: ['supernatural', 'haunted house', 'ghost'] } },
  { id: 'thanksgiving', title: 'Thanksgiving Gatherings', subtitle: 'Family tables, long drives home', group: 'seasonal', theme: 'harvest', priority: 45, window: { event: 'thanksgiving', before: 14, after: 0 },
    source: { movie: M('', { excludeGenres: [27] }), tv: M(), keywords: ['thanksgiving'], votes: { movie: 100, tv: 30 } } },
  { id: 'christmas', title: 'Christmas Classics', subtitle: 'The ones you watch every December', group: 'seasonal', theme: 'christmas', priority: 60, window: { from: '11-25', to: '12-25' }, day: { from: '12-25', to: '12-25' },
    source: { movie: M('35|10751|10749|16|14|28', { excludeGenres: [27] }), tv: M(FESTIVE_TV), keywords: XMAS, votes: { movie: 400, tv: 60 } } },
  { id: 'christmas-all', title: 'Every Christmas Movie', subtitle: 'Everything set at Christmas, most popular first', group: 'seasonal', theme: 'christmas', priority: 59, window: { from: '11-25', to: '12-25' }, day: { from: '12-25', to: '12-25' },
    source: { movie: M(), tv: M(FESTIVE_TV), keywords: XMAS, votes: { movie: 40, tv: 10 } } },
  { id: 'christmas-family', title: 'Family Christmas', subtitle: 'Snow, elves and everyone on the sofa', group: 'seasonal', theme: 'christmas', kids: true, priority: 60, window: { from: '11-25', to: '12-25' }, day: { from: '12-25', to: '12-25' },
    source: { movie: M('10751|16'), tv: M(KIDS_TV), keywords: XMAS, votes: { movie: 150, tv: 30 } } },
  { id: 'christmas-romance', title: 'Festive Romance', subtitle: 'Fairy lights and second chances', group: 'seasonal', theme: 'christmas', priority: 60, window: { from: '11-25', to: '12-25' }, day: { from: '12-25', to: '12-25' },
    source: { movie: M('10749'), keywords: XMAS, votes: { movie: 80 } } },
  { id: 'new-year', title: 'New Year, New Story', subtitle: 'Countdowns, resolutions and fresh starts', group: 'seasonal', theme: 'newyear', priority: 60, window: { from: '12-18', to: '01-01' }, day: { from: '01-01', to: '01-01' },
    source: { movie: M(), titles: T_NEW_YEAR } },
  { id: 'valentines', title: 'Valentine’s Love Stories', subtitle: 'For the two of you', group: 'seasonal', theme: 'valentine', priority: 55, window: { from: '01-31', to: '02-14' }, day: { from: '02-14', to: '02-14' },
    source: { movie: M('10749', { excludeGenres: [27] }), titles: T_VALENTINES, keywords: ['valentine\'s day'] } },
  { id: 'black-history', title: 'Black History Month', subtitle: 'Stories of Black history, culture and resistance', group: 'seasonal', theme: 'heritage', label: 'Black History Month', window: { from: '02-01', to: '02-29' },
    source: { movie: M('', { excludeGenres: [16] }), tv: M(), keywords: ['civil rights movement', 'martin luther king', 'racial segregation', 'african american history', 'black history'], votes: { movie: 150, tv: 30 } } },
  { id: 'awards-season', title: 'Awards Season: Best Picture Winners', subtitle: 'Every one of them won the Oscar', group: 'seasonal', theme: 'awards', window: { from: '01-20', to: '03-20' },
    source: { movie: M(), award: 'best-picture' } },
  { id: 'spring-road-trips', title: 'Spring Road Trips', subtitle: 'Windows down, somewhere new', group: 'seasonal', theme: 'blossom', season: 'spring', label: 'Spring', window: { from: '03-01', to: '05-31' },
    source: { movie: M(), tv: M(), keywords: ['road trip'], votes: { movie: 300, tv: 50 } } },
  { id: 'pride', title: 'Pride Month', subtitle: 'LGBTQ+ stories, front and centre', group: 'seasonal', theme: 'pride', priority: 55, window: { from: '06-01', to: '06-30' },
    source: { movie: M(), tv: M(), keywords: PRIDE, votes: { movie: 200, tv: 50 } } },
  { id: 'summer', title: 'Summer Blockbusters', subtitle: 'Big screens, bigger popcorn', group: 'seasonal', theme: 'summer', season: 'summer', label: 'Summer', window: { from: '06-01', to: '08-31' },
    source: { movie: M('28|12'), months: [5, 8], votes: { movie: 5000 } } },
  { id: 'summer-camp', title: 'Summer Days', subtitle: 'Camps, beaches and long evenings', group: 'seasonal', theme: 'summer', season: 'summer', label: 'Summer', window: { from: '06-01', to: '08-31' },
    source: { movie: M('', { excludeGenres: [27, 53, 80, 99, 10752] }), tv: M('', { excludeGenres: [80, 9648] }), keywords: ['summer camp', 'summer', 'summer vacation'], votes: { movie: 200, tv: 40 } } },
  { id: 'back-to-school', title: 'Back to School', subtitle: 'Hallways, lockers and first days', group: 'seasonal', theme: 'school', kids: true, window: { from: '08-10', to: '09-10' },
    source: { movie: M('35|18|10751'), tv: M('35|18|10751'), keywords: ['high school', 'school'], votes: { movie: 300, tv: 60 } } },
  { id: 'hispanic-heritage', title: 'Hispanic Heritage Month', subtitle: 'Latino stories, from across the Americas', group: 'seasonal', theme: 'heritage', label: 'Hispanic Heritage Month', window: { from: '09-15', to: '10-15' },
    source: { movie: M(), tv: M(), titles: T_HISPANIC_HERITAGE, keywords: ['latino', 'latin american', 'mexican american', 'cuban american', 'east los angeles', 'mexican culture'], votes: { movie: 100, tv: 20 } } },

  // ---- the rest of the year (v34): every holiday and season, in the order they should win a crowded week ----
  // Short, specific windows come first (they are what people are looking for that week); the long seasons ("Summer Days",
  // "Snow Days", "Cozy Autumn") fill in behind. Movable holidays are computed (season-calendar.ts), so no year needs editing.
  { id: 'super-bowl', title: 'Game Day', subtitle: 'Football, underdogs and one big Sunday', group: 'seasonal', theme: 'sports', label: 'Game Day', window: { event: 'super-bowl', before: 14, after: 0 },
    source: { movie: M(), tv: M(), keywords: ['american football'], votes: { movie: 150, tv: 30 } } },
  { id: 'mlk-day', title: 'Dream and Struggle', subtitle: 'The civil rights movement on screen', group: 'seasonal', theme: 'heritage', label: 'Martin Luther King Jr. Day', window: { event: 'mlk-day', before: 14, after: 0 },
    source: { movie: M('', { excludeGenres: [16] }), tv: M(), keywords: ['civil rights movement', 'martin luther king', 'racial segregation'], votes: { movie: 100, tv: 20 } } },
  { id: 'lunar-new-year', title: 'Lunar New Year', subtitle: 'Reunion dinners, red envelopes — and the best of Chinese and Korean screens', group: 'seasonal', theme: 'lunar', label: 'Lunar New Year', window: { event: 'lunar-new-year', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_LUNAR_NEW_YEAR } },
  { id: 'anti-valentines', title: 'Anti-Valentine’s', subtitle: 'Breakups, bad dates and coming out the other side', group: 'seasonal', theme: 'valentine', label: 'Valentine’s', window: { from: '01-31', to: '02-14' }, day: { from: '02-14', to: '02-14' },
    source: { movie: M(), tv: M(), titles: T_ANTI_VALENTINES } },
  { id: 'womens-history', title: 'Women’s History Month', subtitle: 'Trailblazers, suffragists and the women who ran the room', group: 'seasonal', theme: 'heritage', label: 'Women’s History Month', window: { from: '03-01', to: '03-31' },
    source: { movie: M('18|36|99', { excludeGenres: [80] }), tv: M('18|99', { excludeGenres: [80] }), titles: T_WOMENS_HISTORY, keywords: ['women\'s rights', 'women\'s liberation', 'women\'s suffrage', 'suffragettes', 'women in science', 'gender discrimination'], votes: { movie: 50, tv: 20 } } },
  { id: 'st-patricks', title: 'Luck of the Irish', subtitle: 'Ireland on screen — pubs, poets and green hills', group: 'seasonal', theme: 'shamrock', label: 'St. Patrick’s Day', window: { from: '03-03', to: '03-17' }, day: { from: '03-17', to: '03-17' },
    source: { movie: M('', { excludeGenres: [27, 28, 53] }), tv: M(), titles: T_ST_PATRICKS, keywords: ['ireland'] } },
  { id: 'march-madness', title: 'March Madness', subtitle: 'Buzzer-beaters, long shots and basketball', group: 'seasonal', theme: 'sports', label: 'March Madness', window: { from: '03-12', to: '04-08' },
    source: { movie: M(), tv: M(), keywords: ['basketball', 'college basketball'], votes: { movie: 150, tv: 30 } } },
  { id: 'ramadan', title: 'Ramadan & Eid', subtitle: 'Faith, family and the feast at the end of the fast', group: 'seasonal', theme: 'crescent', label: 'Ramadan & Eid', window: { event: 'ramadan', before: 0, after: 0 },
    source: { movie: M(), tv: M(), titles: T_RAMADAN } },
  { id: 'passover', title: 'Passover & Jewish Stories', subtitle: 'Exodus, tradition and the family table', group: 'seasonal', theme: 'seder', label: 'Passover', window: { event: 'passover', before: 15, after: 0 },
    source: { movie: M(), tv: M(), titles: T_PASSOVER } },
  { id: 'easter', title: 'Easter Weekend', subtitle: 'Bunnies, spring and the stories of the season', group: 'seasonal', theme: 'spring', label: 'Easter', window: { event: 'easter', before: 14, after: 0 },
    source: { movie: M('', { excludeGenres: [27] }), tv: M(), keywords: ['easter', 'easter bunny', 'jesus christ'], excludeKeywords: ['parody', 'spoof', 'satire', 'christmas'], votes: { movie: 80, tv: 20 } } },
  { id: 'easter-family', title: 'Easter Family Night', subtitle: 'Egg hunts, chicks and gentle adventures', group: 'seasonal', theme: 'spring', label: 'Easter', kids: true, window: { event: 'easter', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_EASTER_FAMILY } },
  { id: 'earth-month', title: 'Earth Month', subtitle: 'Wild places, big oceans and a planet worth saving', group: 'seasonal', theme: 'earth', label: 'Earth Day', window: { from: '04-08', to: '04-22' }, day: { from: '04-22', to: '04-22' },
    source: { movie: M('99'), tv: M('99'), keywords: ['environment', 'environmentalism', 'climate change', 'global warming', 'nature', 'ecology', 'conservation', 'wildlife', 'ocean', 'deforestation'], votes: { movie: 50, tv: 20 } } },
  { id: 'cinco-de-mayo', title: 'Cinco de Mayo', subtitle: 'Mexico on screen — families, food and fiestas', group: 'seasonal', theme: 'heritage', label: 'Cinco de Mayo', window: { from: '04-21', to: '05-05' }, day: { from: '05-05', to: '05-05' },
    source: { movie: M(), titles: T_CINCO } },
  { id: 'may-the-fourth', title: 'May the 4th', subtitle: 'The whole galaxy, in order', group: 'seasonal', theme: 'galaxy', label: 'May the 4th', window: { from: '04-20', to: '05-04' }, day: { from: '05-04', to: '05-04' },
    source: STAR_WARS_FILMS },
  { id: 'may-the-fourth-series', title: 'May the 4th: The Series', subtitle: 'Bounty hunters, rebels and clones', group: 'seasonal', theme: 'galaxy', label: 'May the 4th', window: { from: '04-20', to: '05-04' }, day: { from: '05-04', to: '05-04' },
    source: STAR_WARS_SERIES },
  { id: 'aapi-heritage', title: 'Asian American & Pacific Islander Heritage', subtitle: 'Stories from the AAPI community', group: 'seasonal', theme: 'heritage', label: 'AAPI Heritage Month', window: { from: '05-01', to: '05-31' },
    source: { movie: M(), tv: M(), keywords: ['asian american', 'chinese american', 'korean american', 'japanese american', 'filipino american', 'indian american', 'hawaiian', 'polynesia'], votes: { movie: 100, tv: 20 } } },
  { id: 'mothers-day', title: 'For Mom', subtitle: 'Mothers and daughters, mothers and sons', group: 'seasonal', theme: 'family', label: 'Mother’s Day', window: { event: 'mothers-day', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_MOTHERS_DAY } },
  { id: 'memorial-day', title: 'Remembrance', subtitle: 'Sacrifice and service, told honestly', group: 'seasonal', theme: 'patriotic', label: 'Memorial Day', window: { event: 'memorial-day', before: 14, after: 0 },
    source: { movie: M('10752'), tv: M('10768'), keywords: ['world war ii', 'war veteran', 'soldier'], votes: { movie: 800, tv: 100 } } },
  { id: 'fathers-day', title: 'For Dad', subtitle: 'Fathers and sons, fathers and daughters', group: 'seasonal', theme: 'family', label: 'Father’s Day', window: { event: 'fathers-day', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_FATHERS_DAY } },
  { id: 'juneteenth', title: 'Juneteenth', subtitle: 'Freedom, memory and the long road since', group: 'seasonal', theme: 'heritage', label: 'Juneteenth', window: { from: '06-05', to: '06-19' }, day: { from: '06-19', to: '06-19' },
    source: { movie: M(), tv: M(), titles: T_JUNETEENTH } },
  { id: 'world-cup', title: 'World Cup Fever', subtitle: 'The beautiful game, on and off the pitch', group: 'seasonal', theme: 'sports', label: 'World Cup', priority: 40, window: { event: 'world-cup', before: 0, after: 0 },
    source: { movie: M(), tv: M(), titles: T_WORLD_CUP } },
  { id: 'olympics', title: 'Olympic Spirit', subtitle: 'Training, triumph and the podium', group: 'seasonal', theme: 'sports', label: 'The Olympics', priority: 40, window: { event: 'olympics', before: 0, after: 0 },
    source: { movie: M(), titles: T_OLYMPICS } },
  { id: 'fourth-of-july', title: 'Fourth of July', subtitle: 'Fireworks, backyards and the American story', group: 'seasonal', theme: 'patriotic', label: 'Fourth of July', window: { from: '06-20', to: '07-04' }, day: { from: '07-04', to: '07-04' },
    source: { movie: M(), tv: M(), titles: T_FOURTH_OF_JULY } },
  { id: 'shark-week', title: 'Shark Week', subtitle: 'Bigger boat required', group: 'seasonal', theme: 'ocean', label: 'Shark Week', window: { from: '07-10', to: '07-31' },
    source: { movie: M(), tv: M(), keywords: ['shark attack', 'killer shark', 'great white shark', 'megalodon'], votes: { movie: 150, tv: 20 } } },
  { id: 'labor-day', title: 'Long Weekend Binge', subtitle: 'The best-rated series for three days off', group: 'seasonal', theme: 'patriotic', label: 'Labor Day Weekend', window: { event: 'labor-day', before: 14, after: 0 },
    source: { tv: M(), voteAverageGte: 8.2, votes: { tv: 1500 } } },
  { id: 'cozy-autumn', title: 'Cozy Autumn', subtitle: 'Sweaters, small towns and falling leaves', group: 'seasonal', theme: 'autumn', season: 'fall', label: 'Fall', window: { from: '09-01', to: '11-30' },
    source: { movie: M(), tv: M(), titles: T_COZY_AUTUMN } },
  { id: 'veterans-day', title: 'Veterans Day', subtitle: 'The ones who came home, and the ones who didn’t', group: 'seasonal', theme: 'patriotic', label: 'Veterans Day', window: { from: '10-28', to: '11-11' }, day: { from: '11-11', to: '11-11' },
    source: { movie: M('10752'), tv: M('10768'), keywords: ['war veteran', 'veteran', 'veterans', 'vietnam veteran', 'post-traumatic stress disorder (ptsd)', 'military life'], votes: { movie: 200, tv: 30 } } },
  { id: 'native-heritage', title: 'Native American Heritage Month', subtitle: 'Indigenous stories, told by Indigenous voices', group: 'seasonal', theme: 'heritage', label: 'Native American Heritage Month', window: { from: '11-01', to: '11-30' },
    source: { movie: M(), tv: M(), titles: T_NATIVE_HERITAGE } },
  { id: 'dia-de-muertos', title: 'Día de Muertos', subtitle: 'Remembering the ones we love — marigolds, music and memory', group: 'seasonal', theme: 'muertos', label: 'Día de Muertos', window: { from: '10-18', to: '11-02' }, day: { from: '11-01', to: '11-02' },
    source: { movie: M(), titles: T_MUERTOS } },
  { id: 'bastille-day', title: 'Bastille Day', subtitle: 'Paris, Provence and everything French', group: 'seasonal', theme: 'patriotic', label: 'Bastille Day', window: { from: '06-30', to: '07-14' }, day: { from: '07-14', to: '07-14' },
    source: { movie: M(), tv: M(), titles: T_BASTILLE } },
  { id: 'canada-day', title: 'Canada Day', subtitle: 'Made in Canada — from Toronto to Schitt’s Creek', group: 'seasonal', theme: 'patriotic', label: 'Canada Day', window: { from: '06-17', to: '07-01' }, day: { from: '07-01', to: '07-01' },
    source: { movie: M(), tv: M(), titles: T_CANADA } },
  { id: 'holi', title: 'Holi', subtitle: 'The festival of colours — spring, friendship and Bollywood', group: 'seasonal', theme: 'spring', label: 'Holi', window: { event: 'holi', before: 13, after: 0 },
    source: { movie: M(), titles: T_HOLI } },
  { id: 'eid-al-adha', title: 'Eid al-Adha', subtitle: 'Family, faith and generosity', group: 'seasonal', theme: 'crescent', label: 'Eid al-Adha', window: { event: 'eid-al-adha', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_EID_ADHA } },
  { id: 'golden-week', title: 'Golden Week', subtitle: 'Japan’s week off — anime, samurai and quiet masterpieces', group: 'seasonal', theme: 'koinobori', label: 'Golden Week', window: { from: '04-15', to: '05-05' }, day: { from: '04-29', to: '05-05' },
    source: { movie: M(), tv: M(), titles: T_GOLDEN_WEEK } },
  { id: 'diwali', title: 'Diwali', subtitle: 'The festival of lights — family, sweets and Bollywood', group: 'seasonal', theme: 'diya', label: 'Diwali', window: { event: 'diwali', before: 12, after: 0 },
    source: { movie: M(), titles: T_DIWALI } },
  { id: 'hanukkah', title: 'Hanukkah', subtitle: 'Eight nights, latkes and light', group: 'seasonal', theme: 'lights', label: 'Hanukkah', window: { event: 'hanukkah', before: 15, after: 0 },
    source: { movie: M(), tv: M(), titles: T_HANUKKAH } },
  { id: 'christmas-twisted', title: 'Twisted Christmas', subtitle: 'Krampus, killer Santas and holiday horror', group: 'seasonal', theme: 'christmas', label: 'Christmas', window: { from: '11-25', to: '12-25' }, day: { from: '12-25', to: '12-25' },
    source: { movie: M('27'), keywords: [...XMAS, 'christmas horror', 'krampus', 'killer santa claus'], votes: { movie: 100 } } },
  { id: 'snow-days', title: 'Snow Days', subtitle: 'Blizzards, cabins and cold-weather comfort', group: 'seasonal', theme: 'winter', season: 'winter', label: 'Winter', window: { from: '12-01', to: '02-29' },
    source: { movie: M('', { excludeGenres: [27, 53, 80, 10752] }), tv: M('', { excludeGenres: [80, 9648] }), keywords: ['snow', 'winter', 'blizzard', 'snowstorm', 'snowman', 'skiing', 'snowboarding'], votes: { movie: 300, tv: 40 } } },
  { id: 'snow-days-family', title: 'Snow Day, Kids Edition', subtitle: 'Sledding, snowmen and hot chocolate', group: 'seasonal', theme: 'winter', season: 'winter', label: 'Winter', kids: true, window: { from: '12-01', to: '02-29' },
    source: { movie: M(), tv: M(), titles: T_SNOW_FAMILY } },
  // ---- season-wide cards (Fall / Winter / Spring / Summer): the first card on the shelf, every one with real depth ----
  { id: 'fall-mysteries', title: 'Fall Mysteries', subtitle: 'Rain on the windows, a body in the woods', group: 'seasonal', theme: 'autumn', season: 'fall', label: 'Fall', window: { from: '09-01', to: '11-30' },
    source: { movie: M(), tv: M(), titles: T_FALL_MYSTERIES } },
  { id: 'fall-comfort', title: 'Comfort Rewatches', subtitle: 'Sitcoms and sweet shows for sweater weather', group: 'seasonal', theme: 'autumn', season: 'fall', label: 'Fall', window: { from: '09-01', to: '11-30' },
    source: { tv: M(), titles: T_FALL_COMFORT } },
  { id: 'fall-romance', title: 'Falling for You', subtitle: 'Small towns, big feelings, golden light', group: 'seasonal', theme: 'autumn', season: 'fall', label: 'Fall', window: { from: '09-01', to: '11-30' },
    source: { movie: M(), tv: M(), titles: T_FALL_ROMANCE } },
  { id: 'fall-family', title: 'Fall Family Night', subtitle: 'Pumpkins, harvest and cosy living rooms', group: 'seasonal', theme: 'autumn', season: 'fall', label: 'Fall', kids: true, window: { from: '09-01', to: '11-30' },
    source: { movie: M(), tv: M(), titles: T_FALL_FAMILY } },
  { id: 'winter-cabin', title: 'Cabin Fever', subtitle: 'Snowed in, cut off and not alone', group: 'seasonal', theme: 'winter', season: 'winter', label: 'Winter', window: { from: '12-01', to: '02-29' },
    source: { movie: M('53|27'), tv: M('9648|18'), keywords: ['snow', 'snowstorm', 'blizzard', 'snowed in', 'avalanche'], votes: { movie: 200, tv: 40 } } },
  { id: 'winter-romance', title: 'Cold Weather, Warm Hearts', subtitle: 'Snow-globe love stories (no tinsel)', group: 'seasonal', theme: 'winter', season: 'winter', label: 'Winter', window: { from: '12-01', to: '02-29' },
    source: { movie: M(), titles: T_WINTER_ROMANCE } },
  { id: 'winter-epics', title: 'Long Winter Nights', subtitle: 'Three-hour epics worth the whole evening', group: 'seasonal', theme: 'winter', season: 'winter', label: 'Winter', window: { from: '12-01', to: '02-29' },
    source: { movie: M('12|14|878|18'), runtime: { gte: 150 }, voteAverageGte: 7.6, votes: { movie: 3000 }, sortBy: 'vote_average.desc' } },
  { id: 'spring-romcoms', title: 'Spring Fling', subtitle: 'Romantic comedies with the windows open', group: 'seasonal', theme: 'blossom', season: 'spring', label: 'Spring', window: { from: '03-01', to: '05-31' },
    source: { movie: M('10749,35'), votes: { movie: 800 }, voteAverageGte: 6.6 } },
  { id: 'spring-baseball', title: 'Opening Day', subtitle: 'Baseball on screen, from the sandlot to the show', group: 'seasonal', theme: 'blossom', season: 'spring', label: 'Spring', window: { from: '03-01', to: '05-31' },
    source: { movie: M(), tv: M(), keywords: ['baseball'], votes: { movie: 150, tv: 20 } } },
  { id: 'spring-fresh-starts', title: 'Fresh Starts', subtitle: 'Moving on, growing up and starting over', group: 'seasonal', theme: 'blossom', season: 'spring', label: 'Spring', window: { from: '03-01', to: '05-31' },
    source: { movie: M('18|35'), tv: M('18|35'), keywords: ['coming of age', 'starting over', 'fresh start', 'second chance', 'new life'], votes: { movie: 400, tv: 60 } } },
  { id: 'spring-family', title: 'Spring Family Night', subtitle: 'Gardens, baby animals and gentle adventures', group: 'seasonal', theme: 'blossom', season: 'spring', label: 'Spring', kids: true, window: { from: '03-01', to: '05-31' },
    source: { movie: M(), tv: M(), titles: T_SPRING_FAMILY } },
  { id: 'summer-romance', title: 'Summer Romance', subtitle: 'Holiday flings and long evenings', group: 'seasonal', theme: 'summer', season: 'summer', label: 'Summer', window: { from: '06-01', to: '08-31' },
    source: { movie: M(), titles: T_SUMMER_ROMANCE } },
  { id: 'summer-slashers', title: 'Camp Slashers', subtitle: 'Counsellors beware', group: 'seasonal', theme: 'summer', season: 'summer', label: 'Summer', window: { from: '06-01', to: '08-31' },
    source: { movie: M('27'), keywords: ['summer camp', 'camp counselor'], votes: { movie: 100 } } },
  { id: 'summer-escapes', title: 'Island Escapes', subtitle: 'Sun, sea and somewhere far from home', group: 'seasonal', theme: 'summer', season: 'summer', label: 'Summer', window: { from: '06-01', to: '08-31' },
    source: { movie: M('12|35|10749', { excludeGenres: [27, 53] }), tv: M(), keywords: ['tropical island', 'deserted island', 'vacation', 'resort', 'holiday resort'], votes: { movie: 300, tv: 40 } } },
  { id: 'summer-family', title: 'Summer Family Movie Night', subtitle: 'Big, bright and fine for everyone', group: 'seasonal', theme: 'summer', season: 'summer', label: 'Summer', kids: true, window: { from: '06-01', to: '08-31' },
    source: { movie: M('10751|16'), voteAverageGte: 6.8, votes: { movie: 1500 } } },
  // ---- holidays: more than one shelf each ----
  { id: 'thanksgiving-feast', title: 'The Feast', subtitle: 'Kitchens, dinner parties and too much food', group: 'seasonal', theme: 'harvest', label: 'Thanksgiving', priority: 45, window: { event: 'thanksgiving', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_THANKSGIVING_FEAST } },
  { id: 'thanksgiving-football', title: 'Thanksgiving Football', subtitle: 'The gridiron tradition, on and off the field', group: 'seasonal', theme: 'harvest', label: 'Thanksgiving', priority: 45, window: { event: 'thanksgiving', before: 14, after: 0 },
    source: { movie: M(), tv: M(), keywords: ['american football'], votes: { movie: 150, tv: 20 } } },
  { id: 'thanksgiving-family', title: 'Thanksgiving, Kids Edition', subtitle: 'Turkeys, pilgrims and the whole family on the sofa', group: 'seasonal', theme: 'harvest', label: 'Thanksgiving', kids: true, priority: 45, window: { event: 'thanksgiving', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_THANKS_FAMILY } },
  { id: 'black-friday-stay-home', title: 'Stay Home', subtitle: 'Skip the crowds: four days of couch, comfort and easy binges', group: 'seasonal', theme: 'blackfriday', label: 'Black Friday', window: { event: 'black-friday', before: 14, after: 0 },
    source: { movie: M(), tv: M(), titles: T_BLACK_FRIDAY_HOME } },
  { id: 'diwali-classics', title: 'Bollywood Classics', subtitle: 'The best-loved Hindi films of all time', group: 'seasonal', theme: 'diya', label: 'Diwali', window: { event: 'diwali', before: 12, after: 0 },
    source: { movie: M(), titles: T_BOLLYWOOD_CLASSICS } },
  { id: 'diwali-series', title: 'Hindi Series', subtitle: 'Dramas, thrillers and comedies from India', group: 'seasonal', theme: 'diya', label: 'Diwali', window: { event: 'diwali', before: 12, after: 0 },
    source: { tv: M(), languages: ['hi'], votes: { tv: 60 }, voteAverageGte: 7 } },
  { id: 'diwali-south', title: 'South Indian Blockbusters', subtitle: 'Tamil, Telugu, Malayalam and Kannada cinema', group: 'seasonal', theme: 'diya', label: 'Diwali', window: { event: 'diwali', before: 12, after: 0 },
    source: { movie: M(), titles: T_DIWALI_SOUTH } },
  { id: 'hanukkah-family', title: 'Hanukkah, Kids Edition', subtitle: 'Dreidels, gelt and gentle stories', group: 'seasonal', theme: 'lights', label: 'Hanukkah', kids: true, window: { event: 'hanukkah', before: 15, after: 0 },
    source: { movie: M(), tv: M(), titles: T_HANUKKAH_FAMILY } },
  { id: 'hanukkah-voices', title: 'Jewish Voices', subtitle: 'Comedy and drama from inside the culture', group: 'seasonal', theme: 'lights', label: 'Hanukkah', window: { event: 'hanukkah', before: 15, after: 0 },
    source: { movie: M(), tv: M(), titles: T_HANUKKAH_VOICES } },
  { id: 'veterans-docs', title: 'In Their Own Words', subtitle: 'Documentaries from the front and the homecoming', group: 'seasonal', theme: 'patriotic', label: 'Veterans Day', window: { from: '10-28', to: '11-11' }, day: { from: '11-11', to: '11-11' },
    source: { movie: M(), tv: M(), titles: T_VETERANS_DOCS } },
  { id: 'veterans-homecoming', title: 'Coming Home', subtitle: 'Life after the uniform', group: 'seasonal', theme: 'patriotic', label: 'Veterans Day', window: { from: '10-28', to: '11-11' }, day: { from: '11-11', to: '11-11' },
    source: { movie: M(), tv: M(), titles: T_VET_HOME } },
  { id: 'native-docs', title: 'Native Documentaries', subtitle: 'History and the present, in community voices', group: 'seasonal', theme: 'heritage', label: 'Native American Heritage Month', window: { from: '11-01', to: '11-30' },
    source: { movie: M(), tv: M(), titles: T_NATIVE_DOCS } },

  // ---------- genres & sub-genres ----------
  { id: 'superhero', title: 'Superheroes', subtitle: 'Capes, powers and origin stories', group: 'genres', source: { movie: M(), tv: M(), keywords: ['superhero'] } },
  { id: 'animated', title: 'Animated Favourites', subtitle: 'Hand-drawn, stop-motion and CG', group: 'genres', kids: true, source: { movie: M('16'), tv: M('16'), votes: { movie: 800, tv: 200 } } },
  { id: 'romance', title: 'Romance', subtitle: 'Love stories, big and small', group: 'genres', source: { movie: M('10749'), tv: M('18'), keywords: ['romance'] } },
  { id: 'rom-com', title: 'Romantic Comedies', subtitle: 'Meet-cutes and happy endings', group: 'genres', source: { movie: M('10749,35'), votes: { movie: 400 } } },
  { id: 'mind-bending-scifi', title: 'Mind-Bending Sci-Fi', subtitle: 'Loops, simulations and twists', group: 'genres', source: { movie: M('878'), tv: M('10765'), keywords: ['time loop', 'alternate reality', 'parallel world', 'simulated reality', 'twist ending'] } },
  { id: 'true-crime', title: 'True Crime', subtitle: 'Real cases, real investigations', group: 'genres', source: { movie: M('99,80'), tv: M('99,80'), votes: { movie: 80, tv: 20 } } },
  { id: 'true-story', title: 'Based on a True Story', subtitle: 'It really happened', group: 'genres', source: { movie: M(), tv: M(), keywords: ['based on true story', 'based on a true story'] } },
  { id: 'anime', title: 'Anime', subtitle: 'Japanese animation, films and series', group: 'genres', source: { movie: M('16'), tv: M('16'), keywords: ['anime'], languages: ['ja'] } },
  { id: 'anime-action', title: 'Anime: Action & Battle', subtitle: 'Sword fights, mechs and tournament arcs', group: 'genres', source: { movie: M('16,28'), tv: M('16,10759'), keywords: ['anime'], languages: ['ja'], votes: { movie: 150, tv: 60 } } },
  { id: 'anime-fantasy', title: 'Anime: Fantasy & Isekai', subtitle: 'Other worlds, magic and quests', group: 'genres', source: { movie: M('16,14'), tv: M('16,10765'), keywords: ['anime'], languages: ['ja'], votes: { movie: 150, tv: 60 } } },
  { id: 'anime-slice', title: 'Anime: Slice of Life', subtitle: 'Small moments, beautifully drawn', group: 'genres', source: { movie: M('16'), tv: M('16'), keywords: ['slice of life'], languages: ['ja'], votes: { movie: 100, tv: 40 } } },
  { id: 'anime-essentials', title: 'Anime Essentials', subtitle: 'The ones everybody starts with', group: 'genres', source: { movie: M(), tv: M(), titles: T_ANIME_ESSENTIALS, languages: ['ja'] } },
  { id: 'anime-scifi', title: 'Anime: Sci-Fi & Mecha', subtitle: 'Giant robots, cyberpunk and space', group: 'genres', source: { movie: M('16,878'), tv: M('16,10765'), keywords: ['mecha'], languages: ['ja'], votes: { movie: 100, tv: 40 } } },
  { id: 'anime-comedy', title: 'Anime: Comedy', subtitle: 'Gag-a-minute and gloriously silly', group: 'genres', source: { movie: M('16,35'), tv: M('16,35'), keywords: ['anime'], languages: ['ja'], votes: { movie: 100, tv: 40 } } },
  { id: 'anime-drama', title: 'Anime: Drama & Romance', subtitle: 'Big feelings, beautifully drawn', group: 'genres', source: { movie: M('16,18'), tv: M('16,18'), keywords: ['anime'], languages: ['ja'], votes: { movie: 100, tv: 40 } } },
  { id: 'anime-mystery', title: 'Anime: Mystery & Thriller', subtitle: 'Mind games, murders and secrets', group: 'genres', source: { movie: M('16,9648'), tv: M('16,9648'), keywords: ['anime'], languages: ['ja'], votes: { movie: 100, tv: 40 } } },
  { id: 'anime-sports', title: 'Anime: Sports', subtitle: 'Volleyball, basketball and every last point', group: 'genres', source: { movie: M('16'), tv: M('16'), keywords: ['sports'], languages: ['ja'], votes: { movie: 50, tv: 30 } } },
  { id: 'anime-films', title: 'Anime Films', subtitle: 'Feature-length, from Ghibli to Shinkai', group: 'genres', source: { movie: M('16'), keywords: ['anime'], languages: ['ja'], votes: { movie: 300 } } },
  { id: 'kids-family', title: 'Kids & Family', subtitle: 'For the whole household', group: 'genres', kids: true, source: { movie: M('10751'), tv: M('10751|10762'), votes: { movie: 500, tv: 80 } } },
  { id: 'documentaries', title: 'Acclaimed Documentaries', subtitle: 'True stories, well told', group: 'genres', source: { movie: M('99'), tv: M('99'), voteAverageGte: 7, votes: { movie: 150, tv: 40 } } },
  { id: 'stand-up', title: 'Stand-Up Comedy', subtitle: 'One mic, one hour', group: 'genres', source: { movie: M('35'), tv: M('35'), keywords: ['stand-up comedy', 'stand up comedy'], votes: { movie: 50, tv: 20 } } },
  { id: 'limited-series', title: 'Binge-Worthy Limited Series', subtitle: 'One story, one season', group: 'genres', source: { tv: M(), keywords: ['miniseries', 'mini-series', 'limited series'], voteAverageGte: 7, votes: { tv: 150 } } },
  { id: 'heist', title: 'Heists & Capers', subtitle: 'The plan, the crew, the twist', group: 'genres', source: { movie: M(), tv: M(), keywords: ['heist'] } },
  { id: 'spy', title: 'Spies & Espionage', subtitle: 'Double agents and dead drops', group: 'genres', source: { movie: M(), tv: M(), keywords: ['spy', 'espionage'] } },
  { id: 'disaster', title: 'Disaster Movies', subtitle: 'Earthquakes, storms and asteroids', group: 'genres', source: { movie: M('28|53|878|12'), keywords: ['disaster', 'natural disaster'] } },
  { id: 'survival', title: 'Survival Stories', subtitle: 'Stranded, lost, and still standing', group: 'genres', source: { movie: M(), tv: M(), keywords: ['survival'] } },
  { id: 'martial-arts', title: 'Martial Arts', subtitle: 'Kung fu, choreography and grit', group: 'genres', source: { movie: M('28'), tv: M('10759'), keywords: ['martial arts', 'kung fu'] } },
  { id: 'westerns', title: 'Westerns', subtitle: 'Dust, horses and long shadows', group: 'genres', source: { movie: M('37'), tv: M('37'), votes: { movie: 300, tv: 50 } } },
  { id: 'war', title: 'War Stories', subtitle: 'The front line and those who came home', group: 'genres', source: { movie: M('10752'), tv: M('10768'), votes: { movie: 400, tv: 80 } } },
  { id: 'sports-dramas', title: 'Sports Dramas', subtitle: 'Underdogs, comebacks, final whistles', group: 'genres', kids: true, source: { movie: M('18'), tv: M('18'), keywords: ['sports', 'sport', 'boxing', 'basketball', 'american football'] } },
  { id: 'musicals', title: 'Musicals', subtitle: 'Everybody sing', group: 'genres', kids: true, source: { movie: M('10402'), tv: M('10402|35|18'), keywords: ['musical'], votes: { movie: 300, tv: 50 } } },
  { id: 'slasher', title: 'Slashers', subtitle: 'Masks, final girls and sequels', group: 'genres', source: { movie: M('27'), tv: M(), keywords: ['slasher'] } },
  { id: 'supernatural-horror', title: 'Supernatural Horror', subtitle: 'Ghosts, demons and curses', group: 'genres', source: { movie: M('27'), keywords: ['supernatural', 'demon', 'possession'] } },
  { id: 'psych-thrillers', title: 'Psychological Thrillers', subtitle: 'Trust no one — least of all yourself', group: 'genres', source: { movie: M('53'), tv: M('9648|18|80'), keywords: ['psychological thriller'] } },
  { id: 'space', title: 'Lost in Space', subtitle: 'Stations, starships and the void', group: 'genres', source: { movie: M('878'), tv: M('10765'), keywords: ['space travel', 'outer space', 'space', 'astronaut'] } },
  { id: 'time-travel', title: 'Time Travel', subtitle: 'Paradoxes welcome', group: 'genres', source: { movie: M(), tv: M(), keywords: ['time travel'] } },
  { id: 'dystopian', title: 'Dystopian Futures', subtitle: 'After the fall', group: 'genres', source: { movie: M(), tv: M(), keywords: ['dystopia', 'post-apocalyptic future'] } },
  { id: 'cyberpunk', title: 'Cyberpunk', subtitle: 'Neon, implants and megacorps', group: 'genres', source: { movie: M(), tv: M(), keywords: ['cyberpunk'], votes: { movie: 200, tv: 50 } } },
  { id: 'fantasy-epics', title: 'Fantasy Epics', subtitle: 'Kingdoms, dragons and long quests', group: 'genres', source: { movie: M('14'), tv: M('10765'), keywords: ['epic', 'sword and sorcery', 'high fantasy', 'dragon'], votes: { movie: 1500, tv: 300 } } },
  { id: 'period-dramas', title: 'Period Dramas', subtitle: 'Corsets, courts and country houses', group: 'genres', source: { movie: M('18,36'), tv: M('18'), keywords: ['period drama', 'costume drama'], votes: { movie: 300, tv: 60 } } },
  { id: 'legal', title: 'Courtroom & Legal', subtitle: 'Objection!', group: 'genres', source: { movie: M('18|80|53'), tv: M('18|80'), keywords: ['courtroom', 'lawyer', 'legal drama'] } },
  { id: 'medical', title: 'Medical Dramas', subtitle: 'Scrubs, surgeons and long shifts', group: 'genres', source: { movie: M('18'), tv: M('18'), keywords: ['hospital', 'medical drama', 'doctor'] } },
  { id: 'political', title: 'Political Thrillers', subtitle: 'Power, scandal and the corridors', group: 'genres', source: { movie: M('53|18'), tv: M('18|10768'), keywords: ['politics', 'political thriller', 'conspiracy'] } },
  { id: 'coming-of-age', title: 'Coming of Age', subtitle: 'The summer everything changed', group: 'genres', source: { movie: M(), tv: M(), keywords: ['coming of age'] } },
  { id: 'teen', title: 'Teen Favourites', subtitle: 'High school, first loves, big feelings', group: 'genres', source: { movie: M('35|18|10749'), tv: M('35|18'), keywords: ['teenager', 'high school'] } },
  { id: 'workplace-comedy', title: 'Workplace Comedies', subtitle: 'Nine to five, laughing', group: 'genres', source: { movie: M('35'), tv: M('35'), keywords: ['workplace comedy', 'workplace', 'office'] } },
  { id: 'dark-comedy', title: 'Dark Comedies', subtitle: 'Laughing when you shouldn’t', group: 'genres', source: { movie: M('35'), tv: M('35'), keywords: ['dark comedy', 'black comedy'] } },
  { id: 'satire', title: 'Satire', subtitle: 'Sharp, funny, a little too true', group: 'genres', source: { movie: M('35'), tv: M('35'), keywords: ['satire', 'political satire'] } },
  { id: 'mockumentary', title: 'Mockumentaries', subtitle: 'Talking heads, straight faces', group: 'genres', source: { movie: M('35'), tv: M('35'), keywords: ['mockumentary'], votes: { movie: 150, tv: 50 } } },
  { id: 'nature-docs', title: 'Nature & Wildlife', subtitle: 'The planet, up close', group: 'genres', kids: true, source: { movie: M('99'), tv: M('99'), keywords: ['nature', 'wildlife', 'animal'], votes: { movie: 50, tv: 20 } } },
  { id: 'music-docs', title: 'Music Documentaries', subtitle: 'Tours, studios and legends', group: 'genres', source: { movie: M('99'), tv: M('99'), keywords: ['music documentary', 'musician', 'concert film', 'concert', 'rock band'], votes: { movie: 60, tv: 20 } } },
  { id: 'food', title: 'Food & Cooking', subtitle: 'Chefs, kitchens and street food', group: 'genres', kids: true, source: { movie: M('99|35|18'), tv: M('99|10764'), keywords: ['food', 'cooking', 'chef'], votes: { movie: 80, tv: 20 } } },
  { id: 'travel', title: 'Travel & Adventure Docs', subtitle: 'Go somewhere without leaving', group: 'genres', source: { movie: M('99'), tv: M('99|10764'), keywords: ['travel', 'travelogue'], votes: { movie: 40, tv: 15 } } },
  { id: 'true-crime-docs', title: 'True-Crime Docuseries', subtitle: 'Cold cases and courtrooms', group: 'genres', source: { tv: M('99'), keywords: ['true crime'], votes: { tv: 20 } } },
  { id: 'reality-competition', title: 'Reality Competitions', subtitle: 'Challenges, eliminations, finales', group: 'genres', source: { tv: M('10764'), keywords: ['competition', 'reality competition', 'game show'], votes: { tv: 30 } } },
  { id: 'cooking-competition', title: 'Cooking Competitions', subtitle: 'Bake-offs and kitchen showdowns', group: 'genres', kids: true, source: { tv: M('10764'), keywords: ['cooking competition', 'cooking contest', 'baking'], votes: { tv: 15 } } },
  { id: 'k-drama', title: 'K-Dramas', subtitle: 'Korean series everyone’s talking about', group: 'genres', source: { tv: M('18'), languages: ['ko'], votes: { tv: 50 } } },
  { id: 'bollywood', title: 'Bollywood & Indian Cinema', subtitle: 'Hindi-language hits', group: 'genres', source: { movie: M(), tv: M(), languages: ['hi'], votes: { movie: 80, tv: 20 } } },
  { id: 'spanish', title: 'Spanish-Language Hits', subtitle: 'From Spain and Latin America', group: 'genres', source: { movie: M(), tv: M(), languages: ['es'], votes: { movie: 300, tv: 60 } } },
  { id: 'french', title: 'French Cinema & Series', subtitle: 'Bienvenue', group: 'genres', source: { movie: M(), tv: M(), languages: ['fr'], votes: { movie: 300, tv: 50 } } },
  { id: 'japanese-live', title: 'Japanese Live Action', subtitle: 'Films and dramas — no animation', group: 'genres', source: { movie: M('', { excludeGenres: [16] }), tv: M('', { excludeGenres: [16] }), languages: ['ja'], votes: { movie: 200, tv: 30 } } },
  { id: 'british-tv', title: 'British TV', subtitle: 'From the BBC, ITV and Channel 4', group: 'genres',
    source: { tv: M(), seeds: [{ kind: 'tv', title: 'Sherlock', year: 2010, take: 'network' }, { kind: 'tv', title: 'Broadchurch', year: 2013, take: 'network' }, { kind: 'tv', title: 'Derry Girls', year: 2018, take: 'network' }], votes: { tv: 100 } } },
  { id: 'nordic-noir', title: 'Nordic Noir', subtitle: 'Cold cases, colder landscapes', group: 'genres', source: { movie: M('80|53|9648'), tv: M('80|9648|18'), languages: ['sv', 'da', 'no', 'is', 'fi'], votes: { movie: 80, tv: 20 } } },

  // ---------- moods ----------
  { id: 'feel-good', title: 'Feel-Good Favourites', subtitle: 'Guaranteed to lift your evening', group: 'moods', kids: true, source: { movie: M('35|10751', { excludeGenres: [...DARK, 28, 10752] }), tv: M('35', { excludeGenres: [...DARK, ...TALK_NEWS, 16, 18, 10759, 10765] }), filmCert: 'PG-13', excludeKeywords: SOUR, voteAverageGte: 7, votes: { movie: 1500, tv: 300 } } },
  { id: 'edge-of-seat', title: 'Edge-of-Your-Seat', subtitle: 'Tension from the first minute', group: 'moods', source: { movie: M('53'), tv: M('9648|80'), voteAverageGte: 7, votes: { movie: 2000, tv: 300 } } },
  { id: 'tearjerkers', title: 'Tearjerkers', subtitle: 'Keep the tissues close', group: 'moods', source: { movie: M('18', { excludeGenres: [...DARK, 12, 28, 35, 10751] }), tv: M('18', { excludeGenres: [...DARK, 35, 10765] }), keywords: ['tearjerker', 'terminal illness', 'grief'] } },
  { id: 'cozy', title: 'Cozy Watches', subtitle: 'Blanket, tea, small towns', group: 'moods', kids: true, source: { movie: M('10749|10751', { excludeGenres: DARK }), tv: M('35', { requireGenres: [10751], excludeGenres: DARK }), filmCert: 'PG-13', excludeKeywords: SOUR, keywords: ['cozy', 'comforting', 'heartwarming', 'bakery', 'baking', 'wholesome'], voteAverageGte: 6.5 } },
  { id: 'mind-bending', title: 'Mind-Bending', subtitle: 'You’ll want to rewatch the ending', group: 'moods', source: { movie: M('', { excludeGenres: [16] }), tv: M(), keywords: ['twist ending', 'nonlinear timeline', 'unreliable narrator', 'dream'], voteAverageGte: 7, votes: { movie: 1500, tv: 200 } } },
  { id: 'inspiring', title: 'Inspiring Stories', subtitle: 'Underdogs and triumphs', group: 'moods', kids: true, source: { movie: M('18', { excludeGenres: [...DARK, 14, 28, 37, 878, 10752] }), keywords: ['inspirational', 'underdog', 'perseverance'], voteAverageGte: 7 } },
  { id: 'laugh-out-loud', title: 'Laugh-Out-Loud Comedies', subtitle: 'The big laughs', group: 'moods', source: { movie: M('35', { excludeGenres: [18, 27] }), tv: M('35', { excludeGenres: [18, ...TALK_NEWS] }), voteAverageGte: 7, votes: { movie: 2500, tv: 500 } } },

  // ---------- occasions ----------
  { id: 'date-night', title: 'Date Night', subtitle: 'Something you’ll both like', group: 'occasions', source: { movie: M('10749|35', { excludeGenres: [16, 10751, 27] }), voteAverageGte: 6.8, votes: { movie: 2000 } } },
  { id: 'family-night', title: 'Family Movie Night', subtitle: 'Popcorn for everyone', group: 'occasions', kids: true, source: { movie: M('10751'), voteAverageGte: 7, votes: { movie: 2000 } } },
  { id: 'background', title: 'Background-Friendly', subtitle: 'Easy half-hours to have on', group: 'occasions', source: { tv: M('35|10764'), runtime: { lte: 35 }, votes: { tv: 300 } } },
  { id: 'one-night-binge', title: 'One-Night Binge', subtitle: 'Finish it before bed — or close to it', group: 'occasions', source: { tv: M(), keywords: ['miniseries', 'mini-series'], voteAverageGte: 7.4, votes: { tv: 300 } } },
  { id: 'short-sweet', title: 'Short & Sweet', subtitle: 'Under 90 minutes', group: 'occasions', kids: true, source: { movie: M('', { excludeGenres: [27] }), runtime: { gte: 60, lte: 90 }, votes: { movie: 800 } } },
  { id: 'epic-3h', title: 'Epic Three-Hour Films', subtitle: 'Clear the evening', group: 'occasions', source: { movie: M(), runtime: { gte: 170 }, votes: { movie: 2000 } } },
  { id: 'comfort-rewatches', title: 'Comfort Rewatches', subtitle: 'Sitcoms you know by heart', group: 'occasions', source: { tv: M('35'), released: { lte: '2016-12-31' }, voteAverageGte: 7.5, votes: { tv: 1500 } } },

  // ---------- acclaim ----------
  { id: 'oscar-winners', title: 'Best Picture Winners', subtitle: 'Academy Award for Best Picture', group: 'acclaim', source: { movie: M(), award: 'best-picture' } },
  { id: 'festival-favourites', title: 'Festival Favourites', subtitle: 'Palme d’Or winners from Cannes', group: 'acclaim', source: { movie: M(), award: 'palme-dor' } },
  { id: 'critically-acclaimed', title: 'Critically Acclaimed', subtitle: 'Rated 8+ by thousands of viewers on TMDB', group: 'acclaim', source: { movie: M(), tv: M(), voteAverageGte: 8, votes: { movie: 3000, tv: 800 }, sortBy: 'popularity.desc' } },
  { id: 'cult-classics', title: 'Cult Classics', subtitle: 'Midnight movies with devoted fans', group: 'acclaim', source: { movie: M(), titles: CULT_CLASSICS } },
  { id: 'hidden-gems', title: 'Hidden Gems', subtitle: 'Loved by the few who found them', group: 'acclaim', source: { movie: M('', { excludeGenres: [99, 10402] }), tv: M('', { excludeGenres: [99, 10764, 10767] }), voteAverageGte: 7.5, votes: { movie: 200, tv: 80, lte: 1500 } } },

  // ---------- eras ----------
  { id: 'classics', title: 'Golden-Age Classics', subtitle: 'Before 1970 and still essential', group: 'eras', source: { movie: M(), released: { lte: '1969-12-31' }, voteAverageGte: 7.5, votes: { movie: 800 } } },
  decade('70s', 'The ’70s', 1970, 1979),
  decade('80s', 'The ’80s', 1980, 1989),
  decade('90s', 'The ’90s', 1990, 1999),
  decade('2000s', 'The 2000s', 2000, 2009),
  decade('2010s', 'The 2010s', 2010, 2019),

  // ---------- franchises & universes (TMDB collections read from a seed title; companies / keywords for the rest) ----------
  { id: 'mcu', title: 'Marvel Cinematic Universe', subtitle: 'The Infinity Saga and beyond', group: 'franchises', source: { movie: M(), tv: M(), companies: ['Marvel Studios'], keywords: ['marvel cinematic universe (mcu)', 'marvel cinematic universe'], order: 'release' } },
  { id: 'dc', title: 'DC', subtitle: 'Gotham, Metropolis and the multiverse', group: 'franchises', source: { movie: M(), tv: M(), owner: 'dc' } },
  { id: 'dc-tv', title: 'DC on TV', subtitle: 'The Arrowverse, the DCU and the animated classics', group: 'franchises', source: { tv: M(), keywords: ['arrowverse', 'dc universe (dcu)', 'dc animated universe (dcau)', 'dc extended universe (dceu)'], votes: { tv: 20 } } },
  { id: 'star-wars', title: 'Star Wars', subtitle: 'A long time ago, in order', group: 'franchises', source: STAR_WARS_FILMS },
  { id: 'star-wars-tv', title: 'Star Wars Series', subtitle: 'The Mandalorian, Andor and the animated saga', group: 'franchises', source: STAR_WARS_SERIES },
  { id: 'wizarding-world', title: 'Wizarding World', subtitle: 'Harry Potter and Fantastic Beasts', group: 'franchises', kids: true, source: { movie: M(), seeds: [{ kind: 'movie', title: "Harry Potter and the Philosopher's Stone", year: 2001, take: 'collection' }, { kind: 'movie', title: 'Fantastic Beasts and Where to Find Them', year: 2016, take: 'collection' }], order: 'release' } },
  { id: 'james-bond', title: 'James Bond', subtitle: 'Shaken, not stirred — since 1962', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'Dr. No', year: 1962, take: 'collection' }], order: 'release' } },
  { id: 'fast-furious', title: 'Fast & Furious', subtitle: 'Family, cars, physics optional', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'The Fast and the Furious', year: 2001, take: 'collection' }], order: 'release' } },
  { id: 'middle-earth', title: 'Middle-earth', subtitle: 'The Lord of the Rings and The Hobbit', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'The Lord of the Rings: The Fellowship of the Ring', year: 2001, take: 'collection' }, { kind: 'movie', title: 'The Hobbit: An Unexpected Journey', year: 2012, take: 'collection' }], order: 'release' } },
  { id: 'mission-impossible', title: 'Mission: Impossible', subtitle: 'Should you choose to accept it', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'Mission: Impossible', year: 1996, take: 'collection' }], order: 'release' } },
  { id: 'jurassic', title: 'Jurassic Park & World', subtitle: 'Life finds a way', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'Jurassic Park', year: 1993, take: 'collection' }, { kind: 'movie', title: 'Jurassic World', year: 2015, take: 'collection' }], order: 'release' } },
  { id: 'toy-story', title: 'Toy Story', subtitle: 'To infinity and beyond', group: 'franchises', kids: true, source: { movie: M(), seeds: [{ kind: 'movie', title: 'Toy Story', year: 1995, take: 'collection' }], order: 'release' } },
  { id: 'john-wick', title: 'John Wick', subtitle: 'Consequences', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'John Wick', year: 2014, take: 'collection' }], order: 'release' } },
  { id: 'indiana-jones', title: 'Indiana Jones', subtitle: 'It belongs in a museum', group: 'franchises', source: { movie: M(), seeds: [{ kind: 'movie', title: 'Raiders of the Lost Ark', year: 1981, take: 'collection' }], order: 'release' } },

  // ---------- studios ----------
  { id: 'a24', title: 'A24', subtitle: 'Distinctive, daring, much-discussed', group: 'studios', source: { movie: M(), tv: M(), owner: 'a24' } },
  { id: 'ghibli', title: 'Studio Ghibli', subtitle: 'Hand-drawn wonder from Japan', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'ghibli' } },
  { id: 'pixar', title: 'Pixar', subtitle: 'Every one a lamp-hop of joy', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'pixar' } },
  { id: 'marvel-studios', title: 'Marvel Studios', subtitle: 'From Iron Man on', group: 'studios', source: { movie: M(), tv: M(), owner: 'marvel' } },
  { id: 'lucasfilm', title: 'Lucasfilm', subtitle: 'Galaxies and adventurers', group: 'studios', source: { movie: M(), tv: M(), owner: 'lucasfilm' } },
  // studio tiles list everything the studio made (19 Dec 2026 live audit): Blumhouse was Horror|Thriller only (no BlacKkKlansman, Whiplash's
  // short), DreamWorks Animation only (no live-action How to Train Your Dragon 2025), Laika a hand-typed list (no Corpse Bride)
  { id: 'blumhouse', title: 'Blumhouse', subtitle: 'Small budgets, big screams', group: 'studios', source: { movie: M(), tv: M(), owner: 'blumhouse' } },
  { id: 'disney-animation', title: 'Walt Disney Animation', subtitle: 'The classics and the new classics', group: 'studios', kids: true, source: { movie: M('16'), tv: M('16'), owner: 'disneyanim' } },
  { id: 'dreamworks', title: 'DreamWorks Animation', subtitle: 'Ogres, dragons and pandas', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'dreamworks' } },
  { id: 'hbo-prestige', title: 'Prestige Drama', subtitle: 'The HBO school of television', group: 'studios', source: { tv: M('18|80|10765'), seeds: [{ kind: 'tv', title: 'The Sopranos', year: 1999, take: 'network', match: '^hbo' }, { kind: 'tv', title: 'Game of Thrones', year: 2011, take: 'network', match: '^hbo' }, { kind: 'tv', title: 'Succession', year: 2018, take: 'network', match: '^hbo' }, { kind: 'tv', title: 'The Wire', year: 2002, take: 'network', match: '^hbo' }], voteAverageGte: 8, votes: { tv: 500 } } },
  { id: 'natgeo', title: 'National Geographic', subtitle: 'See the planet as it is', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'natgeo', seeds: [{ kind: 'tv', title: 'Life Below Zero', year: 2013, take: 'network', match: '^(national geographic|nat geo)' }, { kind: 'tv', title: 'Genius', year: 2017, take: 'network', match: '^(national geographic|nat geo)' }, { kind: 'tv', title: 'Wicked Tuna', year: 2012, take: 'network', match: '^(national geographic|nat geo)' }], votes: { movie: 30, tv: 15 } } },
  { id: 'neon-hits', title: 'NEON Essentials', subtitle: 'Parasite, Anora, Longlegs and the rest', group: 'studios', source: { movie: M(), titles: NEON_HITS } },
  { id: 'neon', title: 'More from NEON', subtitle: 'Festival darlings and bold debuts', group: 'studios', source: { movie: M(), tv: M(), owner: 'neon' } },
  { id: 'warner', title: 'Warner Bros.', subtitle: 'A century of the movies', group: 'studios', source: { movie: M(), tv: M(), owner: 'warner' } },
  { id: 'universal', title: 'Universal Pictures', subtitle: 'The world’s oldest studio, still turning', group: 'studios', source: { movie: M(), tv: M(), owner: 'universal' } },
  { id: 'paramount-pictures', title: 'Paramount Pictures', subtitle: 'Over a hundred years under one mountain', group: 'studios', source: { movie: M(), tv: M(), owner: 'paramountpics' } },
  { id: 'sony', title: 'Sony Pictures', subtitle: 'Columbia, TriStar, Screen Gems and Animation', group: 'studios', source: { movie: M(), tv: M(), owner: 'sony' } },
  { id: 'fox', title: '20th Century', subtitle: 'Fanfare, searchlights, then the film', group: 'studios', source: { movie: M(), tv: M(), owner: 'fox' } },
  { id: 'searchlight', title: 'Searchlight Pictures', subtitle: 'Character-driven, award-hungry', group: 'studios', source: { movie: M(), tv: M(), owner: 'searchlight' } },
  { id: 'lionsgate', title: 'Lionsgate', subtitle: 'Bold, mid-budget, franchise-making', group: 'studios', source: { movie: M(), tv: M(), owner: 'lionsgate' } },
  { id: 'mgm', title: 'MGM', subtitle: 'Ars gratia artis', group: 'studios', source: { movie: M(), tv: M(), owner: 'mgm' } },
  { id: 'illumination', title: 'Illumination', subtitle: 'Big laughs, little yellow helpers', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'illumination' } },
  { id: 'amblin', title: 'Amblin Entertainment', subtitle: 'Wonder, with a bike silhouette', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'amblin' } },
  { id: 'disney-animation-studios', title: 'Walt Disney Animation Studios', subtitle: 'Hand-drawn classics to Frozen', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'disneyanim' } },
  { id: 'new-line', title: 'New Line Cinema', subtitle: 'Middle-earth, horror and big comedies', group: 'studios', source: { movie: M(), tv: M(), owner: 'newline' } },
  { id: 'miramax', title: 'Miramax', subtitle: 'The indie that took over the Oscars', group: 'studios', source: { movie: M(), tv: M(), owner: 'miramax' } },
  { id: 'castle-rock', title: 'Castle Rock Entertainment', subtitle: 'Stephen King country and modern classics', group: 'studios', source: { movie: M(), tv: M(), owner: 'castlerock' } },
  { id: 'blue-sky', title: 'Blue Sky Studios', subtitle: 'Ice Age, Rio and Robots', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'bluesky' } },
  { id: 'sony-animation', title: 'Sony Pictures Animation', subtitle: 'Spider-Verse, Hotel Transylvania, Mitchells', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'sonyanimation' } },
  { id: 'aardman', title: 'Aardman', subtitle: 'Wallace, Gromit and Shaun', group: 'studios', kids: true, source: { movie: M(), tv: M(), owner: 'aardman' } },
  { id: 'toho', title: 'Toho', subtitle: 'Godzilla, Kurosawa and a century of Japanese film', group: 'studios', source: { movie: M(), tv: M(), owner: 'toho' } },
  { id: 'laika', title: 'Laika', subtitle: 'Stop-motion, stitched by hand', group: 'studios', kids: true, source: { movie: M(), owner: 'laika' } },
  { id: 'legendary', title: 'Legendary', subtitle: 'Epic scale, monsters included', group: 'studios', source: { movie: M(), tv: M(), owner: 'legendary' } },
  { id: 'focus', title: 'Focus Features', subtitle: 'Cinema for the curious', group: 'studios', source: { movie: M(), tv: M(), owner: 'focus' } },
  { id: 'fx', title: 'FX', subtitle: 'Fearless television', group: 'studios', source: { tv: M(), seeds: [{ kind: 'tv', title: 'Fargo', year: 2014, take: 'network', match: '^fx' }, { kind: 'tv', title: "It's Always Sunny in Philadelphia", year: 2005, take: 'network', match: '^fx' }, { kind: 'tv', title: 'American Horror Story', year: 2011, take: 'network', match: '^fx' }, { kind: 'tv', title: 'Atlanta', year: 2016, take: 'network', match: '^fx' }], votes: { tv: 50 } } },
  { id: 'amc', title: 'AMC', subtitle: 'Prestige on cable', group: 'studios', source: { tv: M(), seeds: [{ kind: 'tv', title: 'Breaking Bad', year: 2008, take: 'network', match: '^amc' }, { kind: 'tv', title: 'The Walking Dead', year: 2010, take: 'network', match: '^amc' }, { kind: 'tv', title: 'Mad Men', year: 2007, take: 'network', match: '^amc' }], votes: { tv: 50 } } },
  { id: 'showtime', title: 'Showtime', subtitle: 'Dark, daring, serialized', group: 'studios', source: { tv: M(), seeds: [{ kind: 'tv', title: 'Dexter', year: 2006, take: 'network', match: '^showtime' }, { kind: 'tv', title: 'Homeland', year: 2011, take: 'network', match: '^showtime' }, { kind: 'tv', title: 'Billions', year: 2016, take: 'network', match: '^showtime' }], votes: { tv: 50 } } },
  { id: 'starz', title: 'Starz', subtitle: 'Bold stories, big swings', group: 'studios', source: { tv: M(), seeds: [{ kind: 'tv', title: 'Outlander', year: 2014, take: 'network', match: '^starz' }, { kind: 'tv', title: 'Power', year: 2014, take: 'network', match: '^starz' }, { kind: 'tv', title: 'Spartacus', year: 2010, take: 'network', match: '^starz' }], votes: { tv: 50 } } },
  { id: 'bbc', title: 'BBC', subtitle: 'British television at its best', group: 'studios', source: { tv: M(), seeds: [{ kind: 'tv', title: 'Doctor Who', year: 2005, take: 'network', match: '^(bbc|cbbc|cbeebies)' }, { kind: 'tv', title: 'Top Gear', year: 2002, take: 'network', match: '^(bbc|cbbc|cbeebies)' }, { kind: 'tv', title: 'Fleabag', year: 2016, take: 'network', match: '^(bbc|cbbc|cbeebies)' }, { kind: 'tv', title: 'Detectorists', year: 2014, take: 'network', match: '^(bbc|cbbc|cbeebies)' }, { kind: 'tv', title: 'Horrible Histories', year: 2009, take: 'network', match: '^(bbc|cbbc|cbeebies)' }], votes: { tv: 50 } } },
  { id: 'adult-swim', title: 'Adult Swim', subtitle: 'Late-night weird, in cartoon form', group: 'studios', source: { tv: M(), seeds: [{ kind: 'tv', title: 'Rick and Morty', year: 2013, take: 'network', match: '^adult swim' }, { kind: 'tv', title: 'The Venture Bros.', year: 2003, take: 'network', match: '^adult swim' }, { kind: 'tv', title: 'Aqua Teen Hunger Force', year: 2000, take: 'network', match: '^adult swim' }], votes: { tv: 50 } } },
  { id: 'nickelodeon', title: 'Nickelodeon', subtitle: 'Kids first, always a little slimy', group: 'studios', kids: true, source: { tv: M(), seeds: [{ kind: 'tv', title: 'SpongeBob SquarePants', year: 1999, take: 'network', match: '^nick' }, { kind: 'tv', title: 'Avatar: The Last Airbender', year: 2005, take: 'network', match: '^nick' }, { kind: 'tv', title: 'PAW Patrol', year: 2013, take: 'network', match: '^nick' }, { kind: 'tv', title: "Blue's Clues", year: 1996, take: 'network', match: '^nick' }], votes: { tv: 50 } } },
  { id: 'cartoon-network', title: 'Cartoon Network', subtitle: 'Saturday morning, any day', group: 'studios', kids: true, source: { tv: M(), seeds: [{ kind: 'tv', title: 'Adventure Time', year: 2010, take: 'network', match: '^cartoon network' }, { kind: 'tv', title: 'Steven Universe', year: 2013, take: 'network', match: '^cartoon network' }, { kind: 'tv', title: 'The Powerpuff Girls', year: 1998, take: 'network', match: '^cartoon network' }], votes: { tv: 50 } } },
];

const BY_ID = new Map(COLLECTIONS.map((c) => [c.id, c]));
/** collections that are not in the registry: the pages of tiles the server added on its own (tile-scout.ts), set by the BFF / the app */
let extraCollections: (id: string) => CollectionDef | undefined = () => undefined;
export function setExtraCollections(fn: (id: string) => CollectionDef | undefined): void {
  extraCollections = fn;
}
export const collectionById = (id: string): CollectionDef | undefined => BY_ID.get(id) ?? extraCollections(id);

/** The row id a collection renders as (`col-<id>`). */
export const collectionRowId = (id: string) => `col-${id}`;

/** the media kinds a collection is offered for */
export function kindsOf(c: CollectionDef): MediaKind[] {
  const out: MediaKind[] = [];
  if (c.source.movie) out.push('movie');
  if (c.source.tv) out.push('tv');
  return out;
}

// ---------- dates in America/Phoenix ----------

export interface LocalDay {
  y: number;
  m: number;
  d: number;
}

let fmt: Intl.DateTimeFormat | null | undefined;
/** the calendar day in America/Phoenix (UTC−7 all year: Arizona keeps standard time) */
// inWindow / daysUntilWindowOpens ask this for every collection on every check (hundreds of calls for one instant), and
// Intl.formatToParts is slow on a TV's CPU (~60 ms of a Fire Stick's cold Home): the last answers are kept per minute
const dayMemo = new Map<number, LocalDay>();
export function localDay(at: Date): LocalDay {
  const minute = Math.floor(at.getTime() / 60_000);
  if (!Number.isFinite(minute)) return computeLocalDay(at);
  const hit = dayMemo.get(minute);
  if (hit) return { ...hit };
  const l = computeLocalDay(at);
  if (dayMemo.size >= 32) dayMemo.delete(dayMemo.keys().next().value as number);
  dayMemo.set(minute, l);
  return { ...l };
}
function computeLocalDay(at: Date): LocalDay {
  if (fmt === undefined) {
    try {
      fmt = new Intl.DateTimeFormat('en-US', { timeZone: COLLECTIONS_TZ, year: 'numeric', month: 'numeric', day: 'numeric' });
    } catch {
      fmt = null;
    }
  }
  if (fmt) {
    const parts = fmt.formatToParts(at);
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const y = n('year');
    const m = n('month');
    const d = n('day');
    if (y && m && d) return { y, m, d };
  }
  const t = new Date(at.getTime() - 7 * 3600_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export const dayKey = (l: LocalDay) => `${l.y}-${String(l.m).padStart(2, '0')}-${String(l.d).padStart(2, '0')}`;

const mmdd = (s: string) => {
  const [m, d] = s.split('-').map(Number);
  return m * 100 + d;
};

/** Is `at` (any instant) inside the annual window, judged on the America/Phoenix calendar day? Inclusive; wraps. */
export function inWindow(w: Window, at: Date): boolean {
  const l = localDay(at);
  if (isEventWindow(w)) {
    const today = dayNum(l.y, l.m, l.d);
    // a window can reach across New Year (Hanukkah, Ramadan, Lunar New Year): look at the neighbouring years' events too
    for (const y of [l.y - 1, l.y, l.y + 1]) for (const [a, b] of eventSpans(w.event, y)) if (today >= a - w.before && today <= b + w.after) return true;
    return false;
  }
  const today = l.m * 100 + l.d;
  const from = mmdd(w.from);
  const to = mmdd(w.to);
  return from <= to ? today >= from && today <= to : today >= from || today <= to;
}

/** A day (YYYY-MM-DD) inside a collection's window in `year` — for tests and the demo (`?date=`). */
export function sampleDayInWindow(c: CollectionDef, year: number): string {
  const w = c.window!;
  if (isEventWindow(w)) {
    // (the World Cup comes every four years: on 1 Jan 2027 neither this year nor the next had one, and the whole audit stopped)
    let y = year;
    while (!eventSpans(w.event, y).length && y < year + 4) y++;
    const span = eventSpans(w.event, y)[0]!;
    const d = fromDayNum(span[0]);
    return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  return `${year}-${w.from}`;
}

/** Days from `at` until this window next opens (0 when it is open now). */
export function daysUntilWindowOpens(w: Window, at: Date): number {
  if (inWindow(w, at)) return 0;
  const l = localDay(at);
  const today = dayNum(l.y, l.m, l.d);
  if (isEventWindow(w)) {
    let best = Infinity;
    for (const y of [l.y, l.y + 1]) for (const [a] of eventSpans(w.event, y)) if (a - w.before > today) best = Math.min(best, a - w.before - today);
    return best;
  }
  const [m, d] = w.from.split('-').map(Number);
  const next = dayNum(l.y, m!, d!);
  return next > today ? next - today : dayNum(l.y + 1, m!, d!) - today;
}

/** Where a holiday collection stands on a day: `live` its window is open; `until` days to its occasion's own day (0 on it); `opensIn` days
 * until the window opens (0 while open); `passed` the occasion is over but the window has not closed yet (Christmas 26-31 Dec). */
export interface OccasionTiming {
  live: boolean;
  until: number;
  opensIn: number;
  passed: boolean;
  /** how many days the occasion itself lasts (Christmas 1, Hanukkah 8, Black History Month 29) */
  span: number;
}

/**
 * The day an event's card counts down to, from the first day of its span (season-calendar eventSpans): Diwali's span opens with
 * Dhanteras, two days before Diwali itself; Holi's with Holika Dahan, the evening before; Hanukkah and Passover begin at sundown
 * the evening before their first day (what every calendar shows as "begins").
 */
const OCCASION_DAY: Partial<Record<EventId, number>> = { diwali: 2, holi: 1, hanukkah: -1, passover: -1 };

/** the windows' openings around `today` as absolute day numbers: [window start, window end, occasion start, occasion end] */
function openings(c: CollectionDef, today: number): [number, number, number, number][] {
  const w = c.window!;
  const y = fromDayNum(today).y;
  const out: [number, number, number, number][] = [];
  if (isEventWindow(w)) {
    const lead = OCCASION_DAY[w.event] ?? 0;
    for (const yy of [y - 1, y, y + 1, y + 2]) for (const [a, b] of eventSpans(w.event, yy)) out.push([a - w.before, b + w.after, a + lead, b]);
  } else {
    const md = (s: string): [number, number] => s.split('-').map(Number) as [number, number];
    const [fm, fd] = md(w.from);
    const [tm, td] = md(w.to);
    const wraps = mmdd(w.from) > mmdd(w.to);
    for (const yy of [y - 1, y, y + 1]) {
      const start = dayNum(yy, fm, fd);
      const end = dayNum(wraps ? yy + 1 : yy, tm, Math.min(td, daysIn(wraps ? yy + 1 : yy, tm)));
      const d = c.day ?? w;
      const [am, ad] = md(d.from);
      const [bm, bd] = md(d.to);
      // the occasion's day inside this opening (the 1st of January sits in the year after a window that opens on 26 Dec)
      let occ: [number, number] | undefined;
      for (const oy of [yy, yy + 1]) {
        const a = dayNum(oy, am, Math.min(ad, daysIn(oy, am)));
        let b = dayNum(oy, bm, Math.min(bd, daysIn(oy, bm)));
        if (b < a) b = dayNum(oy + 1, bm, Math.min(bd, daysIn(oy + 1, bm)));
        if (a >= start && b <= end) {
          occ = [a, b];
          break;
        }
      }
      out.push([start, end, ...(occ ?? [start, end])]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}
const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** How far `at` (its America/Phoenix day) is from a holiday collection's occasion. Undefined for collections with no window. */
export function occasionTiming(c: CollectionDef, at: Date): OccasionTiming | undefined {
  if (!c.window) return undefined;
  const l = localDay(at);
  const today = dayNum(l.y, l.m, l.d);
  const all = openings(c, today);
  const cur = all.find(([s, e]) => today >= s && today <= e);
  if (cur) return { live: true, until: Math.max(0, cur[2] - today), opensIn: 0, passed: today > cur[3], span: cur[3] - cur[2] + 1 };
  const next = all.find(([s]) => s > today);
  if (!next) return undefined;
  return { live: false, until: next[2] - today, opensIn: next[0] - today, passed: false, span: next[3] - next[2] + 1 };
}

/**
 * "Today" for collections: `?date=YYYY-MM-DD` (testing seasons) is read as noon in America/Phoenix; anything else
 * (absent, malformed) is `fallback`.
 */
export function parseDateOverride(v: string | null | undefined, fallback: Date): Date {
  const m = v?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return fallback;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 19, 0, 0); // 12:00 UTC−7
  const d = new Date(t);
  return Number.isNaN(t) || d.getUTCMonth() !== Number(m[2]) - 1 ? fallback : d;
}

// ---------- availability, rotation ----------

export interface AudienceOptions {
  kids?: boolean;
  /** Movies ('movie') / Shows ('tv') pages: only collections offered for that kind */
  kind?: MediaKind;
}

/** Collections a profile may see at `at`: seasonal ones only in their window; kids only `kids: true` ones. */
export function availableCollections(at: Date, o: AudienceOptions = {}): CollectionDef[] {
  return COLLECTIONS.filter((c) => (!c.window || inWindow(c.window, at)) && (!o.kids || c.kids) && (!o.kind || kindsOf(c).includes(o.kind)));
}

/** the seasonal collections live at `at` (Home shows them near the top) */
export function seasonalNow(at: Date, o: AudienceOptions = {}): CollectionDef[] {
  return availableCollections(at, o).filter((c) => !!c.window);
}

/** how strongly a live seasonal collection leads: explicit `priority`, else the shorter / more specific its window, the higher */
export function seasonPriority(c: CollectionDef): number {
  if (c.priority !== undefined) return c.priority;
  const w = c.window;
  if (!w) return 0;
  let len: number;
  if (isEventWindow(w)) {
    const [a, b] = eventSpans(w.event, 2026)[0] ?? [0, 0];
    len = b - a + 1 + w.before + w.after;
  } else {
    const [fm, fd] = w.from.split('-').map(Number);
    const [tm, td] = w.to.split('-').map(Number);
    len = Math.round((((tm! * 31 + td!) - (fm! * 31 + fd!) + 372) % 372) * (30.4 / 31)) + 1;
  }
  // a holiday week beats a month beats a season; between two of the same kind the shorter (more specific) one leads
  return (len <= 21 ? 50 : len <= 45 ? 30 : 10) + (1 - Math.min(len, 90) / 90);
}

/** the theme that leads when several seasonal collections are live: highest priority, the later one in the registry on a tie */
export function leadTheme(live: readonly CollectionDef[], at?: Date): SeasonTheme | undefined {
  let best: CollectionDef | undefined;
  // equal priority: the occasion whose day comes first leads (Christmas over New Year from 18 Dec, when both are open)
  const soon = (c: CollectionDef) => (at ? occasionTiming(c, at)?.until ?? Infinity : 0);
  for (const c of live) {
    if (!c.theme) continue;
    if (!best) { best = c; continue; }
    const d = seasonPriority(c) - seasonPriority(best);
    if (d > 0 || (d === 0 && soon(c) <= soon(best))) best = c;
  }
  return best?.theme;
}

/** the decoration theme of the season at `at`, if any */
export function themeNow(at: Date, o: AudienceOptions = {}): SeasonTheme | undefined {
  return leadTheme(seasonalNow(at, o), at);
}

/** 32-bit FNV-1a */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function seededShuffle<T>(xs: T[], seed: string): T[] {
  let a = hash32(seed) || 1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = xs.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface RotationOptions extends AudienceOptions {
  /** the profile asking. Ignored for the order since 11 Dec: every profile, on every install, gets the same rows on the same day
   *  (Edison: the shared rows should match between his Home and a friend's) */
  profileId?: string;
  /** how many to pick */
  count: number;
}

/**
 * A stable daily rotation of the non-seasonal collections: the same list all day (America/Phoenix) for everyone (every profile, every
 * install), a different one tomorrow. Groups are interleaved (genre, mood, occasion, acclaim, era, franchise,
 * studio …) so a day never shows six franchise hubs in a row.
 */
export function rotation(at: Date, o: RotationOptions): CollectionDef[] {
  const pool = availableCollections(at, o).filter((c) => !c.window);
  const seed = `${dayKey(localDay(at))}||${o.kind ?? 'all'}`;
  const byGroup = new Map<CollectionGroup, CollectionDef[]>();
  for (const c of seededShuffle(pool, seed)) byGroup.set(c.group, [...(byGroup.get(c.group) ?? []), c]);
  const groups = seededShuffle([...byGroup.keys()], `${seed}|groups`);
  const out: CollectionDef[] = [];
  while (out.length < Math.min(o.count, pool.length)) {
    for (const g of groups) {
      const next = byGroup.get(g)!.shift();
      if (next && out.length < o.count) out.push(next);
    }
  }
  return out;
}

/** Collections for the hub page, grouped (kids: only kid-safe ones), optionally filtered by a search string. */
export function hubGroups(at: Date, o: AudienceOptions & { query?: string } = {}): { group: (typeof GROUPS)[number]; items: CollectionDef[] }[] {
  const q = (o.query ?? '').trim().toLowerCase();
  const all = availableCollections(at, o).filter((c) => !q || `${c.title} ${c.subtitle} ${c.group}`.toLowerCase().includes(q));
  return GROUPS.map((group) => ({ group, items: all.filter((c) => c.group === group.id) })).filter((g) => g.items.length);
}

/**
 * Page-level dedupe for rows that load after the page (lazy collection rows): a title may appear in at most `maxRows`
 * rows; a row left with fewer than `minPerRow` titles is dropped (null). `uses` (title id → rows) is updated in place.
 */
export function capForPage<T extends { title: { id: string } }>(items: T[], uses: Map<string, number>, rowKey: string, maxRows = 2, minPerRow = 4, limit = 20): T[] | null {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (out.length >= limit) break;
    const id = it.title.id;
    if (seen.has(id) || (uses.get(id) ?? 0) >= maxRows) continue;
    seen.add(id);
    out.push(it);
  }
  if (out.length < minPerRow) return null;
  for (const it of out) uses.set(it.title.id, (uses.get(it.title.id) ?? 0) + 1);
  void rowKey;
  return out;
}

/** Problems with the registry (tests): ids, windows, sources, kids flags. Empty = valid. */
export function validateRegistry(list: readonly CollectionDef[] = COLLECTIONS): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  const MMDD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  for (const c of list) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(c.id)) errs.push(`${c.id}: id must be kebab-case`);
    if (ids.has(c.id)) errs.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    if (!c.title.trim() || !c.subtitle.trim()) errs.push(`${c.id}: needs a title and a subtitle`);
    if (!GROUPS.some((g) => g.id === c.group)) errs.push(`${c.id}: unknown group ${c.group}`);
    if (!kindsOf(c).length) errs.push(`${c.id}: offered for neither films nor series`);
    const s = c.source;
    const drivers = [s.owner, s.providers?.length, s.keywords?.length, s.companies?.length, s.seeds?.length, s.titles?.length, s.award, s.languages?.length, s.runtime, s.voteAverageGte, s.released, s.movie?.genres, s.tv?.genres].filter(Boolean).length;
    if (!drivers) errs.push(`${c.id}: no source (it would just be "popular")`);
    if ((c.group === 'seasonal') !== !!c.window) errs.push(`${c.id}: seasonal collections (and only they) have a window`);
    if (c.window && !isEventWindow(c.window) && (!MMDD.test(c.window.from) || !MMDD.test(c.window.to))) errs.push(`${c.id}: window must be MM-DD`);
    if (c.window && isEventWindow(c.window) && (!(c.window.before >= 0) || !(c.window.after >= 0) || c.window.before + c.window.after > 60)) errs.push(`${c.id}: event window needs 0-60 days around the event`);
    if (s.owner !== undefined && !entityById(s.owner)) errs.push(`${c.id}: owner ${s.owner} is not in the ownership catalog`);
    else if (s.owner !== undefined && !companiesOf(s.owner, new Date()).length) errs.push(`${c.id}: owner ${s.owner} has no TMDB companies`);
    if (s.owner !== undefined && s.companies?.length) errs.push(`${c.id}: owner and a hand-typed company list (use one: the catalog)`);
    // a studio's titles come from the ownership catalog, never a hand-typed company list (a merger would leave it stale)
    if (c.group === 'studios' && s.companies?.length) errs.push(`${c.id}: studio rows take their companies from owners.ts (source.owner)`);
    if (s.titles?.some((t) => !t[1].trim() || t[2] < 1900)) errs.push(`${c.id}: curated title without a name / year`);
    if (s.votes?.lte !== undefined && (s.votes.lte <= (s.votes.movie ?? 0) || s.votes.lte <= (s.votes.tv ?? 0))) errs.push(`${c.id}: vote ceiling below its floor`);
    if (c.kids && (s.movie?.genres?.split(/[|,]/).includes('27') || s.tv?.genres?.split(/[|,]/).includes('27'))) errs.push(`${c.id}: horror can't be kid-safe`);
  }
  return errs;
}
