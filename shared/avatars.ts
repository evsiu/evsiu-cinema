// Profile avatars (round 11): a curated set of Microsoft Fluent Emoji 3D (MIT — LICENSES/fluentui-emoji.txt), pinned to
// one upstream commit. scripts/fetch-avatars.mjs downloads them, re-encodes them to WebP (web/public/avatars/fluent/)
// and writes shared/avatar-catalog.json; nothing is drawn or generated here. Each avatar is shown as a Netflix-style
// tile: the emoji at ~70 % of a rounded-square tile, on a soft radial gradient in two Taliesin colours (`bg`). The web
// app draws the tile with CSS; the BFF draws the same tile with sharp (avatarBackgroundSvg + the same WebP) and uploads
// it as the Jellyfin user image, so Jellyfin's own apps show the same picture.
//
// Ids are stable ("fox", "rocket", …). Older ids — the 28 art-glass motifs of rounds 5–8 ("crane", "koi-night") and
// the round-9 library avatars ("dicebear-lorelei:ennis") — map deterministically to a Fluent avatar (legacyAvatarId),
// so existing profiles keep a stable picture without a migration.
import CATALOG from './avatar-catalog.json';

export const FLUENT_EMOJI_COMMIT = '1ffb34c752ecf5d402f04cfb4b392c77f57c54bc';

export const AVATAR_CATEGORIES = ['Animals', 'Faces', 'Characters', 'Fantasy', 'Food', 'Nature', 'Space', 'Sports & Games', 'Objects & Entertainment'] as const;
export type AvatarCategory = (typeof AVATAR_CATEGORIES)[number];

export interface AvatarEntry {
  id: string;
  label: string;
  category: AvatarCategory;
  keywords: string[];
  /** under web/public/avatars/fluent/ */
  file: string;
  /** [centre, edge] of the tile's radial gradient */
  bg: [string, string];
}

export const AVATAR_CATALOG: readonly AvatarEntry[] = CATALOG as AvatarEntry[];
export const AVATAR_COUNT = AVATAR_CATALOG.length;
const BY_ID = new Map(AVATAR_CATALOG.map((e) => [e.id, e]));

export function avatarEntry(id: string | undefined | null): AvatarEntry | undefined {
  return id ? BY_ID.get(id) : undefined;
}
export function isAvatarId(id: string | undefined | null): boolean {
  return !!id && BY_ID.has(id);
}

export function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ---------- legacy ids → Fluent ----------
/** the 28 art-glass motifs (rounds 5–8), by meaning */
export const LEGACY_MOTIFS: Readonly<Record<string, string>> = {
  crane: 'swan', owl: 'owl', fox: 'fox', koi: 'tropical-fish', saguaro: 'cactus', mesa: 'snow-capped-mountain', sunrise: 'sun',
  wave: 'water-wave', tree: 'deciduous-tree', prairie: 'sunflower', rings: 'ringed-planet', hummingbird: 'parrot', quail: 'baby-chick',
  butterfly: 'butterfly', jackrabbit: 'rabbit-face', moon: 'crescent-moon', lily: 'lotus', ginkgo: 'maple-leaf', pines: 'evergreen-tree',
  'prairie-window': 'artist-palette', turtle: 'turtle', hawk: 'eagle', agave: 'potted-plant', lantern: 'candle', dragonfly: 'lady-beetle',
  rain: 'cloud', cat: 'cat-face', elk: 'bison',
};
/** round 9 library styles: the six seeds each style offered map in order; any other seed by hash within the style */
const LEGACY_STYLES: Readonly<Record<string, { seeds: string[]; ids: string[] }>> = {
  'dicebear-notionists': { seeds: ['taliesin', 'robie', 'fallingwater', 'hollyhock', 'usonia', 'prairie'], ids: ['technologist', 'artist', 'scientist', 'detective', 'singer', 'cook'] },
  'dicebear-lorelei': { seeds: ['coonley', 'unity', 'ennis', 'darwin', 'martin', 'dana'], ids: ['princess', 'prince', 'woman-elf', 'man-elf', 'woman-superhero', 'man-superhero'] },
  'dicebear-glass': { seeds: ['imperial', 'storer', 'millard', 'freeman', 'larkin', 'midway'], ids: ['gem-stone', 'crystal-ball', 'sparkles', 'glowing-star', 'rainbow', 'milky-way'] },
  'dicebear-shapes': { seeds: ['johnson', 'wingspread', 'kentuck', 'pope', 'zimmerman', 'gordon'], ids: ['ringed-planet', 'comet', 'shooting-star', 'full-moon', 'sun', 'dizzy'] },
  'boring-bauhaus': { seeds: ['jacobs', 'westcott', 'heurtley', 'winslow', 'cheney', 'thomas'], ids: ['artist-palette', 'performing-arts', 'circus-tent', 'ferris-wheel', 'kite', 'balloon'] },
  'boring-marble': { seeds: ['hanna', 'walker', 'price', 'beth', 'marin', 'annunciation'], ids: ['water-wave', 'spiral-shell', 'lotus', 'hibiscus', 'cherry-blossom', 'snowflake'] },
};
const LIB_RE = /^([a-z-]+):([a-z0-9-]{1,40})$/;

/** a pre-round-11 avatar id → its Fluent avatar (undefined: not a legacy id) */
export function legacyAvatarId(id: string | undefined | null): string | undefined {
  if (!id) return undefined;
  const motif = LEGACY_MOTIFS[id.replace(/-(night|day)$/, '')];
  if (motif) return motif;
  const m = id.match(LIB_RE);
  const style = m ? LEGACY_STYLES[m[1]] : undefined;
  if (!style) return undefined;
  const i = style.seeds.indexOf(m![2]);
  return style.ids[i >= 0 ? i : fnv(m![2]) % style.ids.length];
}

/** friendly defaults for a profile that never picked one (fixed list: adding avatars never changes anyone's default) */
const DEFAULT_POOL = [
  'fox', 'cat-face', 'dog-face', 'panda', 'tiger-face', 'lion', 'koala', 'rabbit-face', 'bear', 'polar-bear', 'monkey-face', 'wolf',
  'frog', 'penguin', 'owl', 'pig-face', 'raccoon', 'sloth', 'otter', 'unicorn', 'dragon-face', 'robot', 'alien', 'ghost',
  'grinning-face', 'smiling-face-with-sunglasses', 'star-struck', 'nerd-face', 'cowboy-hat-face', 'partying-face', 'astronaut', 'ninja',
] as const;

/** a deterministic default from a seed (the profile's name) */
export function defaultAvatarFor(seed: string): string {
  return DEFAULT_POOL[fnv(`name:${seed}`) % DEFAULT_POOL.length];
}

/** a random default for a new profile (the editor; stable once saved) */
export function randomAvatarId(rand: () => number = Math.random): string {
  return DEFAULT_POOL[Math.floor(rand() * DEFAULT_POOL.length) % DEFAULT_POOL.length];
}

/** what to show for a stored id: itself, its legacy mapping, else the name's default */
export function resolveAvatarId(id: string | undefined | null, name: string): string {
  if (isAvatarId(id)) return id!;
  return legacyAvatarId(id) ?? defaultAvatarFor(name);
}

/** what a write may store: a catalog id (legacy ids from an older app are translated); undefined = unknown → reject */
export function normalizeAvatarInput(id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;
  if (isAvatarId(id)) return id;
  const l = legacyAvatarId(id);
  return l && isAvatarId(l) ? l : undefined;
}

// ---------- the tile ----------
/** the radial gradient's geometry, shared by CSS and SVG: centre (50 %, 30 %), reaching the farthest corner */
const GX = 0.5;
const GY = 0.3;
const GR = Math.hypot(GX, 1 - GY);
/** share of the tile the emoji fills */
export const AVATAR_ART_SCALE = 0.7;

export function avatarBackground(e: Pick<AvatarEntry, 'bg'>): string {
  return `radial-gradient(circle farthest-corner at ${GX * 100}% ${GY * 100}%, ${e.bg[0]} 0%, ${e.bg[1]} 100%)`;
}

/** the rounded-square ("squircle") outline in a 96 box — the shape of every avatar and of uploaded photos */
export const SQUIRCLE_96 = 'M48,0 C9,0 0,9 0,48 C0,87 9,96 48,96 C87,96 96,87 96,48 C96,9 87,0 48,0 Z';

/** the tile's background (gradient, clipped to the squircle) as SVG — the BFF composites the emoji on it */
export function avatarBackgroundSvg(e: Pick<AvatarEntry, 'bg'>, size: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 96 96">` +
    `<defs><radialGradient id="g" cx="${GX}" cy="${GY}" r="${GR.toFixed(4)}" fx="${GX}" fy="${GY}"><stop offset="0" stop-color="${e.bg[0]}"/><stop offset="1" stop-color="${e.bg[1]}"/></radialGradient></defs>` +
    `<path d="${SQUIRCLE_96}" fill="url(#g)"/></svg>`
  );
}

/** the squircle as an opaque mask (for cutting the composed tile's corners) */
export function squircleMaskSvg(size: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 96 96"><path d="${SQUIRCLE_96}" fill="#fff"/></svg>`;
}

// ---------- search ----------
/** picker search: every word of the query must start a word of the label or a keyword (case-insensitive) */
export function searchAvatars(q: string, list: readonly AvatarEntry[] = AVATAR_CATALOG): AvatarEntry[] {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return [...list];
  return list.filter((e) => {
    const hay = [...e.label.toLowerCase().split(/[^a-z0-9]+/), ...e.keywords, e.category.toLowerCase()];
    return words.every((w) => hay.some((h) => h.startsWith(w)));
  });
}
