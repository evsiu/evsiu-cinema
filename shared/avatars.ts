// Profile avatars (round 20): streaming-app style tiles — one per well-known title, grouped by series/franchise.
// Nothing is stored on the NAS: shared/avatar-catalog.json is ids only; the picture is the title's TMDB poster, which the BFF
// resolves (GET /api/avatar-art/:kind/:id) and serves through the signed /api/img proxy (cached in the browser). Until the
// poster loads — or with no TMDB token, as in the demo — the tile shows its gradient and the title's initials.
// Older ids (Fluent emoji, art-glass motifs, library styles) are gone: an unknown stored id falls back to a stable default
// chosen from the profile's name.
import CATALOG from './avatar-catalog.json';

export interface AvatarEntry {
  id: string;
  label: string;
  /** the series / franchise row the picker groups it under */
  category: string;
  kind: 'movie' | 'tv';
  tmdb: number;
  keywords: string[];
  /** [centre, edge] of the tile's radial gradient (shown until the poster loads) */
  bg: [string, string];
}

export const AVATAR_CATALOG: readonly AvatarEntry[] = CATALOG as AvatarEntry[];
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

/** where an avatar's picture comes from (the BFF redirects to the signed TMDB poster) */
export function avatarArtPath(e: Pick<AvatarEntry, 'kind' | 'tmdb'>): string {
  return `/api/avatar-art/${e.kind}/${e.tmdb}`;
}

/** up to two initials for the placeholder tile */
export function avatarInitials(label: string): string {
  const w = label.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter((x) => x && !/^(the|a|an|of)$/i.test(x));
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? w[1]![0]! : '')).toUpperCase();
}

/** friendly defaults for a profile that never picked one (fixed list: adding avatars never changes anyone's default) */
const DEFAULT_POOL = [
  'the-mandalorian', 'spirited-away', 'toy-story', 'the-lion-king', 'stranger-things', 'avatar-the-last-airbender', 'finding-nemo', 'coco',
  'my-neighbor-totoro', 'moana', 'the-simpsons', 'bluey', 'encanto', 'frozen', 'up', 'wall-e', 'the-incredibles', 'kung-fu-panda',
  'how-to-train-your-dragon', 'shrek', 'ratatouille', 'inside-out', 'zootopia', 'big-hero-6', 'gravity-falls', 'adventure-time', 'rick-and-morty', 'arcane',
  'wednesday', 'the-bear', 'ted-lasso', 'the-office',
].filter((id) => BY_ID.has(id));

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
