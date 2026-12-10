// Fictional in-memory catalog for MockSource. Every title, person, league and channel here is invented.
import { proc } from '../../art/procedural';
import { classifyCredit, knownFor as knownForCredits, summarizePerson } from '../../../../shared/people';
import { FIXTURE_CREDITS, FIXTURE_PEOPLE } from './people-fixtures';
import type { Availability, Credit, Episode, Person, Profile, Season, SportsEvent, TitleDetail, TitleKind } from '../../../../shared/types';

export interface PersonSeed {
  id: string;
  name: string;
  knownFor: 'Acting' | 'Directing' | 'Sound';
  bio: string;
  born: string;
  birthday?: string;
  placeOfBirth?: string;
  alsoKnownAs?: string[];
  imdbId?: string;
}

const BASE_PEOPLE: PersonSeed[] = [
  { id: 'p-mara', name: 'Mara Okonkwo-Reyes', knownFor: 'Directing', born: '1979, Lagos', bio: 'Director and screenwriter known for patient, widescreen dramas about distance and return. Her films favour long takes, natural light and ensembles who barely raise their voices.' },
  { id: 'p-elias', name: 'Elias Thorne', knownFor: 'Acting', born: '1961, Aberdeen', birthday: '1961-03-14', placeOfBirth: 'Aberdeen, Scotland', alsoKnownAs: ['E. Thorne'], imdbId: 'nm0000002', bio: 'Character actor with a grey beard and a famously quiet screen presence; a regular in westerns and slow-burn thrillers for three decades.' },
  { id: 'p-priya', name: 'Priya Venkataraman', knownFor: 'Acting', born: '1988, Chennai', bio: 'Actor with short black hair and a precise, unsentimental style; moved from stage to screen with a run of tense corporate and political dramas.' },
  { id: 'p-theo', name: 'Theo Castellanos', knownFor: 'Acting', born: '2002, Valencia', bio: 'Curly-haired actor in his twenties who broke out as a teenage lead in a family adventure and now alternates comedies with genre work.' },
  { id: 'p-hana', name: 'Hana Morikawa', knownFor: 'Acting', born: '1972, Kyoto', bio: 'Actor with a signature silver bob, celebrated for restrained performances in family dramas and mysteries, and for the series Paper Lanterns.' },
  { id: 'p-tobias', name: 'Tobias Wren', knownFor: 'Directing', born: '1970, Bristol', bio: 'Genre director with a taste for practical effects, rain and neon.' },
  { id: 'p-adaeze', name: 'Adaeze Moreau', knownFor: 'Directing', born: '1984, Lyon', bio: 'Comedy director and former editor; her films run short and end on a laugh.' },
  { id: 'p-henrik', name: 'Henrik Lund-Castillo', knownFor: 'Directing', born: '1966, Bergen', bio: 'Documentarian and occasional thriller director.' },
  { id: 'p-amara', name: 'Amara Celestine', knownFor: 'Acting', born: '1990, Accra', bio: 'Lead actor across sci-fi and romance.' },
  { id: 'p-jonah', name: 'Jonah Whitlow', knownFor: 'Acting', born: '1983, Tulsa', bio: 'Supporting actor with a long list of sheriffs, detectives and fathers.' },
  { id: 'p-lucia', name: 'Lucia Ferrante', knownFor: 'Acting', born: '1995, Turin', bio: 'Actor and singer with a gift for comic timing.' },
  { id: 'p-soren', name: 'Soren Halvorsen', knownFor: 'Acting', born: '1976, Tromsø', bio: 'Stage-trained actor, frequent villain.' },
  { id: 'p-noor', name: 'Noor Haddad', knownFor: 'Acting', born: '1993, Amman', bio: 'Actor who moves easily between thrillers and family films.' },
  { id: 'p-ingrid', name: 'Ingrid Solberg', knownFor: 'Acting', born: '1958, Oslo', bio: 'Veteran actor and narrator of nature documentaries.' },
  { id: 'p-wes', name: 'Wes Callahan', knownFor: 'Acting', born: '1999, Galway', bio: 'Young actor known for animated voice work and comedies.' },
];

const PEOPLE: PersonSeed[] = [...BASE_PEOPLE, ...FIXTURE_PEOPLE];

/** episodes per `title|person|role` for TV credits (mock only) */
const EPISODES = new Map(FIXTURE_CREDITS.filter((c) => c.eps).map((c) => [`${c.title}|${c.person}|${c.role}`, c.eps!]));

type Seed = {
  id: string;
  kind: TitleKind;
  title: string;
  year: number;
  genres: string[];
  cert: string;
  runtime: number;
  score: number;
  pop: number;
  overview: string;
  av?: Availability['state'];
  progress?: number; // preparing progress
  badges?: string[];
  director: string;
  cast: [string, string][]; // [personId, character]
  seasons?: number;
  eps?: number;
  collection?: string;
  leavingInDays?: number;
  addedDaysAgo?: number;
  lang?: string;
  tagline?: string;
};

// [id, title, year, genres, cert, runtime, score, popularity, overview, availability...]
const S: Seed[] = [
  { id: 'm-meridian', kind: 'movie', title: 'The Long Meridian', year: 2026, genres: ['Drama', 'Sci-Fi'], cert: 'PG-13', runtime: 134, score: 8.6, pop: 980, av: 'ready', badges: ['4K', 'HDR10+', 'Dolby Vision', 'Atmos', 'CC', 'AD'], director: 'p-mara', cast: [['p-elias', 'Aurelio Vance'], ['p-priya', 'Dr. Sana Iyer'], ['p-theo', 'Kip Vance'], ['p-hana', 'Mother Superior Ren']], tagline: 'Every line on the map ends somewhere.', overview: 'A retired surveyor and his estranged son walk the length of an abandoned orbital tether line to deliver a letter that should have been sent thirty years ago.', addedDaysAgo: 3, collection: 'Meridian Cycle' },
  { id: 'm-ashfall', kind: 'movie', title: 'Ashfall', year: 2024, genres: ['Thriller', 'Drama'], cert: 'R', runtime: 118, score: 7.9, pop: 640, av: 'ondemand', director: 'p-mara', cast: [['p-priya', 'Inspector Mehra'], ['p-elias', 'Gordon Bell'], ['p-hana', 'Akiko Sato']], overview: 'When a volcano wakes above a mining town, an inspector has four days to find out who falsified the readings.', tagline: 'The mountain kept the receipts.' },
  { id: 'm-glasshouse', kind: 'movie', title: 'The Glasshouse', year: 2023, genres: ['Mystery', 'Thriller'], cert: 'PG-13', runtime: 109, score: 7.6, pop: 520, av: 'ready', badges: ['4K', 'HDR10+', 'CC'], director: 'p-tobias', cast: [['p-hana', 'Odile Vance'], ['p-soren', 'Mr. Pike'], ['p-noor', 'Leila']], overview: 'Six guests, one botanical conservatory, and a host who has not been seen since the orchids bloomed.', addedDaysAgo: 12 },
  { id: 'm-copper', kind: 'movie', title: 'Copper Canyon', year: 2021, genres: ['Western', 'Drama'], cert: 'R', runtime: 127, score: 7.4, pop: 410, av: 'ondemand', director: 'p-henrik', cast: [['p-elias', 'Marshal Abel Cray'], ['p-jonah', 'Deputy Ross'], ['p-theo', 'Billy Moss']], overview: 'An aging marshal escorts a young prisoner across a canyon owned by the man who wants them both dead.' },
  { id: 'm-lemon', kind: 'movie', title: 'Lemon Season', year: 2025, genres: ['Comedy', 'Drama', 'Family'], cert: 'PG', runtime: 98, score: 7.8, pop: 590, av: 'ready', badges: ['4K', 'CC'], director: 'p-adaeze', cast: [['p-lucia', 'Bea Lombardi'], ['p-theo', 'Nico'], ['p-hana', 'Aunt Michiko']], overview: 'Three generations, one failing lemon grove, and a summer of terrible business ideas.', addedDaysAgo: 6 },
  { id: 'm-temple', kind: 'movie', title: 'The Sunken Temple', year: 2022, genres: ['Adventure', 'Action'], cert: 'PG-13', runtime: 121, score: 7.1, pop: 700, av: 'ready', badges: ['4K', '8K', 'HDR10+', 'Atmos'], director: 'p-tobias', cast: [['p-amara', 'Dr. Eve Osei'], ['p-theo', 'Tomas'], ['p-soren', 'Van der Berg']], overview: 'A diving archaeologist races a salvage crew to a temple that only surfaces once a century.', collection: 'Temple Expeditions', leavingInDays: 6 },
  { id: 'm-bolt', kind: 'movie', title: 'Bolt & Fern', year: 2024, genres: ['Animation', 'Family', 'Comedy'], cert: 'G', runtime: 88, score: 8.0, pop: 760, av: 'ready', badges: ['4K', 'CC', 'AD'], director: 'p-adaeze', cast: [['p-wes', 'Bolt (voice)'], ['p-lucia', 'Fern (voice)'], ['p-ingrid', 'Grandmother Oak (voice)']], overview: 'A clockwork robot and a stubborn fern set out to find the sun after a storm knocks out the greenhouse lights.', addedDaysAgo: 20 },
  { id: 'm-cedar', kind: 'movie', title: 'Cedar & Salt', year: 2019, genres: ['Drama', 'Romance'], cert: 'PG-13', runtime: 112, score: 7.2, pop: 210, av: 'ready', director: 'p-mara', cast: [['p-amara', 'Iris'], ['p-soren', 'Henrik']], overview: 'A boatbuilder and a marine biologist share a winter on an island with one road.' },
  { id: 'm-lantern', kind: 'movie', title: 'The Ninth Lantern', year: 2022, genres: ['Fantasy', 'Adventure'], cert: 'PG', runtime: 116, score: 7.0, pop: 450, av: 'ready', badges: ['4K'], director: 'p-tobias', cast: [['p-theo', 'Wick'], ['p-ingrid', 'The Lamplighter']], overview: 'In a city lit by eight lanterns, an apprentice is told to find the ninth before the longest night.' },
  { id: 'm-halcyon', kind: 'movie', title: 'Halcyon Drift', year: 1997, genres: ['Sci-Fi', 'Thriller'], cert: 'R', runtime: 124, score: 7.7, pop: 380, av: 'ondemand', director: 'p-tobias', cast: [['p-elias', 'Captain Roy Hale'], ['p-ingrid', 'MOTHER (voice)']], overview: 'A salvage crew finds a derelict research ship still running a forty-year experiment.' },
  { id: 'm-vector', kind: 'movie', title: 'Vector Bloom', year: 1994, genres: ['Sci-Fi', 'Mystery'], cert: 'PG-13', runtime: 103, score: 7.3, pop: 260, av: 'ready', director: 'p-henrik', cast: [['p-soren', 'Dr. Albrecht'], ['p-jonah', 'Agent Doyle']], overview: 'Flowers that grow in perfect geometric spirals appear overnight across a farming county.', addedDaysAgo: 40 },
  { id: 'm-kilowatt', kind: 'movie', title: 'Kilowatt Kids', year: 1998, genres: ['Family', 'Comedy', 'Sci-Fi'], cert: 'PG', runtime: 92, score: 6.6, pop: 230, av: 'ondemand', director: 'p-adaeze', cast: [['p-wes', 'Danny'], ['p-jonah', 'Principal Gage']], overview: 'Four kids accidentally power their whole town with a science-fair battery and have to give it back.' },
  { id: 'm-driftwood', kind: 'movie', title: 'Driftwood Saints', year: 1996, genres: ['Crime', 'Noir', 'Drama'], cert: 'R', runtime: 131, score: 7.9, pop: 300, av: 'ready', director: 'p-henrik', cast: [['p-elias', 'Father Doyle'], ['p-soren', 'Lucky Mars']], overview: 'A waterfront priest hears one confession too many.' },
  { id: 'm-marrow', kind: 'movie', title: 'Marrowfield', year: 2021, genres: ['Horror', 'Mystery'], cert: 'R', runtime: 99, score: 6.8, pop: 350, av: 'ondemand', director: 'p-tobias', cast: [['p-noor', 'Ada Finch'], ['p-jonah', 'Sheriff Cole']], overview: 'The scarecrows in Marrowfield are moved every night. Nobody admits to moving them.' },
  { id: 'm-tessellate', kind: 'movie', title: 'Tessellate', year: 2023, genres: ['Mystery', 'Thriller'], cert: 'PG-13', runtime: 106, score: 7.5, pop: 480, av: 'ready', badges: ['4K', 'Dolby Vision'], director: 'p-mara', cast: [['p-priya', 'Mira Shah'], ['p-amara', 'Jo Okafor']], overview: 'A tile-setter restoring a museum floor finds a pattern that maps a crime.', addedDaysAgo: 2 },
  { id: 'm-basalt', kind: 'movie', title: 'Basalt', year: 2018, genres: ['Thriller', 'Action'], cert: 'R', runtime: 101, score: 6.9, pop: 330, av: 'ready', director: 'p-tobias', cast: [['p-soren', 'Kane'], ['p-noor', 'Rhea']], overview: 'Two climbers witness a murder halfway up a sea cliff.', leavingInDays: 9 },
  { id: 'm-inkwell', kind: 'movie', title: 'Inkwell Atlas', year: 2015, genres: ['Adventure', 'Family'], cert: 'PG', runtime: 111, score: 7.0, pop: 270, av: 'ready', director: 'p-adaeze', cast: [['p-theo', 'Young Rafe'], ['p-ingrid', 'Madam Lisle']], overview: 'A cartographer’s apprentice discovers that the maps she draws come true.' },
  { id: 'm-sundial', kind: 'movie', title: 'Sundial Street', year: 2020, genres: ['Comedy'], cert: 'PG-13', runtime: 91, score: 6.7, pop: 310, av: 'ready', director: 'p-adaeze', cast: [['p-lucia', 'Gina'], ['p-wes', 'Sid']], overview: 'Neighbours wage a summer-long war over whose clock is right.' },
  { id: 'm-hollow', kind: 'movie', title: 'Hollow Pines Radio', year: 1989, genres: ['Horror', 'Mystery'], cert: 'R', runtime: 94, score: 7.1, pop: 190, av: 'ondemand', director: 'p-henrik', cast: [['p-elias', 'DJ Hank Morrow']], overview: 'A late-night DJ takes a request from a caller who died in 1959.' },
  { id: 'm-polaris', kind: 'movie', title: 'Polaris Hotel', year: 2011, genres: ['Drama'], cert: 'PG-13', runtime: 118, score: 7.6, pop: 240, av: 'ready', director: 'p-mara', cast: [['p-hana', 'Mrs. Ito'], ['p-amara', 'June']], overview: 'The last week of a grand northern hotel, told through its staff.' },
  { id: 'm-saltgrass', kind: 'movie', title: 'Saltgrass', year: 2008, genres: ['Western'], cert: 'PG-13', runtime: 119, score: 7.2, pop: 200, av: 'ready', director: 'p-henrik', cast: [['p-elias', 'Jeb Hollis'], ['p-jonah', 'Sam Hollis']], overview: 'Brothers on opposite sides of a range war over a dried-up lake.' },
  { id: 'm-lighthouse', kind: 'movie', title: 'Lighthouse Protocol', year: 2025, genres: ['Thriller', 'Sci-Fi'], cert: 'PG-13', runtime: 113, score: 7.3, pop: 820, av: 'preparing', progress: 0.42, badges: ['4K', 'HDR10+', 'Atmos'], director: 'p-tobias', cast: [['p-priya', 'Commander Rao'], ['p-theo', 'Ensign Pell']], overview: 'An automated lighthouse begins warning ships about a storm that has not formed yet.' },
  { id: 'm-wren', kind: 'movie', title: 'Wren & the Weathervane', year: 2021, genres: ['Animation', 'Family', 'Fantasy'], cert: 'PG', runtime: 86, score: 7.4, pop: 420, av: 'ready', badges: ['CC', 'AD'], director: 'p-adaeze', cast: [['p-wes', 'Wren (voice)'], ['p-ingrid', 'North Wind (voice)']], overview: 'A small bird and a rusty weathervane decide which way the wind should blow.' },
  { id: 'm-nadia', kind: 'movie', title: 'Nine Bells for Nadia', year: 2017, genres: ['Romance', 'Drama'], cert: 'PG-13', runtime: 108, score: 7.0, pop: 220, av: 'ondemand', director: 'p-mara', cast: [['p-noor', 'Nadia'], ['p-soren', 'Emil']], overview: 'A bell-ringer and a clockmaker fall in love one hour at a time.' },
  { id: 'm-arithmetic', kind: 'movie', title: 'The Quiet Arithmetic', year: 2022, genres: ['Drama'], cert: 'PG', runtime: 102, score: 7.8, pop: 260, av: 'ready', director: 'p-mara', cast: [['p-hana', 'Professor Ueda'], ['p-theo', 'Leo']], overview: 'A retired mathematician tutors the boy who scratched her car.' },
  { id: 'm-mosaic', kind: 'movie', title: 'Mosaic Avenue', year: 2019, genres: ['Comedy', 'Romance'], cert: 'PG-13', runtime: 97, score: 6.9, pop: 280, av: 'ready', director: 'p-adaeze', cast: [['p-lucia', 'Tess'], ['p-amara', 'Rae']], overview: 'Two rival tile shops on one street. One wedding order.' },
  { id: 'm-redclay', kind: 'movie', title: 'Red Clay Requiem', year: 2014, genres: ['Crime', 'Drama'], cert: 'R', runtime: 126, score: 7.4, pop: 230, av: 'ondemand', director: 'p-henrik', cast: [['p-jonah', 'Detective Varga'], ['p-elias', 'Old Pruitt']], overview: 'A brickworks town buries a secret in its kilns.' },
  { id: 'm-cinderwick', kind: 'movie', title: 'Cinderwick', year: 2016, genres: ['Fantasy', 'Family'], cert: 'PG', runtime: 104, score: 6.8, pop: 240, av: 'ready', director: 'p-tobias', cast: [['p-wes', 'Pip'], ['p-ingrid', 'The Candlewitch']], overview: 'A candle-maker’s son lights a wick that will not go out.' },
  { id: 'm-overpass', kind: 'movie', title: 'Overpass', year: 2012, genres: ['Thriller'], cert: 'R', runtime: 96, score: 6.5, pop: 180, av: 'ready', director: 'p-tobias', cast: [['p-soren', 'Briggs'], ['p-noor', 'Officer Lane']], overview: 'Rush hour. A jammed overpass. A car that cannot stop.' },
  { id: 'm-grainfield', kind: 'movie', title: 'Grainfield Nocturne', year: 1993, genres: ['Mystery', 'Drama'], cert: 'PG-13', runtime: 114, score: 7.6, pop: 170, av: 'ready', director: 'p-henrik', cast: [['p-ingrid', 'Greta Lind'], ['p-elias', 'Pastor Hale']], overview: 'A pianist returns to her prairie hometown and hears her late father’s nocturne on the radio.' },
  { id: 'm-switchboard', kind: 'movie', title: 'The Velvet Switchboard', year: 1999, genres: ['Crime', 'Comedy'], cert: 'PG-13', runtime: 101, score: 7.2, pop: 250, av: 'ondemand', director: 'p-adaeze', cast: [['p-lucia', 'Dot'], ['p-jonah', 'Mr. Kessler']], overview: 'Telephone operators in a 1950s hotel run the smoothest con in the city.' },
  { id: 'm-lullaby', kind: 'movie', title: 'Low Orbit Lullaby', year: 2020, genres: ['Sci-Fi', 'Drama'], cert: 'PG', runtime: 110, score: 7.5, pop: 340, av: 'ready', badges: ['4K'], director: 'p-mara', cast: [['p-amara', 'Commander Ama'], ['p-hana', 'Mission Control']], overview: 'An astronaut records bedtime stories for her daughter from a station that is slowly falling.' },
  { id: 'm-fennel', kind: 'movie', title: 'Fennel & Frost', year: 2024, genres: ['Comedy'], cert: 'PG', runtime: 84, score: 6.9, pop: 360, av: 'ready', director: 'p-adaeze', cast: [['p-lucia', 'Fennel'], ['p-wes', 'Frost']], overview: 'Two chefs, one walk-in freezer, one very long New Year’s Eve.', addedDaysAgo: 1 },
  { id: 'm-riverine', kind: 'movie', title: 'Riverine', year: 2023, genres: ['Documentary'], cert: 'G', runtime: 82, score: 8.1, pop: 200, av: 'ready', badges: ['4K', 'HDR10+'], director: 'p-henrik', cast: [['p-ingrid', 'Narrator']], overview: 'One river, source to sea, filmed over four seasons.' },
  { id: 'm-weavers', kind: 'movie', title: 'The Atlas Weavers', year: 2019, genres: ['Documentary', 'History'], cert: 'PG', runtime: 95, score: 7.7, pop: 150, av: 'ondemand', director: 'p-henrik', cast: [['p-ingrid', 'Narrator']], overview: 'The women who hand-wove the first survey maps of the northern coast.' },
  { id: 'm-granite', kind: 'movie', title: 'Granite Hymn', year: 2013, genres: ['War', 'Drama'], cert: 'R', runtime: 138, score: 7.9, pop: 260, av: 'ready', director: 'p-henrik', cast: [['p-elias', 'Sergeant Moor'], ['p-soren', 'Lieutenant Aske']], overview: 'A mountain garrison holds a pass through a winter no one expected to survive.' },
  { id: 'm-allotment', kind: 'movie', title: 'Midnight Allotment', year: 2022, genres: ['Comedy'], cert: 'PG', runtime: 84, score: 6.8, pop: 210, av: 'ready', director: 'p-adaeze', cast: [['p-lucia', 'Marge'], ['p-wes', 'Toby']], overview: 'Someone is stealing prize marrows. The allotment committee investigates.' },
  { id: 'm-starling', kind: 'movie', title: 'Starling Junction', year: 2010, genres: ['Romance'], cert: 'PG', runtime: 103, score: 6.6, pop: 160, av: 'ready', director: 'p-mara', cast: [['p-amara', 'Clara'], ['p-jonah', 'Ben']], overview: 'A railway signal-keeper and a passenger who keeps missing her train.' },
  { id: 'm-brass', kind: 'movie', title: 'Brass Horizon', year: 2004, genres: ['Adventure', 'Sci-Fi'], cert: 'PG-13', runtime: 128, score: 6.9, pop: 290, av: 'ondemand', director: 'p-tobias', cast: [['p-soren', 'Captain Brass'], ['p-amara', 'Navigator Sol']], overview: 'An airship crew follows a map to a coastline that moves.', collection: 'Temple Expeditions' },
  { id: 'm-kiln', kind: 'movie', title: 'The Thirteenth Kiln', year: 2025, genres: ['Horror'], cert: 'R', runtime: 97, score: 6.7, pop: 430, av: 'requested', director: 'p-tobias', cast: [['p-noor', 'Ines'], ['p-elias', 'The Potter']], overview: 'The pottery has twelve kilns. The thirteenth only appears on the night of a firing.' },
  { id: 'm-pinwheel', kind: 'movie', title: 'Pinwheel Parade', year: 2023, genres: ['Animation', 'Family', 'Comedy'], cert: 'G', runtime: 81, score: 7.2, pop: 380, av: 'ready', badges: ['CC'], director: 'p-adaeze', cast: [['p-wes', 'Pip (voice)'], ['p-lucia', 'Mayor Twirl (voice)']], overview: 'A town that runs on wind loses its breeze the day before the parade.', addedDaysAgo: 9 },
  { id: 'm-kestrel', kind: 'movie', title: 'Kestrel Point', year: 2021, genres: ['Action', 'Thriller'], cert: 'R', runtime: 109, score: 6.9, pop: 520, av: 'ready', badges: ['4K', 'Atmos'], director: 'p-tobias', cast: [['p-noor', 'Sgt. Kaya'], ['p-soren', 'Voss']], overview: 'A coastguard pilot is the only witness to a hijacking at sea.' },
  { id: 'm-tangram', kind: 'movie', title: 'Tangram City', year: 2026, genres: ['Action', 'Sci-Fi'], cert: 'PG-13', runtime: 141, score: 7.4, pop: 900, av: 'ondemand', badges: ['4K', 'Dolby Vision', 'Atmos'], director: 'p-tobias', cast: [['p-theo', 'Juno'], ['p-priya', 'Architect Vale']], overview: 'A city that rearranges its districts every night, and the courier who knows the pattern.' },
  { id: 'm-meridian2', kind: 'movie', title: 'Meridian: First Light', year: 2019, genres: ['Drama', 'Sci-Fi'], cert: 'PG-13', runtime: 158, score: 7.8, pop: 360, av: 'ready', director: 'p-mara', cast: [['p-elias', 'Aurelio Vance'], ['p-hana', 'Ren']], overview: 'Thirty years earlier: the tether is switched on, and a young surveyor makes a promise.', collection: 'Meridian Cycle' },

  // shows
  { id: 's-lowtide', kind: 'show', title: 'Low Tide', year: 2024, genres: ['Crime', 'Noir', 'Drama'], cert: 'TV-MA', runtime: 52, score: 8.4, pop: 870, av: 'ready', badges: ['4K', 'HDR10+', 'CC'], director: 'p-henrik', cast: [['p-priya', 'DI Asha Rao'], ['p-elias', 'Harbourmaster Quinn'], ['p-noor', 'Sami']], seasons: 2, eps: 6, overview: 'In a fishing town where the tide goes out further every year, the sea keeps giving back things people buried.', addedDaysAgo: 4 },
  { id: 's-lanterns', kind: 'show', title: 'Paper Lanterns', year: 2025, genres: ['Drama'], cert: 'TV-14', runtime: 48, score: 8.7, pop: 810, av: 'ready', badges: ['4K', 'Dolby Vision', 'CC', 'AD'], director: 'p-mara', cast: [['p-hana', 'Setsuko Arai'], ['p-theo', 'Ken Arai'], ['p-amara', 'Grace']], seasons: 1, eps: 8, overview: 'A Kyoto lantern workshop, the family that runs it, and the year they decide whether to sell.', lang: 'ja' },
  { id: 's-orbit', kind: 'show', title: 'Orbit Nine', year: 2022, genres: ['Sci-Fi', 'Drama'], cert: 'TV-14', runtime: 55, score: 8.1, pop: 760, av: 'partial', badges: ['4K', 'HDR10+', 'Atmos'], director: 'p-tobias', cast: [['p-amara', 'Station Chief Oyelaran'], ['p-theo', 'Tech Wilder'], ['p-soren', 'Dr. Holm']], seasons: 3, eps: 6, overview: 'Nine crew members on a research station at the edge of the solar system, and a signal only one of them can hear.' },
  { id: 's-neon', kind: 'show', title: 'Neon Diner', year: 2023, genres: ['Crime', 'Drama'], cert: 'TV-MA', runtime: 47, score: 7.9, pop: 540, av: 'ready', director: 'p-tobias', cast: [['p-lucia', 'Dolores'], ['p-jonah', 'Officer Mack'], ['p-elias', 'Sal']], seasons: 2, eps: 6, overview: '1974. An all-night diner on the interstate where every booth has a story and every story has a gun.' },
  { id: 's-ceiling', kind: 'show', title: 'Glass Ceiling', year: 2025, genres: ['Thriller', 'Drama'], cert: 'TV-MA', runtime: 50, score: 8.0, pop: 690, av: 'ondemand', director: 'p-mara', cast: [['p-priya', 'Nadia Kerr, CFO'], ['p-soren', 'Lars Engström']], seasons: 1, eps: 8, overview: 'A CFO discovers her company’s growth is built on a building that does not exist.' },
  { id: 's-highcountry', kind: 'show', title: 'High Country', year: 2024, genres: ['Documentary'], cert: 'TV-G', runtime: 45, score: 8.8, pop: 470, av: 'ready', badges: ['4K', 'HDR10+', 'Dolby Vision'], director: 'p-henrik', cast: [['p-ingrid', 'Narrator']], seasons: 1, eps: 6, overview: 'A year above the treeline: the animals, weather and people of the high plateaus.' },
  { id: 's-harbor', kind: 'show', title: 'Harbor Lights Bureau', year: 2021, genres: ['Comedy'], cert: 'TV-PG', runtime: 24, score: 7.6, pop: 400, av: 'ready', director: 'p-adaeze', cast: [['p-lucia', 'Bev'], ['p-wes', 'Dale']], seasons: 3, eps: 8, overview: 'The least important government office in the port city, and the people who love it anyway.' },
  { id: 's-cobalt', kind: 'show', title: 'The Cobalt Files', year: 2020, genres: ['Mystery', 'Crime'], cert: 'TV-14', runtime: 44, score: 7.7, pop: 380, av: 'ondemand', director: 'p-henrik', cast: [['p-jonah', 'Agent Ray Pell'], ['p-noor', 'Analyst Dina']], seasons: 2, eps: 6, overview: 'Archivists reopen cold cases sealed in blue folders.' },
  { id: 's-fernway', kind: 'show', title: 'Fernway Elementary', year: 2023, genres: ['Animation', 'Family', 'Comedy'], cert: 'TV-Y7', runtime: 22, score: 7.4, pop: 330, av: 'ready', badges: ['CC'], director: 'p-adaeze', cast: [['p-wes', 'Milo (voice)']], seasons: 2, eps: 8, overview: 'The smallest school in the forest has the biggest field trips.' },
  { id: 's-tinker', kind: 'show', title: 'Tinker & Tock', year: 2024, genres: ['Animation', 'Family'], cert: 'TV-Y', runtime: 12, score: 7.1, pop: 260, av: 'ready', director: 'p-adaeze', cast: [['p-lucia', 'Tock (voice)']], seasons: 1, eps: 8, overview: 'Two clock-tower mice fix one thing every day.' },
  { id: 's-prairie', kind: 'show', title: 'Prairie Signal', year: 2019, genres: ['Drama', 'Western'], cert: 'TV-14', runtime: 49, score: 7.8, pop: 310, av: 'ready', director: 'p-henrik', cast: [['p-elias', 'Walt Brandt'], ['p-theo', 'Eli Brandt']], seasons: 2, eps: 6, overview: 'A telegraph station on the open prairie, 1889.', leavingInDays: 11 },
  { id: 's-quartz', kind: 'show', title: 'Quartz Avenue', year: 2022, genres: ['Comedy', 'Romance'], cert: 'TV-14', runtime: 26, score: 7.3, pop: 290, av: 'ondemand', director: 'p-adaeze', cast: [['p-lucia', 'Romy'], ['p-amara', 'Jess']], seasons: 2, eps: 8, overview: 'Six neighbours, one shared roof garden.' },
  { id: 's-ninefold', kind: 'show', title: 'Ninefold', year: 2026, genres: ['Fantasy', 'Adventure'], cert: 'TV-14', runtime: 58, score: 8.2, pop: 750, av: 'ondemand', badges: ['4K', 'Dolby Vision', 'Atmos'], director: 'p-tobias', cast: [['p-theo', 'Ash'], ['p-priya', 'Queen Ilse']], seasons: 1, eps: 8, overview: 'Nine kingdoms folded into one map, and the cartographer who can unfold them.' },
  { id: 's-afterglow', kind: 'show', title: 'Afterglow Station', year: 2018, genres: ['Sci-Fi', 'Mystery'], cert: 'TV-14', runtime: 46, score: 7.5, pop: 280, av: 'ready', director: 'p-tobias', cast: [['p-soren', 'Warden Pike'], ['p-noor', 'Lin']], seasons: 2, eps: 6, overview: 'A weather station keeps reporting sunsets an hour after the sun goes down.' },
  { id: 's-saltwater', kind: 'show', title: 'Saltwater Kitchen', year: 2025, genres: ['Documentary'], cert: 'TV-G', runtime: 30, score: 7.9, pop: 230, av: 'ready', director: 'p-henrik', cast: [['p-ingrid', 'Narrator']], seasons: 1, eps: 6, overview: 'Coastal cooks across five seas, one dish per episode.', addedDaysAgo: 8 },
];

const EP_WORDS = ['The Pilot Light', 'Undertow', 'Lantern Hours', 'Second Shift', 'Glass and Salt', 'The Long Way Round', 'North Window', 'Quiet Signal', 'A Map of Rooms', 'Old Weather', 'Night Ferry', 'Copper Wire', 'The Last Booth', 'Sea Wall', 'Firelight', 'Paper Cuts', 'Low Water', 'Spring Tide', 'The Ninth Day', 'Homecoming'];

export const NOW = new Date();
const daysFromNow = (d: number) => new Date(NOW.getTime() + d * 86400_000).toISOString();

function seedAvailability(s: Seed): Availability {
  switch (s.av ?? 'ready') {
    case 'ondemand':
      return { state: 'ondemand', etaSec: 60 };
    case 'preparing':
      return { state: 'preparing', progress: s.progress ?? 0.2, etaSec: 40 };
    case 'requested':
      return { state: 'requested' };
    case 'partial':
      return { state: 'partial' };
    default:
      return { state: 'ready' };
  }
}

function credit(personId: string, role: string, department: Credit['department']): Credit {
  const p = PEOPLE.find((x) => x.id === personId)!;
  return { personId, name: p.name, role, department, photo: proc(personId, p.name, 'person') };
}

function buildSeasons(s: Seed, availability: Availability): Season[] {
  const out: Season[] = [];
  for (let n = 1; n <= (s.seasons ?? 0); n++) {
    // Orbit Nine is "partial": its newest season is on demand
    const seasonAv: Availability = availability.state === 'partial' && n === s.seasons ? { state: 'ondemand', etaSec: 60 } : availability.state === 'partial' ? { state: 'ready' } : availability;
    const episodes: Episode[] = [];
    for (let e = 1; e <= (s.eps ?? 6); e++) {
      const idx = (n * 7 + e * 3 + s.title.length) % EP_WORDS.length;
      episodes.push({
        id: `${s.id}-s${n}e${e}`,
        showId: s.id,
        season: n,
        number: e,
        title: EP_WORDS[idx],
        overview: `Season ${n}, episode ${e} of ${s.title}. ${['A storm changes the plan.', 'An old friend returns with bad news.', 'Someone lies, and everyone notices.', 'The past arrives by post.', 'A long night, and a longer morning.', 'The truth costs more than expected.'][(n + e) % 6]}`,
        runtimeMin: s.runtime + ((e * 3) % 7) - 3,
        still: proc(`${s.id}-s${n}e${e}`, EP_WORDS[idx], 'still'),
        availability: seasonAv,
        airDate: new Date(s.year + n - 1, (e * 2) % 12, 1 + e).toISOString().slice(0, 10),
      });
    }
    out.push({ number: n, name: `Season ${n}`, episodes, availability: seasonAv });
  }
  return out;
}

export function buildCatalog(): Map<string, TitleDetail> {
  const map = new Map<string, TitleDetail>();
  for (const s of S) {
    const availability = seedAvailability(s);
    const detail: TitleDetail = {
      id: s.id,
      kind: s.kind,
      tmdbId: 900000 + map.size,
      title: s.title,
      year: s.year,
      genres: s.genres,
      cert: s.cert,
      runtimeMin: s.runtime,
      score: s.score,
      popularity: s.pop,
      overview: s.overview,
      tagline: s.tagline,
      poster: proc(s.id, s.title, 'poster'),
      backdrop: proc(s.id, s.title, 'backdrop'),
      availability,
      badges: s.badges ?? ['CC'],
      leavingOn: s.leavingInDays ? daysFromNow(s.leavingInDays) : undefined,
      addedOn: availability.state === 'ready' || availability.state === 'partial' ? daysFromNow(-(s.addedDaysAgo ?? 60 + (s.pop % 200))) : undefined,
      language: s.lang ?? 'en',
      collection: s.collection,
      cast: s.cast.map(([pid, role]) => credit(pid, role, 'Acting')),
      crew: [credit(s.director, s.kind === 'show' ? 'Creator' : 'Director', 'Directing')],
      seasons: s.kind === 'show' ? buildSeasons(s, availability) : undefined,
      audioLanguages: s.lang === 'ja' ? ['Japanese (Atmos)', 'English'] : (s.badges ?? []).includes('Atmos') ? ['English (Dolby Atmos)', 'Spanish (5.1)'] : ['English (5.1)', 'Spanish (Stereo)'],
      subtitleLanguages: ['English', 'English (SDH)', 'Spanish'],
      // like the BFF: the file's own track languages, only for a title on the NAS
      ...(availability.state === 'ready' || availability.state === 'partial' ? { audioLangCodes: s.lang === 'ja' ? ['ja', 'en'] : ['en', 'es'], subtitleLangCodes: ['en', 'es'] } : {}),
      source: {
        container: 'MKV',
        video: (s.badges ?? []).includes('4K') ? `HEVC Main 10 · 3840×2160 · ${(s.badges ?? []).includes('Dolby Vision') ? 'Dolby Vision P8' : (s.badges ?? []).includes('HDR10+') ? 'HDR10+' : 'HDR10'}` : 'H.264 High · 1920×1080 · SDR',
        audio: (s.badges ?? []).includes('Atmos') ? 'TrueHD 7.1 Atmos' : 'E-AC-3 5.1',
        sizeGb: (s.badges ?? []).includes('4K') ? 48 + (s.pop % 30) : 9 + (s.pop % 8),
        bitrateMbps: (s.badges ?? []).includes('4K') ? 52 : 11,
        path: availability.state === 'ready' ? `/mnt/media/${s.kind === 'movie' ? 'movies' : 'tv'}/${s.title} (${s.year})` : undefined,
      },
      extras: [
        { id: `${s.id}-trailer`, title: 'Official Trailer', kind: 'Trailer', runtimeMin: 2 },
        { id: `${s.id}-bts`, title: `Making ${s.title}`, kind: 'Behind the scenes', runtimeMin: 14 },
        ...((s.badges ?? []).includes('4K') ? [{ id: `${s.id}-v1080`, title: '1080p SDR version', kind: 'Version' as const, runtimeMin: s.runtime }] : []),
      ],
    };
    if (detail.seasons) detail.nextEpisodeId = detail.seasons[0].episodes[0].id;
    map.set(s.id, detail);
  }
  for (const f of FIXTURE_CREDITS) {
    const d = map.get(f.title);
    if (!d) continue;
    if (f.job) d.crew.push(credit(f.person, f.role, f.dept === 'Directing' ? 'Directing' : f.dept === 'Writing' ? 'Writing' : 'Production'));
    else d.cast.push(credit(f.person, f.role, 'Acting'));
  }
  return map;
}

export function buildPeople(catalog: Map<string, TitleDetail>): Person[] {
  return PEOPLE.map((p) => {
    const credits: Person['credits'] = [];
    for (const t of catalog.values()) {
      for (const [side, list] of [['cast', t.cast], ['crew', t.crew]] as const) {
        for (const c of list) {
          if (c.personId !== p.id) continue;
          const episodeCount = EPISODES.get(`${t.id}|${p.id}|${c.role}`);
          const cls = classifyCredit({ mediaType: t.kind === 'show' ? 'tv' : 'movie', side, character: side === 'cast' ? c.role : undefined, job: side === 'crew' ? c.role : undefined, department: c.department, episodeCount, genres: t.genres });
          credits.push({ title: t, role: c.role, department: c.department, side, cls, ...(episodeCount ? { episodeCount } : {}) });
        }
      }
    }
    credits.sort((a, b) => b.title.year - a.title.year);
    const prof = summarizePerson(credits.map((c) => ({ title: c.title, cls: c.cls! })), p.knownFor);
    return {
      roles: prof.primary,
      knownForTitles: knownForCredits(credits.map((c) => ({ title: c.title, cls: c.cls! })), 3).map((c) => c.title.title),
      id: p.id,
      tmdbId: 800000 + PEOPLE.indexOf(p),
      name: p.name,
      knownFor: p.knownFor,
      bio: p.bio,
      born: p.born,
      ...(p.birthday ? { birthday: p.birthday } : {}),
      ...(p.placeOfBirth ? { placeOfBirth: p.placeOfBirth } : {}),
      ...(p.alsoKnownAs ? { alsoKnownAs: p.alsoKnownAs } : {}),
      ...(p.imdbId ? { imdbId: p.imdbId } : {}),
      photo: proc(p.id, p.name, 'person'),
      credits,
    };
  });
}

export const PROFILES: Profile[] = [
  { id: 'u-edison', name: 'Edison', avatarSeed: 'edison', isAdmin: true, isKids: false, hasPin: false },
  { id: 'u-guest', name: 'Guest', avatarSeed: 'guest', isAdmin: false, isKids: false, hasPin: false },
  { id: 'u-kids', name: 'Kids', avatarSeed: 'kids', isAdmin: false, isKids: true, maxCert: 'PG', hasPin: false },
];
/** Demo PIN shown on the PIN pad in mock mode. */
export const MOCK_PIN = '1234';

export function buildSports(): SportsEvent[] {
  const at = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString();
  return [
    { id: 'e-nightrace', league: 'Continental Racing Series', title: 'Night Race · Harbour Circuit', startsAt: at(-0.5), status: 'live', art: proc('e-nightrace', 'Night Race', 'still'), availability: { state: 'ready' } },
    { id: 'e-coastal', league: 'Coastal Football League', title: 'Harbour City vs Lakeshore', startsAt: at(2), status: 'upcoming', art: proc('e-coastal', 'Harbour City vs Lakeshore', 'still'), availability: { state: 'ondemand' } },
    { id: 'e-open', league: 'Meridian Open (tennis)', title: 'Women’s Final', startsAt: at(26), status: 'upcoming', art: proc('e-open', 'Meridian Open', 'still'), availability: { state: 'ondemand' } },
    { id: 'e-cup', league: 'Prairie Cup (cycling)', title: 'Stage 9 · Granite Pass', startsAt: at(-30), status: 'replay', art: proc('e-cup', 'Prairie Cup', 'still'), availability: { state: 'ready' } },
    { id: 'e-nightrace-q', league: 'Continental Racing Series', title: 'Night Race · Qualifying', startsAt: at(-26), status: 'replay', art: proc('e-nightrace-q', 'Qualifying', 'still'), availability: { state: 'ready' } },
  ];
}

