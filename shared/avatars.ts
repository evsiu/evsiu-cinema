// Profile avatars: every DiceBear style (https://www.dicebear.com/styles/ — 61 of them), drawn from a style + a seed (+ optional options).
// Nothing is stored or downloaded: the SVG is made in the app and on the server (for Jellyfin's own user image). A picker row of 24 faces
// per style (ids d-<style>-<seed>, stable), and a studio for customising one: any style, seed, colours, parts (ids c-<style>.<options>).
// A stored id that no longer exists (the old movie-poster avatars) falls back to a stable default chosen from the profile's name.
// Artwork per style is by its designer under the licence in its definition (https://www.dicebear.com/licenses/); the code is MIT.
import './structured-clone-polyfill';
import { Avatar, OptionsDescriptor, Style } from '@dicebear/core';
import { AVATAR_STYLES, type AvatarStyleInfo } from './avatar-styles';

export { AVATAR_STYLES };
export type { AvatarStyleInfo };
export type AvatarOptions = Record<string, unknown>;
const STYLE_BY_KEY = new Map(AVATAR_STYLES.map((x) => [x.key, x]));
export const isAvatarStyle = (key: string): boolean => STYLE_BY_KEY.has(key);

export interface AvatarEntry {
  id: string;
  label: string;
  /** the picker row: the style's name ("Custom" for a customised face) */
  category: string;
  keywords: string[];
  /** [centre, edge] of the tile's gradient (what shows until the face is drawn) */
  bg: [string, string];
  style: string;
  /** the DiceBear seed that draws this face */
  seed: string;
  /** the face's flat background colour (hex, no #) — used when the style takes one and no options say otherwise */
  face: string;
  /** a customised face's options */
  options?: AvatarOptions;
}

/** 24 seeds offered per style (their ids are stable: appending never changes anyone's pick) */
const SEEDS = [
  'biscuit', 'pepper', 'maple', 'mochi', 'pickle', 'waffles', 'sprout', 'noodle', 'clover', 'pixel', 'nimbus', 'comet',
  'ziggy', 'bubbles', 'peanut', 'juniper', 'marble', 'tango', 'sunny', 'olive', 'ember', 'cosmo', 'pebble', 'dash',
];
const FACE = ['ffd5dc', 'ffdfbf', 'fff3a8', 'd1f4c7', 'c0e8ff', 'd9cfff', 'ffc9e6', 'b8f0e3'];
const DEEP = ['d9446a', 'd9822b', 'c9a400', '3f9d4a', '2f86c9', '6f58d6', 'c9449a', '1f9d86'];
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
const sum = (seed: string) => [...seed].reduce((n, c) => n + c.charCodeAt(0), 0);

function makeEntry(style: AvatarStyleInfo, seed: string): AvatarEntry {
  const i = sum(seed) % FACE.length;
  return {
    id: `d-${style.key}-${seed}`,
    label: `${cap(seed)} · ${style.label}`,
    category: style.label,
    keywords: [seed, ...style.label.toLowerCase().split(/[^a-z0-9]+/), style.group.toLowerCase(), 'avatar'],
    bg: [`#${FACE[i]}`, `#${DEEP[i]}`] as [string, string],
    style: style.key,
    seed,
    face: FACE[i]!,
  };
}
export const AVATAR_CATALOG: readonly AvatarEntry[] = AVATAR_STYLES.flatMap((style) => SEEDS.map((seed) => makeEntry(style, seed)));
export const AVATAR_COUNT = AVATAR_CATALOG.length;
/** the picker's rows (style names), in catalog order */
export const AVATAR_CATEGORIES: readonly string[] = [...new Set(AVATAR_CATALOG.map((e) => e.category))];
export type AvatarCategory = string;
const BY_ID = new Map(AVATAR_CATALOG.map((e) => [e.id, e]));

// ---------- customised faces: c-<style>.<base64url({s: seed, o: options})> ----------
const b64 = {
  enc: (t: string) => btoa(unescape(encodeURIComponent(t))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (t: string) => decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/')))),
};
const SEED_RE = /^[\p{L}\p{N} ._'-]{1,40}$/u;
const OPT_KEY_RE = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
const OPT_STR_RE = /^[#\w .,:-]{0,40}$/;
function cleanOptions(o: unknown): AvatarOptions | undefined {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
  const out: AvatarOptions = {};
  const entries = Object.entries(o as Record<string, unknown>);
  if (entries.length > 60) return undefined;
  for (const [k, v] of entries) {
    if (!OPT_KEY_RE.test(k)) return undefined;
    const ok = (x: unknown) => typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && OPT_STR_RE.test(x));
    if (Array.isArray(v)) {
      if (v.length > 24 || !v.every(ok)) return undefined;
    } else if (!ok(v)) return undefined;
    out[k] = v;
  }
  return out;
}
/** the id of a customised face */
export function customAvatarId(style: string, seed: string, options: AvatarOptions): string {
  return `c-${style}.${b64.enc(JSON.stringify({ s: seed, o: options }))}`;
}
function parseCustom(id: string): AvatarEntry | undefined {
  if (!id.startsWith('c-') || id.length > 900) return undefined;
  const dot = id.indexOf('.');
  const style = STYLE_BY_KEY.get(id.slice(2, dot));
  if (!style || dot < 0) return undefined;
  try {
    const j = JSON.parse(b64.dec(id.slice(dot + 1))) as { s?: unknown; o?: unknown };
    if (typeof j.s !== 'string' || !SEED_RE.test(j.s)) return undefined;
    const options = cleanOptions(j.o ?? {});
    if (!options) return undefined;
    const bgc = Array.isArray(options.backgroundColor) ? String(options.backgroundColor[0] ?? '') : '';
    const i = sum(j.s) % FACE.length;
    return { id, label: 'Custom', category: 'Custom', keywords: ['custom', j.s.toLowerCase()], bg: [`#${/^[0-9a-f]{6}$/i.test(bgc) ? bgc : FACE[i]}`, `#${DEEP[i]}`], style: style.key, seed: j.s, face: /^[0-9a-f]{6}$/i.test(bgc) ? bgc : FACE[i]!, options };
  } catch {
    return undefined;
  }
}
/** d-<style>-<seed>: any seed of any style is a face (the picker lists 24 per style) */
function parsePreset(id: string): AvatarEntry | undefined {
  if (!id.startsWith('d-') || id.length > 70) return undefined;
  for (const style of AVATAR_STYLES) {
    const pre = `d-${style.key}-`;
    if (id.startsWith(pre) && /^[a-z0-9]{1,24}$/.test(id.slice(pre.length))) return makeEntry(style, id.slice(pre.length));
  }
  return undefined;
}
export function avatarEntry(id: string | undefined | null): AvatarEntry | undefined {
  return id ? BY_ID.get(id) ?? parsePreset(id) ?? parseCustom(id) : undefined;
}
export function isAvatarId(id: string | undefined | null): boolean {
  return !!id && !!avatarEntry(id);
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
const DEFAULT_POOL = AVATAR_CATALOG.filter((e) => e.style === 'fun-emoji').map((e) => e.id);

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

/** what a write may store: a catalog / custom id; undefined = unknown → reject */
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

// ---------- drawing ----------
type Descriptor = ReturnType<OptionsDescriptor['toJSON']>;
export interface LoadedStyle {
  style: Style;
  /** every option the style accepts (type / range / values) — the studio builds its controls from this */
  descriptor: Descriptor;
  definition: { components?: Record<string, { variants?: Record<string, unknown> }>; colors?: Record<string, { values?: string[] }>; meta?: { license?: { name?: string }; creator?: { name?: string } } };
}
type DefLoader = (key: string) => Promise<unknown>;
let defLoader: DefLoader = async (key) => {
  const m = (await STYLE_BY_KEY.get(key)!.load()) as { default?: unknown };
  return m.default ?? m;
};
/** where style definitions come from (the browser lazy-loads the JSON chunk; the server reads the file) */
export function setAvatarStyleLoader(f: DefLoader): void {
  defLoader = f;
}
const STYLES = new Map<string, Promise<LoadedStyle>>();
export function loadAvatarStyle(key: string): Promise<LoadedStyle> {
  let p = STYLES.get(key);
  if (!p) {
    if (!STYLE_BY_KEY.has(key)) return Promise.reject(new Error(`unknown avatar style ${key}`));
    p = defLoader(key).then((def) => {
      const style = new Style(def as never);
      return { style, descriptor: new OptionsDescriptor(style).toJSON(), definition: def as LoadedStyle['definition'] };
    });
    p.catch(() => STYLES.delete(key));
    STYLES.set(key, p);
  }
  return p;
}

/** the options a face is drawn with: its own, or (a picker face) the face colour as the background where the style takes one */
function drawOptions(e: Pick<AvatarEntry, 'seed' | 'face' | 'options'>, d: Descriptor, size: number): Record<string, unknown> {
  const base: Record<string, unknown> = e.options ? { ...e.options } : d.backgroundColor ? { backgroundColor: [e.face] } : {};
  for (const k of Object.keys(base)) if (!(k in d)) delete base[k]; // an option this style does not have is dropped, never an error
  return { ...base, seed: e.seed, size, borderRadius: 0 };
}
/** options → an SVG string with a loaded style (the studio redraws with this on every change) */
export function renderAvatarSvg(s: LoadedStyle, e: Pick<AvatarEntry, 'seed' | 'face' | 'options'>, size = 96): string {
  return new Avatar(s.style, drawOptions(e, s.descriptor, size) as never).toString();
}

const FACE_SVG = new Map<string, string>();
const PENDING = new Map<string, Promise<string>>();
/** the face as an SVG string if its style is already loaded and drawn (else undefined — call loadAvatarFace) */
export function avatarFaceSvgSync(e: Pick<AvatarEntry, 'id'>, size = 96): string | undefined {
  return FACE_SVG.get(`${e.id}:${size}`);
}
/** the avatar's face as an SVG string (square, no corner radius — the tile clips it to the squircle); the style's definition loads on first use */
export function loadAvatarFace(e: Pick<AvatarEntry, 'id' | 'style' | 'seed' | 'face' | 'options'>, size = 96): Promise<string> {
  const k = `${e.id}:${size}`;
  const hit = FACE_SVG.get(k);
  if (hit) return Promise.resolve(hit);
  let p = PENDING.get(k);
  if (!p) {
    p = loadAvatarStyle(e.style).then((s) => {
      const v = renderAvatarSvg(s, e, size);
      FACE_SVG.set(k, v);
      PENDING.delete(k);
      return v;
    });
    p.catch(() => PENDING.delete(k));
    PENDING.set(k, p);
  }
  return p;
}
