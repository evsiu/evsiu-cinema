// Procedural placeholder art in a geometric language. Ten families — Prairie horizon, art-glass
// window, Coonley rings, tree of life, Usonian planes, hollyhock, textile block, Guggenheim spiral, Fallingwater
// terraces, desert hills — each with seeded composition (mirroring, density, placement), drawn in one of twelve
// night palettes or ten day palettes (round 8: the day theme gets light art, so nothing dark fades into the sand
// background). Deterministic per seed + theme. Used by MockSource and wherever a live title has no artwork.
import type { ImageRef } from '../../../shared/types';

export type Palette = { bg: string; bg2: string; a: string; b: string; c: string; ink: string; light?: boolean };
export type ArtTheme = 'night' | 'day';

// Night: dark grounds with distinct hue casts (teal, oxblood, ochre, olive, plum, ink blue, forest, slate rose, copper,
// charcoal, sea glass, Cherokee red) so a row of placeholders isn't one charcoal wall.
const NIGHT: Palette[] = [
  { bg: '#0E1A1E', bg2: '#183A43', a: '#4DA6B5', b: '#E3B270', c: '#95AFB7', ink: '#F5F1EA' },
  { bg: '#1A0F10', bg2: '#3D1C1D', a: '#DB8675', b: '#E6E1D7', c: '#B16456', ink: '#F5F1EA' },
  { bg: '#1A150D', bg2: '#423219', a: '#E3B270', b: '#B16456', c: '#F5F1EA', ink: '#F5F1EA' },
  { bg: '#12150E', bg2: '#2D3622', a: '#B5B87F', b: '#E3B270', c: '#95AFB7', ink: '#F5F1EA' },
  { bg: '#17111C', bg2: '#33243D', a: '#B4A3C8', b: '#E3B270', c: '#DB8675', ink: '#F5F1EA' },
  { bg: '#0D1220', bg2: '#1D2B4A', a: '#7FA3D1', b: '#E6E1D7', c: '#E3B270', ink: '#F5F1EA' },
  { bg: '#0C1612', bg2: '#1A352D', a: '#6FB59A', b: '#E6E1D7', c: '#DB8675', ink: '#F5F1EA' },
  { bg: '#15161C', bg2: '#302C36', a: '#DB8675', b: '#95AFB7', c: '#E3B270', ink: '#F5F1EA' },
  { bg: '#1B110B', bg2: '#44281A', a: '#E08A4F', b: '#4DA6B5', c: '#F5F1EA', ink: '#F5F1EA' },
  { bg: '#0E0F14', bg2: '#272833', a: '#E3B270', b: '#4DA6B5', c: '#B16456', ink: '#F5F1EA' },
  { bg: '#0F1817', bg2: '#21443E', a: '#9CCFC4', b: '#DB8675', c: '#F5F1EA', ink: '#F5F1EA' },
  { bg: '#1A0D0B', bg2: '#401C15', a: '#D0603F', b: '#E3B270', c: '#E6E1D7', ink: '#F5F1EA' },
];
// Day: paper / sand grounds with saturated mid-dark accents (≥ 3:1 against the ground, so the shapes read)
const DAY: Palette[] = [
  { bg: '#F3ECE1', bg2: '#E3D3BC', a: '#B4553F', b: '#2E7F8C', c: '#7D7B4C', ink: '#2A2B30', light: true },
  { bg: '#F4EFE6', bg2: '#D3E2DE', a: '#1F7F8E', b: '#C08032', c: '#94493E', ink: '#2A2B30', light: true },
  { bg: '#EEF0E6', bg2: '#D4DCC2', a: '#5E6A3F', b: '#B4553F', c: '#2E5E7F', ink: '#2A2B30', light: true },
  { bg: '#EDF1F4', bg2: '#CFDBE6', a: '#2F5F8F', b: '#C08032', c: '#B4553F', ink: '#2A2B30', light: true },
  { bg: '#F6ECE8', bg2: '#EACDC3', a: '#A4473B', b: '#3F6E6A', c: '#C08032', ink: '#2A2B30', light: true },
  { bg: '#F6EEDB', bg2: '#EAD6A6', a: '#94651F', b: '#2F5F8F', c: '#94493E', ink: '#2A2B30', light: true },
  { bg: '#EFEDEA', bg2: '#D8D3CB', a: '#3A3B41', b: '#B4553F', c: '#2E7F8C', ink: '#2A2B30', light: true },
  { bg: '#F0EDF4', bg2: '#D9D1E5', a: '#5E4E7F', b: '#C08032', c: '#2E7F8C', ink: '#2A2B30', light: true },
  { bg: '#ECF3EF', bg2: '#CDE3D6', a: '#2F7A5E', b: '#B4553F', c: '#C08032', ink: '#2A2B30', light: true },
  { bg: '#F5E9E2', bg2: '#E6CBBC', a: '#B23A26', b: '#2A2B30', c: '#C08032', ink: '#2A2B30', light: true },
];
export const PALETTES = { night: NIGHT, day: DAY };
export const FAMILIES = ['prairie', 'artglass', 'coonley', 'treeoflife', 'usonian', 'hollyhock', 'textile', 'spiral', 'terraces', 'hills'] as const;

let theme: ArtTheme = 'night';
/** The theme placeholder art is drawn for (set by the app before it renders, see app/context.tsx). */
export function setArtTheme(t: ArtTheme): void {
  theme = t;
}

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // final avalanche: similar seeds ("m-a1", "m-a2") must not land on neighbouring palettes / families
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

function rng(seed: string): () => number {
  let x = hash(seed) || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 100000) / 100000;
  };
}

export function paletteFor(seed: string, t: ArtTheme = theme): Palette {
  const list = PALETTES[t];
  return list[hash(seed + ':pal') % list.length];
}
export const familyFor = (seed: string): number => hash(seed + ':style') % FAMILIES.length;
/** One of four title treatments for placeholder posters (cards.tsx sets the class) */
export const typeStyleFor = (seed: string): number => hash(seed + ':type') % 4;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrapTitle(label: string, maxChars: number): string[] {
  const words = label.toUpperCase().split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}


const cache = new Map<string, string>();

export function svgFor(ref: Extract<ImageRef, { kind: 'proc' }>, t: ArtTheme = theme): string {
  const key = `${t}|${ref.variant}|${ref.seed}|${ref.label}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = rng(ref.seed + ':' + ref.variant);
  const p = paletteFor(ref.seed, t);
  const style = familyFor(ref.seed);
  const mirror = hash(ref.seed + ':mirror') % 2 === 1;
  let W = 400;
  let H = 600;
  if (ref.variant === 'backdrop' || ref.variant === 'still') {
    W = 1600;
    H = 900;
  }
  if (ref.variant === 'person') {
    W = 400;
    H = 400;
  }
  if (ref.variant === 'logo') {
    W = 300;
    H = 300;
  }
  // Apple-style placeholder: a quiet gradient in the title's own hue and, where it helps, the title in the system font.
  // (Round 19: the Wright-era motifs, came grids and rules are gone; real TMDB art replaces this whenever it loads.)
  const hue = hash(ref.seed + ':hue') % 360;
  const top = p.light ? `hsl(${hue} 18% 86%)` : `hsl(${hue} 22% 26%)`;
  const bot = p.light ? `hsl(${(hue + 30) % 360} 16% 76%)` : `hsl(${(hue + 30) % 360} 24% 10%)`;
  const ink = p.light ? '#1c1c1e' : '#f2f2f7';
  const font = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', Inter, 'Segoe UI', sans-serif";
  const defs = `<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bot}"/></linearGradient></defs>`;
  let body = `<rect width="${W}" height="${H}" fill="url(#g)"/>`;
  void r;
  void style;
  void mirror;
  if (ref.variant === 'person') {
    const initial = (ref.label.trim()[0] || '?').toUpperCase();
    body += `<text x="200" y="240" font-family="${font}" font-weight="500" font-size="160" text-anchor="middle" fill="${ink}" fill-opacity="0.8">${esc(initial)}</text>`;
  } else if (ref.variant === 'logo') {
    body = `<text x="150" y="165" font-family="${font}" font-size="34" font-weight="500" text-anchor="middle" fill="${ink}">${esc(ref.label.slice(0, 14))}</text>`;
  } else if (ref.variant === 'poster') {
    // 'cover' is the same gradient with no text: a card prints its title once, in its caption (cards.tsx), never again on the art
    const lines = wrapTitle(ref.label, 13);
    const fs = lines.some((l) => l.length > 10) ? 38 : 46;
    const y0 = H / 2 - ((lines.length - 1) * (fs + 8)) / 2;
    lines.forEach((l, i) => {
      body += `<text x="${W / 2}" y="${y0 + i * (fs + 8)}" font-family="${font}" font-weight="500" font-size="${fs}" text-anchor="middle" fill="${ink}" fill-opacity="0.92">${esc(l)}</text>`;
    });
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">${defs}${body}</svg>`;
  const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  cache.set(key, uri);
  return uri;
}

export function imageUrl(ref: ImageRef | undefined): string | undefined {
  if (!ref) return undefined;
  return ref.kind === 'url' ? ref.url : svgFor(ref);
}

/** e2e / art-fit sweep only (`?artTest=1` on the mock build): poster / backdrop / still art comes from the image proxy as `art:<variant>:<seed>`, which the sweep answers with synthetic tall / wide / square / tiny pictures */
const ART_TEST = typeof location !== 'undefined' && /[?&]artTest=1\b/.test(location.search);
export function proc(seed: string, label: string, variant: Extract<ImageRef, { kind: 'proc' }>['variant']): ImageRef {
  if (ART_TEST && (variant === 'poster' || variant === 'backdrop' || variant === 'still')) return { kind: 'url', url: `/api/img?src=${encodeURIComponent(`art:${variant}:${seed}`)}&sig=x` };
  return { kind: 'proc', seed, label, variant };
}
