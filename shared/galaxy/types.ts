// The Map's galaxy: every movie and show with enough TMDB votes (10+, Edison's pick on 11 Dec 2026, about 128,500 titles) as
// one point in a shared 3D space, placed by taste. Built weekly on the server (server/src/catalog/galaxy.ts), drawn by the web
// app, and overlaid per profile (what you watched / listed, and the picks).
//
// A title's key packs kind and TMDB id into one integer: movie = id * 2, show = id * 2 + 1.

export type GalaxyKind = 'movie' | 'tv';

export const galaxyKey = (kind: GalaxyKind, tmdbId: number): number => tmdbId * 2 + (kind === 'tv' ? 1 : 0);
export const keyKind = (key: number): GalaxyKind => (key % 2 ? 'tv' : 'movie');
export const keyTmdbId = (key: number): number => Math.floor(key / 2);

/** one title as the crawler keeps it (compact: 128k of these sit in memory while the galaxy is built) */
export interface GTitle {
  key: number;
  /** English title */
  t: string;
  /** release / first-air year (0 = unknown) */
  y: number;
  /** TMDB vote count and average */
  v: number;
  r: number;
  /** poster path ("/abc.jpg") */
  p?: string;
  /** TMDB genre ids */
  g: number[];
  /** original language (ISO 639-1) */
  l?: string;
  /** TMDB keyword ids */
  kw: number[];
  /** director(s) / creator(s) first, then the top-billed cast (TMDB person ids) */
  pp: number[];
  /** TMDB recommendations (page 1), as galaxy keys, in TMDB's order */
  rec: number[];
  /** the movie's TMDB collection (film series) */
  c?: number;
}

/** why two titles are linked: the strongest real shared fact */
export type LinkWhy = 'franchise' | 'fans' | 'people' | 'keyword' | 'genre';

export interface GLink {
  /** index of the other title in the galaxy */
  to: number;
  /** link strength, 0..1 (the best link of the title is 1) */
  w: number;
  why: LinkWhy;
  /** the shared keyword id (why = 'keyword') or person id (why = 'people') */
  ref?: number;
}

export interface GRegion {
  id: number;
  /** "Superhero", "Korean drama", "Space" */
  name: string;
  /** colour hue, 0..360 */
  hue: number;
  size: number;
  /** centroid, in the galaxy's own units (radius ~1000) */
  x: number;
  y: number;
  z: number;
}

/** what the web app downloads (packed, see pack.ts) */
export interface Galaxy {
  builtAt: number;
  keys: Int32Array;
  /** x, y, z per title (galaxy units) */
  pos: Float32Array;
  region: Uint16Array;
  /** blended colour hue per title, 0..255 → 0..360° */
  hue: Uint8Array;
  /** how well known, 0..255 (log10 of votes × 50) */
  fame: Uint8Array;
  regions: GRegion[];
}

export const GALAXY_RADIUS = 1000;

/** a link as the node endpoint answers it */
export interface GalaxyNodeLink {
  key: number;
  title: string;
  year: number;
  why: LinkWhy;
  /** the keyword or person behind the link */
  label?: string;
  w: number;
}

export interface GalaxyNode {
  key: number;
  kind: GalaxyKind;
  tmdbId: number;
  /** the app's title id ("tmdb-movie-603"): /title/{movie|show}/{titleId} */
  titleId: string;
  title: string;
  year: number;
  /** poster URL (through the app's image proxy) */
  poster?: string;
  votes: number;
  rating: number;
  region: number;
  links: GalaxyNodeLink[];
}
