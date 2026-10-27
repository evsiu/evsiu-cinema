// Profile avatars: the "Fun Emoji" set from DiceBear (https://www.dicebear.com/styles/fun-emoji/ — design by Davis Uche, CC BY 4.0;
// the DiceBear code is MIT). Ready-made emoji faces, one per seed: nothing is stored or downloaded, the SVG is drawn from the seed in the
// app and on the server (for Jellyfin's own user image). A stored id that no longer exists (the old movie-poster avatars) falls back to a
// stable default chosen from the profile's name.
import { createAvatar } from '@dicebear/core';
import * as funEmoji from '@dicebear/fun-emoji';

export interface AvatarEntry {
  id: string;
  label: string;
  /** the row the picker groups it under */
  category: string;
  keywords: string[];
  /** [centre, edge] of the tile's gradient (what the picker and the placeholder show) */
  bg: [string, string];
  /** the DiceBear seed that draws this face */
  seed: string;
  /** the face's flat background colour (hex, no #) */
  face: string;
}

const SEEDS = [
  'Biscuit', 'Pepper', 'Maple', 'Mochi', 'Pickle', 'Waffles', 'Sprout', 'Noodle', 'Clover', 'Pixel', 'Nimbus', 'Comet',
  'Ziggy', 'Bubbles', 'Peanut', 'Juniper', 'Marble', 'Tango', 'Sunny', 'Olive', 'Ember', 'Cosmo', 'Pebble', 'Dash',
  'Gizmo', 'Poppy', 'Rocket', 'Sparky', 'Taffy', 'Wiggles', 'Zephyr', 'Bean', 'Cricket', 'Doodle', 'Fizz', 'Gadget',
  'Hobbit', 'Jellybean', 'Kiwi', 'Lemon', 'Mango', 'Nugget', 'Orbit', 'Pumpkin', 'Quill', 'Ranger', 'Sushi', 'Toast',
  'Waffle', 'Yoyo', 'Zig', 'Alfie', 'Bongo', 'Cupcake', 'Domino', 'Eclipse', 'Fable', 'Gumbo', 'Hazel', 'Indigo',
];
const FACE = ['ffd5dc', 'ffdfbf', 'fff3a8', 'd1f4c7', 'c0e8ff', 'd9cfff', 'ffc9e6', 'b8f0e3'];
const DEEP = ['d9446a', 'd9822b', 'c9a400', '3f9d4a', '2f86c9', '6f58d6', 'c9449a', '1f9d86'];
export const AVATAR_CATALOG: readonly AvatarEntry[] = SEEDS.map((seed, i) => ({
  id: `d-${seed.toLowerCase()}`,
  label: seed,
  category: 'Fun faces',
  keywords: [seed.toLowerCase(), 'emoji', 'face', 'fun'],
  bg: [`#${FACE[i % FACE.length]}`, `#${DEEP[i % DEEP.length]}`] as [string, string],
  seed,
  face: FACE[i % FACE.length]!,
}));
export const AVATAR_COUNT = AVATAR_CATALOG.length;
/** series in catalog order */
export const AVATAR_CATEGORIES: readonly string[] = [...new Set(AVATAR_CATALOG.map((e) => e.category))];
export type AvatarCategory = string;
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

/** up to two initials for the placeholder tile */
export function avatarInitials(label: string): string {
  const w = label.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter((x) => x && !/^(the|a|an|of)$/i.test(x));
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? w[1]![0]! : '')).toUpperCase();
}

/** friendly defaults for a profile that never picked one (fixed list: adding avatars never changes anyone's default) */
const DEFAULT_POOL = AVATAR_CATALOG.map((e) => e.id);

/** a deterministic default from a seed (the profile's name) */
export function defaultAvatarFor(seed: string): string {
  return DEFAULT_POOL[fnv(`name:${seed}`) % DEFAULT_POOL.length]!;
}

/** a random default for a new profile (the editor; stable once saved) */
export function randomAvatarId(rand: () => number = Math.random): string {
  return DEFAULT_POOL[Math.floor(rand() * DEFAULT_POOL.length) % DEFAULT_POOL.length]!;
}

/** what to show for a stored id: itself, else the name's default */
export function resolveAvatarId(id: string | undefined | null, name: string): string {
  return isAvatarId(id) ? id! : defaultAvatarFor(name);
}

/** what a write may store: a catalog id; undefined = unknown → reject */
export function normalizeAvatarInput(id: unknown): string | undefined {
  return typeof id === 'string' && isAvatarId(id) ? id : undefined;
}

// ---------- the tile ----------
/** the radial gradient's geometry, shared by CSS and SVG: centre (50 %, 30 %), reaching the farthest corner */
const GX = 0.5;
const GY = 0.3;
const GR = Math.hypot(GX, 1 - GY);

export function avatarBackground(e: Pick<AvatarEntry, 'bg'>): string {
  return `radial-gradient(circle farthest-corner at ${GX * 100}% ${GY * 100}%, ${e.bg[0]} 0%, ${e.bg[1]} 100%)`;
}

/** the rounded-square ("squircle") outline in a 96 box — the shape of every avatar and of uploaded photos */
export const SQUIRCLE_96 = 'M48,0 C9,0 0,9 0,48 C0,87 9,96 48,96 C87,96 96,87 96,48 C96,9 87,0 48,0 Z';

/** the tile's background (gradient, clipped to the squircle) as SVG — the BFF composites the poster on it */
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
    const hay = [...e.label.toLowerCase().split(/[^a-z0-9]+/), ...e.keywords, ...e.category.toLowerCase().split(/[^a-z0-9]+/)];
    return words.every((w) => hay.some((h) => h.startsWith(w)));
  });
}

const FACE_SVG = new Map<string, string>();
/** the avatar's face as an SVG string (square, no corner radius — the tile clips it to the squircle); memoised */
export function avatarFaceSvg(e: Pick<AvatarEntry, 'id' | 'seed' | 'face'>, size = 96): string {
  const k = `${e.id}:${size}`;
  let v = FACE_SVG.get(k);
  if (!v) {
    v = createAvatar(funEmoji, { seed: e.seed, size, radius: 0, backgroundColor: [e.face] }).toString();
    FACE_SVG.set(k, v);
  }
  return v;
}
