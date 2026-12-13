// Brand shelf (Disney+-style): a row of frosted-glass tiles under Home's hero — the in-season tile first, then the
// houses and services — each opening its own page (/brand/:id) with its own look inside the Apple TV frame.
//
// Everything here is DATA, pure and dependency-free (shared by the BFF, the web app, the demo and tests).
//  • Logos are the brand's own marks as TMDB publishes them (company / network logos). The IDs below were read from the
//    live Seerr on 2026-10-24 (job 633/634); the BFF serves them through the signed image proxy (/api/brands), and a
//    brand whose logo cannot load shows its name in the page's lettering instead — never a blank tile.
//  • The seasonal tile's art is a real frame from a film that belongs to the season (TMDB backdrops, ids below) — nothing
//    is generated.
//  • A brand page is built from collections (shared/catalog/collections.ts) and, for a streaming service, that service's
//    own page rows (shared/catalog/services.ts). Nothing new is fetched per brand beyond those.
import { addedCollection, parseTileId, type AddedTile } from './tile-scout';
import { COLLECTIONS, setExtraCollections, collectionById, daysUntilWindowOpens, leadTheme, occasionTiming, seasonalNow, seasonPriority, type CollectionDef, type OccasionTiming, type SeasonTheme } from './collections';
import type { ServiceId } from './services';
import { entityById, homeTile, validateOwners } from './owners';

export type BrandKind = 'service' | 'studio' | 'franchise';

/** The page's own visual language. Every motif is pure CSS (web/src/styles/brands.css); no raster art is generated. */
export type BrandMotif = 'sparkle' | 'halftone' | 'clouds' | 'stars' | 'frame' | 'ribbon' | 'static' | 'plain' | 'arc' | 'peaks' | 'feathers' | 'skyline' | 'watercolor' | 'grain' | 'moon' | 'dread';

export interface BrandLook {
  /** the glow behind the logo and the accent of chips / rules (CSS colour) */
  accent: string;
  /** the second stop of the page wash */
  deep: string;
  motif: BrandMotif;
  /** the hero's text block: left (Apple TV default), centred under the logo, or right-hand */
  align: 'left' | 'center';
  /** wordmark lettering used when no logo is on screen and for the page's big title */
  lettering: 'jost' | 'plex' | 'serif' | 'mono' | 'condensed';
}

export interface BrandDef {
  id: string;
  label: string;
  tagline: string;
  kind: BrandKind;
  /** TMDB logo file ("/abc.png"), as published for the studio / network (absent: the BFF looks it up from `tmdb`; none found → the name in the brand's lettering) */
  logo?: string;
  /** where the BFF finds the logo when `logo` is not set: a TMDB company / network id, and a word the returned name must contain (a wrong id never shows another house's mark) */
  tmdb?: { kind: 'company' | 'network'; id: number; match: string };
  /** a streaming service's own page rows come first */
  service?: ServiceId;
  /** collection ids, in page order (the first one gives the hero) */
  collections: string[];
  /** the logo is a shaded, full-colour render (MGM's lion): always shown as it is, never as a white silhouette */
  fullColor?: boolean;
  /** also on a Kids profile (every title is still checked against the profile's rating ceiling) */
  kids?: boolean;
  look: BrandLook;
}

export const BRANDS: readonly BrandDef[] = [
  { id: 'disney', label: 'Disney+', tagline: 'Where the stories you grew up on live', kind: 'service', logo: '/1edZOYAfoyZyZ3rklNSiUpXX30Q.png', service: 'disney', collections: ['disney-animation', 'toy-story'], kids: true,
    look: { accent: '#5b8cff', deep: '#0b1442', motif: 'sparkle', align: 'center', lettering: 'jost' } },
  { id: 'marvel', label: 'Marvel Studios', tagline: 'Assemble — in release order', kind: 'franchise', logo: '/hUzeosd33nzE5MCNsZxCGEKTXaQ.png', collections: ['mcu', 'marvel-studios'],
    look: { accent: '#ff3b30', deep: '#2a0508', motif: 'halftone', align: 'left', lettering: 'condensed' } },
  { id: 'pixar', label: 'Pixar', tagline: 'To infinity, and every feeling in between', kind: 'studio', logo: '/1TjvGVDMYsj6JBxOAkUHpPEwLf7.png', collections: ['pixar', 'toy-story'], kids: true,
    look: { accent: '#4fc3ff', deep: '#0a3a66', motif: 'clouds', align: 'center', lettering: 'jost' } },
  { id: 'starwars', label: 'Star Wars', tagline: 'A long time ago — now in order', kind: 'franchise', logo: '/tlVSws0RvvtPBwViUyOFAO0vcQS.png', collections: ['star-wars', 'star-wars-tv', 'lucasfilm', 'indiana-jones'],
    look: { accent: '#ffd84a', deep: '#05060a', motif: 'stars', align: 'left', lettering: 'plex' } },
  { id: 'natgeo', label: 'National Geographic', tagline: 'See the planet as it is', kind: 'studio', logo: '/q9rPBG1rHbUjII1Qn98VG2v7cFa.png', collections: ['natgeo'], kids: true,
    look: { accent: '#ffcc00', deep: '#1b1500', motif: 'frame', align: 'left', lettering: 'serif' } },
  { id: 'netflix', label: 'Netflix', tagline: 'Everything everyone is watching', kind: 'service', logo: '/wwemzKWzjKYJFfCeiB57q3r4Bcm.png', service: 'netflix', collections: [],
    look: { accent: '#e50914', deep: '#1c0306', motif: 'ribbon', align: 'left', lettering: 'plex' } },
  { id: 'max', label: 'HBO Max', tagline: 'It’s HBO. Plus everything else.', kind: 'service', logo: '/nmU0UMDJB3dRRQSTUqawzF2Od1a.png', service: 'max', collections: ['hbo-prestige'],
    look: { accent: '#9b6bff', deep: '#0d0620', motif: 'static', align: 'left', lettering: 'mono' } },
  { id: 'appletv', label: 'Apple TV', tagline: 'Original stories, beautifully told', kind: 'service', logo: '/bngHRFi794mnMq34gfVcm9nDxN1.png', service: 'appletv', collections: [],
    look: { accent: '#e8e8ed', deep: '#101012', motif: 'plain', align: 'center', lettering: 'jost' } },
  { id: 'prime', label: 'Prime Video', tagline: 'Movies, series and originals', kind: 'service', logo: '/w7HfLNm9CWwRmAMU58udl2L7We7.png', service: 'prime', collections: [],
    look: { accent: '#00a8e1', deep: '#04141f', motif: 'arc', align: 'left', lettering: 'plex' } },
  { id: 'hulu', label: 'Hulu', tagline: 'Fresh, from the first episode', kind: 'service', logo: '/pqUTCleNUiTLAVlelGxUgWn1ELh.png', service: 'hulu', collections: [],
    look: { accent: '#1ce783', deep: '#04150d', motif: 'plain', align: 'left', lettering: 'plex' } },
  { id: 'paramount', label: 'Paramount+', tagline: 'A mountain of great stories', kind: 'service', logo: '/fi83B1oztoS47xxcemFdPMhIzK.png', service: 'paramount', collections: [], kids: true,
    look: { accent: '#3b82ff', deep: '#06143a', motif: 'peaks', align: 'left', lettering: 'plex' } },
  { id: 'peacock', label: 'Peacock', tagline: 'Spread your feathers', kind: 'service', logo: '/gIAcGTjKKr0KOHL5s4O36roJ8p7.png', service: 'peacock', collections: [],
    look: { accent: '#ffb000', deep: '#120a1f', motif: 'feathers', align: 'center', lettering: 'jost' } },
  { id: 'dc', label: 'DC Studios', tagline: 'Gotham, Metropolis and the multiverse', kind: 'franchise', logo: '/2Tc1P3Ac8M479naPp1kYT3izLS5.png', collections: ['dc', 'dc-tv'],
    look: { accent: '#4d8dff', deep: '#050a1c', motif: 'skyline', align: 'left', lettering: 'condensed' } },
  { id: 'ghibli', label: 'Studio Ghibli', tagline: 'Hand-drawn wonder from Japan', kind: 'studio', logo: '/uFuxPEZRUcBTEiYIxjHJq62Vr77.png', collections: ['ghibli'], kids: true,
    look: { accent: '#7ed6a4', deep: '#0c2a26', motif: 'watercolor', align: 'center', lettering: 'serif' } },
  { id: 'dreamworks', label: 'DreamWorks', tagline: 'Ogres, dragons and pandas', kind: 'studio', logo: '/3BPX5VGBov8SDqTV7wC1L1xShAS.png', collections: ['dreamworks'], kids: true,
    look: { accent: '#6ec6ff', deep: '#071a3d', motif: 'moon', align: 'center', lettering: 'jost' } },
  { id: 'a24', label: 'A24', tagline: 'Distinctive, daring, much-discussed', kind: 'studio', logo: '/1ZXsGaFPgrgS6ZZGS37AqD5uU12.png', collections: ['a24'],
    look: { accent: '#f4f4f0', deep: '#0e0e0e', motif: 'grain', align: 'left', lettering: 'mono' } },
  { id: 'blumhouse', label: 'Blumhouse', tagline: 'Small budgets, big screams', kind: 'studio', logo: '/rzKluDcRkIwHZK2pHsiT667A2Kw.png', collections: ['blumhouse'],
    look: { accent: '#ff4d4d', deep: '#140304', motif: 'dread', align: 'left', lettering: 'condensed' } },
  { id: 'warner', label: 'Warner Bros.', tagline: 'A century of the movies', kind: 'studio', tmdb: { kind: 'company', id: 174, match: 'warner' }, collections: ['warner'],
    look: { accent: '#e0b34a', deep: '#04122e', motif: 'stars', align: 'left', lettering: 'serif' } },
  { id: 'universal', label: 'Universal', tagline: 'The world’s oldest studio, still turning', kind: 'studio', tmdb: { kind: 'company', id: 33, match: 'universal' }, collections: ['universal'],
    look: { accent: '#5b8cff', deep: '#050f33', motif: 'stars', align: 'center', lettering: 'jost' } },
  { id: 'paramountpics', label: 'Paramount Pictures', tagline: 'Over a hundred years under one mountain', kind: 'studio', tmdb: { kind: 'company', id: 4, match: 'paramount' }, collections: ['paramount-pictures'],
    look: { accent: '#ffe9a8', deep: '#0a0b2e', motif: 'peaks', align: 'center', lettering: 'serif' } },
  { id: 'sony', label: 'Sony Pictures', tagline: 'Columbia, TriStar, Screen Gems and Animation', kind: 'studio', tmdb: { kind: 'company', id: 5, match: 'columbia' }, collections: ['sony'],
    look: { accent: '#a97bff', deep: '#0d0a3a', motif: 'plain', align: 'left', lettering: 'plex' } },
  { id: 'fox', label: '20th Century', tagline: 'Fanfare, searchlights, then the film', kind: 'studio', tmdb: { kind: 'company', id: 127928, match: '20th century' }, collections: ['fox'],
    look: { accent: '#ffd877', deep: '#030a22', motif: 'plain', align: 'center', lettering: 'serif' } },
  { id: 'searchlight', label: 'Searchlight', tagline: 'Character-driven, award-hungry', kind: 'studio', tmdb: { kind: 'company', id: 43, match: 'searchlight' }, collections: ['searchlight'],
    look: { accent: '#ffd27a', deep: '#120c04', motif: 'plain', align: 'left', lettering: 'serif' } },
  { id: 'lionsgate', label: 'Lionsgate', tagline: 'Bold, mid-budget, franchise-making', kind: 'studio', tmdb: { kind: 'company', id: 1632, match: 'lionsgate' }, collections: ['lionsgate'],
    look: { accent: '#f5d78b', deep: '#060505', motif: 'plain', align: 'left', lettering: 'condensed' } },
  { id: 'mgm', label: 'MGM', tagline: 'Ars gratia artis', kind: 'studio', tmdb: { kind: 'company', id: 21, match: 'metro' }, collections: ['mgm'], fullColor: true,
    look: { accent: '#f5d78b', deep: '#0b0804', motif: 'plain', align: 'center', lettering: 'serif' } },
  { id: 'illumination', label: 'Illumination', tagline: 'Big laughs, little yellow helpers', kind: 'studio', tmdb: { kind: 'company', id: 6704, match: 'illumination' }, collections: ['illumination'], kids: true,
    look: { accent: '#ffe93a', deep: '#5a2a00', motif: 'plain', align: 'center', lettering: 'jost' } },
  { id: 'neon', label: 'NEON', tagline: 'Festival darlings and bold debuts', kind: 'studio', tmdb: { kind: 'company', id: 90733, match: 'neon' }, collections: ['neon-hits', 'neon'],
    look: { accent: '#ff2e93', deep: '#07040d', motif: 'plain', align: 'left', lettering: 'mono' } },
  { id: 'amblin', label: 'Amblin', tagline: 'Wonder, with a bike silhouette', kind: 'studio', tmdb: { kind: 'company', id: 56, match: 'amblin' }, collections: ['amblin'], kids: true,
    look: { accent: '#ffb066', deep: '#1d1450', motif: 'moon', align: 'center', lettering: 'jost' } },
  { id: 'laika', label: 'Laika', tagline: 'Stop-motion, stitched by hand', kind: 'studio', tmdb: { kind: 'company', id: 11537, match: 'laika' }, collections: ['laika'], kids: true,
    look: { accent: '#ff9a52', deep: '#0b3d44', motif: 'plain', align: 'left', lettering: 'serif' } },
  { id: 'legendary', label: 'Legendary', tagline: 'Epic scale, monsters included', kind: 'studio', tmdb: { kind: 'company', id: 923, match: 'legendary' }, collections: ['legendary'],
    look: { accent: '#ffd27a', deep: '#0b0804', motif: 'plain', align: 'left', lettering: 'condensed' } },
  { id: 'focus', label: 'Focus Features', tagline: 'Cinema for the curious', kind: 'studio', tmdb: { kind: 'company', id: 10146, match: 'focus' }, collections: ['focus'],
    look: { accent: '#a8c8ff', deep: '#0e131c', motif: 'plain', align: 'left', lettering: 'serif' } },
  { id: 'fx', label: 'FX', tagline: 'Fearless television', kind: 'service', tmdb: { kind: 'network', id: 88, match: 'fx' }, collections: ['fx'],
    look: { accent: '#ff6a1a', deep: '#0a0a0c', motif: 'plain', align: 'left', lettering: 'condensed' } },
  { id: 'amc', label: 'AMC', tagline: 'Prestige on cable', kind: 'service', tmdb: { kind: 'network', id: 174, match: 'amc' }, collections: ['amc'],
    look: { accent: '#ff5468', deep: '#14040a', motif: 'plain', align: 'left', lettering: 'plex' } },
  { id: 'showtime', label: 'Showtime', tagline: 'Dark, daring, serialized', kind: 'service', tmdb: { kind: 'network', id: 67, match: 'showtime' }, collections: ['showtime'],
    look: { accent: '#ff5468', deep: '#14020a', motif: 'static', align: 'left', lettering: 'plex' } },
  { id: 'starz', label: 'Starz', tagline: 'Bold stories, big swings', kind: 'service', tmdb: { kind: 'network', id: 318, match: 'starz' }, collections: ['starz'],
    look: { accent: '#e8c35a', deep: '#07070a', motif: 'plain', align: 'left', lettering: 'plex' } },
  { id: 'bbc', label: 'BBC', tagline: 'British television at its best', kind: 'service', tmdb: { kind: 'network', id: 4, match: 'bbc' }, collections: ['bbc'],
    look: { accent: '#d8d8de', deep: '#0b0b0d', motif: 'plain', align: 'left', lettering: 'plex' } },
  { id: 'adultswim', label: 'Adult Swim', tagline: 'Late-night weird, in cartoon form', kind: 'service', tmdb: { kind: 'network', id: 80, match: 'adult swim' }, collections: ['adult-swim'],
    look: { accent: '#ffffff', deep: '#000000', motif: 'static', align: 'left', lettering: 'mono' } },
  { id: 'nickelodeon', label: 'Nickelodeon', tagline: 'Kids first, always a little slimy', kind: 'service', tmdb: { kind: 'network', id: 13, match: 'nickelodeon' }, collections: ['nickelodeon'], kids: true,
    look: { accent: '#ff9a1a', deep: '#e85d00', motif: 'plain', align: 'center', lettering: 'jost' } },
  { id: 'cartoonnetwork', label: 'Cartoon Network', tagline: 'Saturday morning, any day', kind: 'service', tmdb: { kind: 'network', id: 56, match: 'cartoon network' }, collections: ['cartoon-network'], kids: true,
    look: { accent: '#ffe500', deep: '#000000', motif: 'plain', align: 'left', lettering: 'plex' } },
  { id: 'disneyanim', label: 'Walt Disney Animation', tagline: 'From Snow White to Frozen', kind: 'studio', tmdb: { kind: 'company', id: 6125, match: 'disney' }, collections: ['disney-animation-studios'], kids: true,
    look: { accent: '#5aa7ff', deep: '#050d24', motif: 'sparkle', align: 'left', lettering: 'serif' } },
  { id: 'newline', label: 'New Line Cinema', tagline: 'Middle-earth, nightmares and big laughs', kind: 'studio', tmdb: { kind: 'company', id: 12, match: 'new line' }, collections: ['new-line'],
    look: { accent: '#e8b84a', deep: '#120c04', motif: 'frame', align: 'left', lettering: 'condensed' } },
  { id: 'miramax', label: 'Miramax', tagline: 'The indie that took over the Oscars', kind: 'studio', tmdb: { kind: 'company', id: 14, match: 'miramax' }, collections: ['miramax'],
    look: { accent: '#ff5a5a', deep: '#14060a', motif: 'grain', align: 'left', lettering: 'serif' } },
  { id: 'castlerock', label: 'Castle Rock', tagline: 'Stephen King country and modern classics', kind: 'studio', tmdb: { kind: 'company', id: 97, match: 'castle rock' }, collections: ['castle-rock'],
    look: { accent: '#9fb4c8', deep: '#070b10', motif: 'peaks', align: 'left', lettering: 'serif' } },
  { id: 'bluesky', label: 'Blue Sky Studios', tagline: 'Ice Age, Rio and Robots', kind: 'studio', tmdb: { kind: 'company', id: 9383, match: 'blue sky' }, collections: ['blue-sky'], kids: true,
    look: { accent: '#4fc3ff', deep: '#04101c', motif: 'clouds', align: 'left', lettering: 'jost' } },
  { id: 'sonyanimation', label: 'Sony Pictures Animation', tagline: 'Spider-Verse, Hotel Transylvania, The Mitchells', kind: 'studio', tmdb: { kind: 'company', id: 2251, match: 'animation' }, collections: ['sony-animation'], kids: true,
    look: { accent: '#ff4fa3', deep: '#150614', motif: 'halftone', align: 'left', lettering: 'jost' } },
  { id: 'aardman', label: 'Aardman', tagline: 'Wallace, Gromit and Shaun', kind: 'studio', tmdb: { kind: 'company', id: 297, match: 'aardman' }, collections: ['aardman'], kids: true,
    look: { accent: '#ffb74d', deep: '#140c04', motif: 'watercolor', align: 'left', lettering: 'jost' } },
  { id: 'toho', label: 'Toho', tagline: 'Godzilla, Kurosawa and a century of Japanese film', kind: 'studio', tmdb: { kind: 'company', id: 882, match: 'toho' }, collections: ['toho'],
    look: { accent: '#e53935', deep: '#140505', motif: 'dread', align: 'left', lettering: 'condensed' } },
  { id: 'crunchyroll', label: 'Crunchyroll', tagline: 'Anime, subbed or dubbed — the classics and this season', kind: 'service', tmdb: { kind: 'network', id: 1112, match: 'crunchyroll' }, collections: ['anime-essentials', 'anime', 'anime-action', 'anime-fantasy', 'anime-scifi', 'anime-comedy', 'anime-drama', 'anime-mystery', 'anime-sports', 'anime-slice', 'anime-films'],
    look: { accent: '#f47521', deep: '#1c0d04', motif: 'halftone', align: 'left', lettering: 'jost' } },
];

// ---------- tiles the server added on its own (shared/catalog/tile-scout.ts) ----------

let added: BrandDef[] = [];

/** the house look for a tile nobody designed: neutral glass, the thin app font, the logo carries the brand */
export const ADDED_LOOK: BrandLook = { accent: '#e8e8ed', deep: '#101012', motif: 'plain', align: 'left', lettering: 'jost' };

/** an added tile as a brand: TMDB's logo (or its name in the house lettering), a page of everything TMDB lists for it */
export function addedBrand(t: AddedTile): BrandDef {
  return {
    id: t.id, label: t.label, tagline: '', kind: t.kind === 'studio' ? 'studio' : 'service', collections: [t.id], look: ADDED_LOOK,
    ...(t.logo ? { logo: t.logo } : {}),
  };
}

/** the server's added tiles (BFF: from its store; app: from /api/brands). Their pages become collections too. */
export function setAddedTiles(list: readonly AddedTile[]): void {
  const ok = list.filter((t) => parseTileId(t.id) && !BRANDS.some((b) => b.id === t.id));
  added = ok.map(addedBrand);
  const defs = new Map(ok.map((t) => [t.id, addedCollection(t)]));
  setExtraCollections((id) => defs.get(id));
}

/** every tile: the registry, then the ones the server added */
export const allBrands = (): readonly BrandDef[] => (added.length ? [...BRANDS, ...added] : BRANDS);

export const brandById = (id: string): BrandDef | undefined => allBrands().find((b) => b.id === id);

// ---------- the seasonal tile (always first) ----------

export const THEME_LABEL: Record<SeasonTheme, string> = {
  halloween: 'Halloween', harvest: 'Thanksgiving', christmas: 'Christmas', newyear: 'New Year', valentine: 'Valentine’s', heritage: 'Black History Month',
  awards: 'Awards Season', spring: 'Spring', pride: 'Pride', summer: 'Summer', school: 'Back to School',
  patriotic: 'Remembrance', lunar: 'Lunar New Year', lights: 'Hanukkah', diya: 'Diwali', seder: 'Passover', crescent: 'Ramadan & Eid', sports: 'Game Day', winter: 'Winter', family: 'Family', earth: 'Earth', autumn: 'Fall', blossom: 'Spring', ocean: 'Shark Week', blackfriday: 'Black Friday',
  muertos: 'Día de Muertos', shamrock: 'St. Patrick’s Day', galaxy: 'May the 4th', koinobori: 'Golden Week',
};

export interface SeasonTile {
  /** route id: "season" is the season-wide card (Fall / Winter / Spring / Summer), "season-<slug>" a holiday or observance */
  key: string;
  kind: 'season' | 'holiday';
  /** on now (true) or this is the next one (false: "Coming up") */
  live: boolean;
  theme: SeasonTheme;
  label: string;
  /** the collections that make the page */
  collections: string[];
  /** a short line under the label */
  line: string;
  /** days until the occasion's own day (Christmas: the 25th), on a live card too; absent on the day itself and on season / month-long cards */
  inDays?: number;
  /** days until its collections open (a "Coming up" card; 0 or absent once open) */
  opensIn?: number;
}

/** Days from `at` to the next start of this collection's window (0 when it is on today). */
export function daysUntilWindow(def: CollectionDef, at: Date): number {
  return def.window ? daysUntilWindowOpens(def.window, at) : Infinity;
}

const slug = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const holidayLabel = (c: CollectionDef): string => c.label ?? THEME_LABEL[c.theme!];

/** a holiday's card comes onto the shelf this many days before its day (as "Coming up" until its collections open) */
export const SHELF_AHEAD_DAYS = 45;
/** coming-up cards fill the shelf to this many holiday cards (the soonest win) */
export const SHELF_HOLIDAYS = 5;
/** at most this many holiday cards in season at once (a busy week: Valentine's, Game Day, Lunar New Year, Black History Month ...) */
export const SHELF_HOLIDAYS_MAX = 6;
/** an occasion this many days long or more is a long one (it ranks after the dated holidays once under way) */
const LONG_OCCASION_DAYS = 7;

/**
 * The season cards, in shelf order. One rule for every holiday and observance (Edison, 13 Dec: "rules for when things should show up
 * and that they are consistent"):
 * 1. The season card (Fall, Winter, Spring or Summer) is always first.
 * 2. A holiday's card is on the shelf from SHELF_AHEAD_DAYS before its own day (Christmas: the 25th) through its last day, and leaves
 *    the day after, even while its collections run on. It is "Coming up" until its collections open, then in season.
 * 3. Every card counts down to its own day ("In 12 days", "Tomorrow"); no count on the day itself or while a month-long one is on.
 * 4. Everything in season gets its card (at most SHELF_HOLIDAYS_MAX), soonest day first, a long observance already under way (a
 *    heritage month, Pride, Ramadan, Hanukkah's eight days) after the dated ones; then the next ones coming up, soonest first, fill the
 *    shelf to SHELF_HOLIDAYS cards.
 * 5. With nothing within SHELF_AHEAD_DAYS, the next one still shows, so the shelf is never empty or stale.
 * All on the viewer's own calendar day. A Kids profile only gets what has a family collection; `only` is what the server says has titles.
 */
export function seasonTiles(at: Date, o: { kids?: boolean; only?: ReadonlySet<string> } = {}): SeasonTile[] {
  const tiles: SeasonTile[] = [];
  const wide = seasonalNow(at, { kids: o.kids }).filter((c) => c.season && (!o.only || o.only.has(c.id)));
  if (wide.length) {
    const lead = wide[0]!;
    tiles.push({ key: 'season', kind: 'season', live: true, theme: lead.theme!, label: lead.label ?? THEME_LABEL[lead.theme!], collections: wide.map((c) => c.id), line: 'This season' });
  }
  const groups = new Map<string, { c: CollectionDef; t: OccasionTiming }[]>();
  for (const c of COLLECTIONS) {
    if (c.group !== 'seasonal' || c.season || !c.theme || !c.window || (o.kids && !c.kids) || (o.only && !o.only.has(c.id))) continue;
    const t = occasionTiming(c, at);
    if (!t || t.passed) continue;
    groups.set(holidayLabel(c), [...(groups.get(holidayLabel(c)) ?? []), { c, t }]);
  }
  const cards = [...groups.entries()].map(([label, xs]) => {
    // the collections with this occasion's nearest opening (a holiday's collections can open on different days: Christmas Twisted on 1 Dec)
    const until = Math.min(...xs.map((x) => x.t.until));
    const live = xs.some((x) => x.t.live);
    const opensIn = Math.min(...xs.map((x) => x.t.opensIn));
    const cols = xs.map((x) => x.c);
    const card: SeasonTile = {
      key: `season-${slug(label)}`, kind: 'holiday', live, theme: leadTheme(cols) ?? cols[0]!.theme!, label, collections: cols.map((c) => c.id),
      line: untilLine(until, 'In season now'), ...(until > 0 ? { inDays: until } : {}), ...(!live ? { opensIn } : {}),
    };
    // a long occasion already under way ranks after the dated ones (it has been on for days and stays on for days)
    const underway = until === 0 && Math.max(...xs.map((x) => x.t.span)) >= LONG_OCCASION_DAYS;
    return { card, until, rank: underway ? SHELF_AHEAD_DAYS + 1 : until, p: Math.max(...cols.map(seasonPriority)) };
  }).sort((a, b) => a.rank - b.rank || b.p - a.p || a.card.label.localeCompare(b.card.label));
  // everything in season now has its card (up to SHELF_HOLIDAYS_MAX); the next ones coming up fill the shelf to SHELF_HOLIDAYS
  const on = cards.filter((x) => x.card.live).slice(0, SHELF_HOLIDAYS_MAX);
  const soon = cards.filter((x) => !x.card.live && x.until <= SHELF_AHEAD_DAYS).slice(0, Math.max(0, SHELF_HOLIDAYS - on.length));
  const shown = [...on, ...soon];
  tiles.push(...(shown.length ? shown : cards.slice(0, 1)).map((x) => x.card));
  return tiles;
}

/**
 * Every collection the season shelf could draw on at `at`: today's in-season ones AND the ones behind its "Coming up" cards. The server's
 * /api/seasonal-filled checks these (not only what is in season), or a coming-up card is never drawn on a real install: the shelf only
 * keeps cards whose collections the server says have titles (live, 13 Dec 2026: no New Year card next to Christmas; only mock showed it).
 */
export function seasonShelfCollections(at: Date, o: { kids?: boolean } = {}): CollectionDef[] {
  const ids = new Set([...seasonalNow(at, { kids: o.kids }).map((c) => c.id), ...seasonTiles(at, { kids: o.kids }).flatMap((t) => t.collections)]);
  return COLLECTIONS.filter((c) => ids.has(c.id));
}

/** the card's line: how far its occasion's day is ("In 12 days", "Tomorrow"), or `on` on the day itself */
const untilLine = (n: number, on: string): string => (n <= 0 ? on : n === 1 ? 'Tomorrow' : `In ${n} days`);

/** the next holiday or observance that starts (optionally a given one), as a "Coming up" card */
function upcomingHoliday(at: Date, o: { kids?: boolean; only?: ReadonlySet<string> }, only?: string): SeasonTile | undefined {
  const pool = COLLECTIONS.filter((c) => c.group === 'seasonal' && !c.season && c.theme && c.window && (!o.kids || c.kids) && (!only || slug(holidayLabel(c)) === only) && (!!only || !occasionTiming(c, at)?.passed));
  const up = pool.map((c) => ({ c, in: daysUntilWindow(c, at) })).filter((x) => only || !o.only || x.in > 0 || o.only.has(x.c.id)).sort((a, b) => a.in - b.in || COLLECTIONS.indexOf(a.c) - COLLECTIONS.indexOf(b.c))[0];
  if (!up) return undefined;
  const label = holidayLabel(up.c);
  const cols = pool.filter((c) => holidayLabel(c) === label && (!o.only || o.only.has(c.id)));
  if (!cols.length) return undefined; // nothing behind it yet (the server says which collections have titles)
  const until = occasionTiming(up.c, at)?.until ?? up.in;
  return {
    key: `season-${slug(label)}`, kind: 'holiday', live: up.in === 0, theme: leadTheme(cols) ?? up.c.theme!, label, collections: cols.map((c) => c.id),
    line: untilLine(until, 'In season now'), ...(until > 0 ? { inDays: until } : {}), ...(up.in > 0 ? { opensIn: up.in } : {}),
  };
}

/** one card by its route id ("season", "season-diwali" …): live, or coming up when its window is closed */
export function seasonTileById(id: string, at: Date, o: { kids?: boolean; only?: ReadonlySet<string> } = {}): SeasonTile | undefined {
  const hit = seasonTiles(at, o).find((t) => t.key === id);
  if (hit) return hit;
  if (id === 'season') return undefined;
  const m = /^season-(.+)$/.exec(id);
  return m ? upcomingHoliday(at, o, m[1]) : undefined;
}


const isBrand = (id: string): boolean => allBrands().some((b) => b.id === id);
/** a tile that exists on that day: in the registry and not retired (retired = its page has nothing: see retiredTiles) */
const tileTest = (hidden?: ReadonlySet<string>) => (id: string): boolean => isBrand(id) && !hidden?.has(id);

/**
 * The tiles inside this one on that day ("Inside Disney+": Pixar, Marvel, Star Wars …), worked out from who owns what
 * (shared/catalog/owners.ts), never typed: every brand inside it, directly or inside one of its tiles.
 */
export function familyOf(id: string, at: Date = new Date(), o: { kids?: boolean; hidden?: ReadonlySet<string> } = {}): BrandDef[] {
  const isTile = tileTest(o.hidden);
  if (!isTile(id)) return [];
  const depthIn = (b: string): number => {
    // how many tiles up from b is `id` (1 = directly inside it; 0 = not inside it at all)
    let cur: string | undefined = b;
    for (let d = 1; d <= 6; d++) {
      cur = cur ? homeTile(cur, at, isTile) : undefined;
      if (!cur) return 0;
      if (cur === id) return d;
    }
    return 0;
  };
  const list = allBrands();
  const order = (b: BrandDef) => list.indexOf(b);
  // tiles straight inside come first (HBO Max: Warner Bros., Adult Swim …), then what sits inside those (DC, New Line)
  return list.map((b) => ({ b, d: b.id === id ? 0 : depthIn(b.id) }))
    .filter((x) => x.d > 0 && isTile(x.b.id) && (!o.kids || x.b.kids))
    .sort((x, y) => x.d - y.d || order(x.b) - order(y.b))
    .map((x) => x.b);
}

/** the shelf's tile order for a profile: the brands that are not inside another tile on that day (Kids: only the family-safe houses) */
export function shelfBrands(o: { kids?: boolean; at?: Date; hidden?: ReadonlySet<string> } = {}): BrandDef[] {
  const at = o.at ?? new Date();
  const isTile = tileTest(o.hidden);
  // a house that sits inside another tile ("Inside Disney+": Pixar, Marvel …) lives on that tile's page, not on the shelf twice.
  // On a Kids profile a house whose home tile is not for kids stands on its own, so a family studio is never lost.
  // a retired tile's houses climb to the next tile up (or onto the shelf): nothing it held is lost
  return allBrands().filter((b) => isTile(b.id) && (!o.kids || b.kids) && !shownInside(b.id, at, isTile, o.kids));
}

const shownInside = (id: string, at: Date, isTile: (id: string) => boolean, kids?: boolean): boolean => {
  const home = homeTile(id, at, isTile);
  return !!home && (!kids || !!brandById(home)?.kids);
};

/** what the server knows about one tile's page: titles in each of its collections (null = unknown: slow or failed upstream) */
export interface TileEvidence {
  /** collection id → titles in its row (fewer than 4 = an empty row), or null when it could not be read */
  rows: Record<string, number | null>;
  /** the streaming services that resolve to a TMDB provider in this region; null = the provider list could not be read */
  services: ReadonlySet<ServiceId> | null;
}

/**
 * Which tiles retire on their own: a streaming service TMDB no longer lists (shut down or renamed out of reach), or a studio
 * whose every row came back with too few titles. Unknown is never empty: a row or provider list that could not be read keeps
 * the tile and is reported as `pending` (asked again), so a slow upstream never makes a tile vanish. A retired tile's houses
 * move to the next tile up (shelfBrands / familyOf with `hidden`).
 */
export function retiredTiles(e: TileEvidence): { retired: string[]; pending: string[] } {
  const retired: string[] = [];
  const pending: string[] = [];
  // a reading where many tiles look gone at once is a broken reading (an empty provider list, a TMDB outage that answers 200 with
  // nothing), not many shutdowns on one day: then nothing in that group retires, it is all unknown
  const svcTiles = allBrands().filter((b) => b.service);
  const services = e.services && svcTiles.filter((b) => !e.services!.has(b.service!)).length > Math.max(1, svcTiles.length / 4) ? null : e.services;
  const studioTiles = allBrands().filter((b) => !b.service);
  const emptyStudios = studioTiles.filter((b) => b.collections.length && b.collections.every((c) => e.rows[c] === 0)).length;
  const rowsTrusted = emptyStudios <= Math.max(2, studioTiles.length / 10);
  for (const b of allBrands()) {
    if (b.service) {
      if (!services) pending.push(b.id);
      else if (!services.has(b.service)) retired.push(b.id);
      continue;
    }
    const counts = b.collections.map((c) => e.rows[c]);
    if (counts.some((n) => typeof n === 'number' && n >= 4)) continue;
    if (!rowsTrusted || counts.some((n) => n === null || n === undefined)) pending.push(b.id);
    else retired.push(b.id);
  }
  return { retired, pending };
}

/** Registry checks (run by tests): unique ids, real collections, real services, valid logo files, every season has a label. */
export function validateBrands(): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const b of BRANDS) {
    if (ids.has(b.id)) errs.push(`duplicate brand ${b.id}`);
    ids.add(b.id);
    if (b.id === 'season') errs.push('"season" is reserved for the seasonal tile');
    if (b.logo && !/^\/[A-Za-z0-9_-]+\.(png|jpg|svg|webp)$/.test(b.logo)) errs.push(`${b.id}: bad logo path ${b.logo}`);
    if (b.tmdb && (!(b.tmdb.id > 0) || !b.tmdb.match)) errs.push(`${b.id}: bad tmdb lookup`);
    if (!entityById(b.id)) errs.push(`${b.id}: not in the ownership catalog (shared/catalog/owners.ts)`);
    for (const c of b.collections) if (!collectionById(c)) errs.push(`${b.id}: unknown collection ${c}`);
    if (!b.service && !b.collections.length) errs.push(`${b.id}: no service and no collections`);
    if (b.kids && b.collections.some((c) => collectionById(c) && !collectionById(c)!.kids) && !b.service) {
      // allowed: the BFF checks every title against the profile's rating ceiling; only note a brand with no kids collection at all
      if (!b.collections.some((c) => collectionById(c)?.kids)) errs.push(`${b.id}: marked kids but none of its collections is`);
    }
  }
  errs.push(...validateOwners());
  const themes = new Set<string>();
  for (const c of COLLECTIONS) if (c.theme) themes.add(c.theme);
  for (const t of themes) if (!(THEME_LABEL as Record<string, string>)[t]) errs.push(`no label for season ${t}`);
  // a holiday with no label of its own is named after its theme; that name must not belong to another holiday of the same theme
  // (Hispanic Heritage Month's card was titled "Black History Month" because both use the heritage look)
  for (const c of COLLECTIONS) {
    if (!c.theme || !c.window || c.season || c.label) continue;
    const other = COLLECTIONS.find((o) => o.theme === c.theme && o !== c && !o.season && o.label && o.label !== THEME_LABEL[c.theme!]);
    if (other) errs.push(`${c.id}: needs its own label (its theme ${c.theme} also covers ${other.label})`);
  }
  return errs;
}

