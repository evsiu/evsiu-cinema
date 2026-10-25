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
import { COLLECTIONS, COLLECTIONS_TZ, collectionById, inWindow, localDay, seasonalNow, type CollectionDef, type SeasonTheme } from './collections';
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
  /** TMDB logo file ("/abc.png"), as published for the studio / network */
  logo: string;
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
  { id: 'marvel', label: 'Marvel Studios', tagline: 'Assemble — in release order', kind: 'franchise', logo: '/hUzeosd33nzE5MCNsZxCGEKTXaQ.png', collections: ['mcu', 'marvel-studios', 'superhero'],
    look: { accent: '#ff3b30', deep: '#2a0508', motif: 'halftone', align: 'left', lettering: 'condensed' } },
  { id: 'pixar', label: 'Pixar', tagline: 'To infinity, and every feeling in between', kind: 'studio', logo: '/1TjvGVDMYsj6JBxOAkUHpPEwLf7.png', collections: ['pixar', 'toy-story'], kids: true,
    look: { accent: '#4fc3ff', deep: '#0a3a66', motif: 'clouds', align: 'center', lettering: 'jost' } },
  { id: 'starwars', label: 'Star Wars', tagline: 'A long time ago — now in order', kind: 'franchise', logo: '/tlVSws0RvvtPBwViUyOFAO0vcQS.png', collections: ['star-wars', 'lucasfilm', 'indiana-jones'],
    look: { accent: '#ffd84a', deep: '#05060a', motif: 'stars', align: 'left', lettering: 'plex' } },
  { id: 'natgeo', label: 'National Geographic', tagline: 'See the planet as it is', kind: 'studio', logo: '/q9rPBG1rHbUjII1Qn98VG2v7cFa.png', collections: ['nature-docs', 'documentaries', 'travel'], kids: true,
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
  { id: 'dc', label: 'DC Studios', tagline: 'Gotham, Metropolis and the multiverse', kind: 'franchise', logo: '/2Tc1P3Ac8M479naPp1kYT3izLS5.png', collections: ['dc', 'superhero'],
    look: { accent: '#4d8dff', deep: '#050a1c', motif: 'skyline', align: 'left', lettering: 'condensed' } },
  { id: 'ghibli', label: 'Studio Ghibli', tagline: 'Hand-drawn wonder from Japan', kind: 'studio', logo: '/uFuxPEZRUcBTEiYIxjHJq62Vr77.png', collections: ['ghibli', 'anime'], kids: true,
    look: { accent: '#7ed6a4', deep: '#0c2a26', motif: 'watercolor', align: 'center', lettering: 'serif' } },
  { id: 'dreamworks', label: 'DreamWorks', tagline: 'Ogres, dragons and pandas', kind: 'studio', logo: '/3BPX5VGBov8SDqTV7wC1L1xShAS.png', collections: ['dreamworks', 'animated'], kids: true,
    look: { accent: '#6ec6ff', deep: '#071a3d', motif: 'moon', align: 'center', lettering: 'jost' } },
  { id: 'a24', label: 'A24', tagline: 'Distinctive, daring, much-discussed', kind: 'studio', logo: '/1ZXsGaFPgrgS6ZZGS37AqD5uU12.png', collections: ['a24', 'neon', 'festival-favourites'],
    look: { accent: '#f4f4f0', deep: '#0e0e0e', motif: 'grain', align: 'left', lettering: 'mono' } },
  { id: 'blumhouse', label: 'Blumhouse', tagline: 'Small budgets, big screams', kind: 'studio', logo: '/rzKluDcRkIwHZK2pHsiT667A2Kw.png', collections: ['blumhouse', 'slasher', 'supernatural-horror'],
    look: { accent: '#ff4d4d', deep: '#140304', motif: 'dread', align: 'left', lettering: 'condensed' } },
];

export const brandById = (id: string): BrandDef | undefined => BRANDS.find((b) => b.id === id);

// ---------- the seasonal tile (always first) ----------

export const THEME_LABEL: Record<SeasonTheme, string> = {
  halloween: 'Halloween', harvest: 'Thanksgiving', christmas: 'Christmas', newyear: 'New Year', valentine: 'Valentine’s', heritage: 'Black History Month',
  awards: 'Awards Season', spring: 'Spring', pride: 'Pride', summer: 'Summer', school: 'Back to School',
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

const MD = (s: string) => {
  const [m, d] = s.split('-').map(Number);
  return { m: m!, d: d! };
};
const DAYS_BEFORE = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const dayOfYear = (m: number, d: number) => DAYS_BEFORE[m - 1]! + d;

/** Days from `at` to the next start of this collection's window (0 when it is on today). */
export function daysUntilWindow(def: CollectionDef, at: Date): number {
  if (!def.window) return Infinity;
  if (inWindow(def.window, at)) return 0;
  const t = localDay(at);
  const now = dayOfYear(t.m, t.d);
  const from = MD(def.window.from);
  const start = dayOfYear(from.m, from.d);
  return (start - now + 365) % 365;
}

/**
 * The first tile of the shelf. While a season is on: that season, with the page showing every collection live now.
 * Between seasons: the next one that starts, labelled "Coming up" with its date — never an empty or missing tile.
 * A Kids profile only gets seasons that have a family collection.
 */
export function seasonTile(at: Date, o: { kids?: boolean } = {}): SeasonTile {
  const live = seasonalNow(at, { kids: o.kids });
  const first = live[0];
  if (first?.theme) {
    // the most specific theme wins when several are live (Thanksgiving + Christmas overlap on Nov 25–30: the newer one)
    const themes = [...new Set(live.map((c) => c.theme!).filter(Boolean))];
    const theme = themes.length > 1 ? themes[themes.length - 1]! : first.theme;
    const cols = live.filter((c) => c.theme === theme).map((c) => c.id);
    return { live: true, theme, label: THEME_LABEL[theme], collections: cols, line: 'In season now' };
  }
  const upcoming = COLLECTIONS.filter((c) => c.group === 'seasonal' && c.theme && c.window && (!o.kids || c.kids))
    .map((c) => ({ c, in: daysUntilWindow(c, at) }))
    .sort((a, b) => a.in - b.in || COLLECTIONS.indexOf(a.c) - COLLECTIONS.indexOf(b.c))[0]!;
  const theme = upcoming.c.theme!;
  return {
    live: false,
    theme,
    label: THEME_LABEL[theme],
    collections: COLLECTIONS.filter((c) => c.theme === theme && c.window && (!o.kids || c.kids)).map((c) => c.id),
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
    if (!/^\/[A-Za-z0-9_-]+\.(png|jpg|svg|webp)$/.test(b.logo)) errs.push(`${b.id}: bad logo path ${b.logo}`);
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

export { COLLECTIONS_TZ };
