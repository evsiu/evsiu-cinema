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
import { COLLECTIONS, collectionById, daysUntilWindowOpens, leadTheme, seasonalNow, type CollectionDef, type SeasonTheme } from './collections';
import type { ServiceId } from './services';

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
  { id: 'starwars', label: 'Star Wars', tagline: 'A long time ago — now in order', kind: 'franchise', logo: '/tlVSws0RvvtPBwViUyOFAO0vcQS.png', collections: ['star-wars', 'lucasfilm', 'indiana-jones'],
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
  { id: 'dc', label: 'DC Studios', tagline: 'Gotham, Metropolis and the multiverse', kind: 'franchise', logo: '/2Tc1P3Ac8M479naPp1kYT3izLS5.png', collections: ['dc'],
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
  { id: 'mgm', label: 'MGM', tagline: 'Ars gratia artis', kind: 'studio', tmdb: { kind: 'company', id: 21, match: 'metro' }, collections: ['mgm'],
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
  { id: 'anime', label: 'Anime', tagline: 'Series and films, subbed or dubbed', kind: 'franchise', collections: ['anime', 'anime-action', 'anime-fantasy', 'anime-slice'],
    look: { accent: '#ff9a8a', deep: '#3a0e3a', motif: 'plain', align: 'center', lettering: 'jost' } },
];

export const brandById = (id: string): BrandDef | undefined => BRANDS.find((b) => b.id === id);

// ---------- the seasonal tile (always first) ----------

export const THEME_LABEL: Record<SeasonTheme, string> = {
  halloween: 'Halloween', harvest: 'Thanksgiving', christmas: 'Christmas', newyear: 'New Year', valentine: 'Valentine’s', heritage: 'Black History Month',
  awards: 'Awards Season', spring: 'Spring', pride: 'Pride', summer: 'Summer', school: 'Back to School',
  patriotic: 'Remembrance', lunar: 'Lunar New Year', lights: 'Hanukkah', diya: 'Diwali', seder: 'Passover', crescent: 'Ramadan & Eid', sports: 'Game Day', winter: 'Winter', family: 'Family', earth: 'Earth',
};

export interface SeasonTile {
  /** a season is on (true) or this is the next one (false: "Coming up") */
  live: boolean;
  theme: SeasonTheme;
  label: string;
  /** the collections that make the page (live: every one in its window; coming up: the next season's) */
  collections: string[];
  /** a short line under the label */
  line: string;
  /** days until it starts (coming up) */
  inDays?: number;
}

/** Days from `at` to the next start of this collection's window (0 when it is on today). */
export function daysUntilWindow(def: CollectionDef, at: Date): number {
  return def.window ? daysUntilWindowOpens(def.window, at) : Infinity;
}

/**
 * The first tile of the shelf. While a season is on: that season, with the page showing every collection live now.
 * Between seasons: the next one that starts, labelled "Coming up" with its date — never an empty or missing tile.
 * A Kids profile only gets seasons that have a family collection.
 */
export function seasonTile(at: Date, o: { kids?: boolean; only?: ReadonlySet<string> } = {}): SeasonTile {
  // `only`: the collections the server says really have titles — a season with nothing behind it never leads the tile
  const live = seasonalNow(at, { kids: o.kids }).filter((c) => !o.only || o.only.has(c.id));
  const theme0 = leadTheme(live);
  if (theme0) {
    // the most specific season wins when several are live (a holiday over the long season around it; Christmas over Thanksgiving)
    const cols = live.filter((c) => c.theme === theme0);
    const labels = [...new Set(cols.map((c) => c.label).filter(Boolean))];
    return { live: true, theme: theme0, label: labels.length === 1 ? labels[0]! : THEME_LABEL[theme0], collections: cols.map((c) => c.id), line: 'In season now' };
  }
  const upcoming = COLLECTIONS.filter((c) => c.group === 'seasonal' && c.theme && c.window && (!o.kids || c.kids))
    .map((c) => ({ c, in: daysUntilWindow(c, at) }))
    .sort((a, b) => a.in - b.in || COLLECTIONS.indexOf(a.c) - COLLECTIONS.indexOf(b.c))[0]!;
  const theme = upcoming.c.theme!;
  return {
    live: false,
    theme,
    label: upcoming.c.label ?? THEME_LABEL[theme],
    collections: COLLECTIONS.filter((c) => c.theme === theme && c.window && (!o.kids || c.kids) && (c.label ?? THEME_LABEL[theme]) === (upcoming.c.label ?? THEME_LABEL[theme])).map((c) => c.id),
    line: upcoming.in <= 1 ? 'Starts tomorrow' : `Coming up · in ${upcoming.in} days`,
    inDays: upcoming.in,
  };
}

/** the shelf's tile order for a profile: the season first, then the brands (Kids: only the family-safe houses) */
export function shelfBrands(o: { kids?: boolean } = {}): BrandDef[] {
  return BRANDS.filter((b) => !o.kids || b.kids);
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
    for (const c of b.collections) if (!collectionById(c)) errs.push(`${b.id}: unknown collection ${c}`);
    if (!b.service && !b.collections.length) errs.push(`${b.id}: no service and no collections`);
    if (b.kids && b.collections.some((c) => collectionById(c) && !collectionById(c)!.kids) && !b.service) {
      // allowed: the BFF checks every title against the profile's rating ceiling; only note a brand with no kids collection at all
      if (!b.collections.some((c) => collectionById(c)?.kids)) errs.push(`${b.id}: marked kids but none of its collections is`);
    }
  }
  const themes = new Set<string>();
  for (const c of COLLECTIONS) if (c.theme) themes.add(c.theme);
  for (const t of themes) if (!(THEME_LABEL as Record<string, string>)[t]) errs.push(`no label for season ${t}`);
  return errs;
}

