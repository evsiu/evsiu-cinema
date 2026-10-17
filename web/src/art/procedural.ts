// Procedural placeholder art in a Wright-inspired geometric language. Ten families — Prairie horizon, art-glass
// window, Coonley rings, tree of life, Usonian planes, hollyhock, textile block, Guggenheim spiral, Fallingwater
// terraces, Taliesin West hills — each with seeded composition (mirroring, density, placement), drawn in one of twelve
// night palettes or ten day palettes (round 8: the day theme gets light art, so nothing dark fades into the sand
// background). Deterministic per seed + theme. Used by MockSource and wherever a live title has no artwork.
import type { ImageRef } from '../../../shared/types';

export type Palette = { bg: string; bg2: string; a: string; b: string; c: string; ink: string; light?: boolean };
export type ArtTheme = 'night' | 'day';

// Night: dark grounds with distinct hue casts (teal, oxblood, ochre, olive, plum, ink blue, forest, slate rose, copper,
// charcoal, sea glass, Cherokee red) so a row of placeholders isn't one charcoal wall; Taliesin chromatics on top.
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
export const artTheme = (): ArtTheme => theme;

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

const f1 = (n: number) => n.toFixed(1);

/** Motif layers drawn in a W×H box. */
function motif(r: () => number, p: Palette, W: number, H: number, style: number): string {
  const parts: string[] = [];
  const S = Math.min(W, H);
  // strokes / fills read a little stronger on paper than on charcoal
  const k = p.light ? 1.15 : 1;
  const line = (x1: number, y1: number, x2: number, y2: number, col: string, w = 1, op = 0.5) =>
    parts.push(`<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" stroke="${col}" stroke-width="${w}" stroke-opacity="${Math.min(1, op * k).toFixed(2)}"/>`);
  const rect = (x: number, y: number, w: number, h: number, col: string, op = 1) =>
    parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(Math.max(0, w))}" height="${f1(Math.max(0, h))}" fill="${col}" fill-opacity="${Math.min(1, op).toFixed(2)}"/>`);
  const ring = (cx: number, cy: number, rr: number, col: string, w: number, op = 1) =>
    parts.push(`<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(rr)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-opacity="${Math.min(1, op * k).toFixed(2)}"/>`);
  const disc = (cx: number, cy: number, rr: number, col: string, op = 1) =>
    parts.push(`<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(rr)}" fill="${col}" fill-opacity="${op.toFixed(2)}"/>`);
  const poly = (pts: [number, number][], col: string, op = 1, stroke = false, w = 2) =>
    parts.push(`<polygon points="${pts.map(([x, y]) => `${f1(x)},${f1(y)}`).join(' ')}" ${stroke ? `fill="none" stroke="${col}" stroke-width="${w}" stroke-opacity="${Math.min(1, op * k).toFixed(2)}"` : `fill="${col}" fill-opacity="${op.toFixed(2)}"`}/>`);
  const C = [p.a, p.b, p.c];

  switch (style) {
    case 0: {
      // Prairie horizon: low bands under a ringed sun
      const horizon = H * (0.55 + r() * 0.15);
      const sx = W * (0.25 + r() * 0.5);
      const sr = S * (0.13 + r() * 0.1);
      disc(sx, horizon - sr * 0.4, sr, p.b, 0.9);
      for (let i = 1; i <= 3; i++) ring(sx, horizon - sr * 0.4, sr + i * sr * 0.32, p.b, 1.2, 0.42 - i * 0.09);
      rect(0, horizon, W, H - horizon, p.bg, 1);
      let y = horizon;
      for (let i = 0; i < 6; i++) {
        const h = 2 + r() * (H * 0.035);
        rect(r() * W * 0.2, y, W * (0.6 + r() * 0.4), h, i % 2 ? p.a : p.c, 0.4 + r() * 0.45);
        y += h + 4 + r() * H * 0.03;
      }
      line(0, horizon, W, horizon, p.ink, 1.2, 0.5);
      break;
    }
    case 1: {
      // Art-glass window: came grid, mirrored panes, a strong spine
      const cols = 6 + Math.floor(r() * 4);
      const cw = W / cols;
      const rows = Math.max(2, Math.round(H / cw));
      const ch = H / rows;
      const filled = new Set<string>();
      for (let i = 0; i < Math.round(cols * rows * (0.06 + r() * 0.05)); i++) filled.add(`${Math.floor(r() * Math.ceil(cols / 2))},${Math.floor(r() * rows)}`);
      for (const key of filled) {
        const [c, rr] = key.split(',').map(Number);
        const col = C[(c + rr) % 3];
        rect(c * cw + 3, rr * ch + 3, cw - 6, ch - 6, col, 0.8);
        rect((cols - 1 - c) * cw + 3, rr * ch + 3, cw - 6, ch - 6, col, 0.8);
      }
      for (let c = 1; c < cols; c++) line(c * cw, 0, c * cw, H, p.ink, 1, 0.16);
      for (let rr = 1; rr < rows; rr++) line(0, rr * ch, W, rr * ch, p.ink, 1, 0.16);
      line(W / 2, 0, W / 2, H, p.ink, 2, 0.42);
      for (let i = 0; i < 4; i++) rect(W / 2 - 4, H * (0.15 + i * 0.2), 8, 8, p.b, 0.95);
      break;
    }
    case 2: {
      // Coonley rings: overlapping concentric circles (Coonley Playhouse clerestory)
      const n = 3 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) {
        const cx = W * (0.15 + r() * 0.7);
        const cy = H * (0.15 + r() * 0.55);
        const rr = S * (0.12 + r() * 0.22);
        const col = C[i % 3];
        disc(cx, cy, rr * 0.45, col, 0.88);
        ring(cx, cy, rr * 0.7, col, 6, 0.68);
        ring(cx, cy, rr, col, 1.2, 0.48);
      }
      const y = H * (0.7 + r() * 0.08);
      line(0, y, W, y, p.ink, 1, 0.45);
      rect(W * 0.08, y + 6, W * 0.32, 3, p.a, 0.85);
      break;
    }
    case 3: {
      // Tree of life: a spine with chevrons and squares
      const cx = W * (0.3 + r() * 0.4);
      line(cx, H * 0.05, cx, H * 0.95, p.ink, 1.5, 0.45);
      for (let i = 0; i < 7; i++) {
        const y = H * (0.12 + i * 0.11);
        const s = W * (0.08 + r() * 0.12);
        parts.push(`<polyline points="${f1(cx - s)},${f1(y + s * 0.6)} ${f1(cx)},${f1(y)} ${f1(cx + s)},${f1(y + s * 0.6)}" fill="none" stroke="${i % 2 ? p.a : p.b}" stroke-width="2.4" stroke-opacity="0.8"/>`);
        if (r() > 0.5) rect(cx - s - 6, y + s * 0.6 - 3, 6, 6, p.c, 0.9);
        if (r() > 0.5) rect(cx + s, y + s * 0.6 - 3, 6, 6, p.c, 0.9);
      }
      rect(0, H * 0.82, W, H * 0.006, p.a, 0.6);
      break;
    }
    case 4: {
      // Usonian planes: cantilevered horizontal slabs off a vertical chimney mass
      const chx = W * (0.25 + r() * 0.5);
      const chw = W * (0.07 + r() * 0.05);
      const base = H * (0.62 + r() * 0.12);
      rect(chx, H * (0.18 + r() * 0.12), chw, base - H * 0.18, p.c, 0.85);
      for (let i = 0; i < 4; i++) {
        const y = base - i * H * (0.09 + r() * 0.04);
        const left = chx - W * (0.1 + r() * 0.35);
        const right = chx + chw + W * (0.1 + r() * 0.35);
        rect(left, y, right - left, H * (0.018 + r() * 0.014), i % 2 ? p.a : p.b, 0.92);
        if (r() > 0.4) for (let x = left + 10; x < right - 10; x += 14 + r() * 10) line(x, y + H * 0.03, x, y + H * 0.065, p.ink, 1, 0.2);
      }
      rect(0, base + H * 0.03, W, H * 0.004, p.ink, 0.35);
      break;
    }
    case 5: {
      // Hollyhock: stalks of stacked square blooms (abstracted Hollyhock House frieze)
      const n = 2 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) {
        const x = W * ((i + 0.5) / n) + (r() - 0.5) * W * 0.08;
        const top = H * (0.1 + r() * 0.3);
        line(x, top, x, H * 0.92, p.ink, 1.4, 0.35);
        const s = S * (0.05 + r() * 0.03);
        for (let y = top; y < H * 0.78; y += s * 1.5) {
          const col = C[Math.floor(r() * 3)];
          rect(x - s / 2, y, s, s, col, 0.88);
          if (r() > 0.55) rect(x - s * 1.4, y + s * 0.25, s * 0.5, s * 0.5, col, 0.7);
          if (r() > 0.55) rect(x + s * 0.9, y + s * 0.25, s * 0.5, s * 0.5, col, 0.7);
        }
      }
      rect(0, H * 0.92, W, H * 0.08, p.c, 0.18);
      break;
    }
    case 6: {
      // Textile block: a band of patterned concrete tiles (Ennis / Millard houses)
      const n = 4 + Math.floor(r() * 3);
      const s = W / n;
      const rows = 2 + Math.floor(r() * 3);
      const y0 = H * (0.15 + r() * 0.35);
      const pat = Math.floor(r() * 3);
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < n; i++) {
          const x = i * s;
          const y = y0 + j * s;
          const on = (i + j) % 2 === 0;
          rect(x + 2, y + 2, s - 4, s - 4, on ? p.bg2 : p.bg, 1);
          if (pat === 0) {
            rect(x + s * 0.3, y + s * 0.3, s * 0.4, s * 0.4, on ? p.a : p.b, 0.85);
            line(x + s * 0.5, y + 4, x + s * 0.5, y + s - 4, p.ink, 1, 0.3);
          } else if (pat === 1) {
            ring(x + (on ? 0 : s), y + (on ? 0 : s), s * 0.62, on ? p.a : p.c, 3, 0.8);
            disc(x + s * 0.5, y + s * 0.5, s * 0.08, p.b, 0.95);
          } else {
            poly([[x + s * 0.5, y + s * 0.15], [x + s * 0.85, y + s * 0.5], [x + s * 0.5, y + s * 0.85], [x + s * 0.15, y + s * 0.5]], on ? p.a : p.b, 0.85, !on, 3);
          }
        }
      line(0, y0, W, y0, p.ink, 1, 0.3);
      line(0, y0 + rows * s, W, y0 + rows * s, p.ink, 1, 0.3);
      break;
    }
    case 7: {
      // Guggenheim spiral: widening arcs stepping out from a centre
      const cx = W * (0.35 + r() * 0.3);
      const cy = H * (0.35 + r() * 0.2);
      const n = 5 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) {
        const rr = S * (0.06 + i * 0.055);
        const a0 = r() * Math.PI;
        const a1 = a0 + Math.PI * (1.1 + r() * 0.6);
        const x0 = cx + rr * Math.cos(a0);
        const y0 = cy + rr * Math.sin(a0);
        const x1 = cx + rr * Math.cos(a1);
        const y1 = cy + rr * Math.sin(a1);
        parts.push(`<path d="M${f1(x0)} ${f1(y0)} A${f1(rr)} ${f1(rr)} 0 1 1 ${f1(x1)} ${f1(y1)}" fill="none" stroke="${C[i % 3]}" stroke-width="${(i % 3 === 0 ? 7 : 2.5).toFixed(1)}" stroke-opacity="${(0.85 * k).toFixed(2)}" stroke-linecap="butt"/>`);
      }
      disc(cx, cy, S * 0.035, p.b, 0.95);
      rect(0, H * 0.84, W, H * 0.012, p.a, 0.6);
      break;
    }
    case 8: {
      // Fallingwater terraces: offset slabs over falling verticals
      let y = H * (0.25 + r() * 0.1);
      let x = W * (0.05 + r() * 0.2);
      for (let i = 0; i < 4; i++) {
        const w = W * (0.35 + r() * 0.35);
        const h = H * (0.03 + r() * 0.02);
        rect(x, y, w, h, i % 2 ? p.c : p.b, 0.9);
        rect(x, y + h, w, H * 0.01, p.bg, 0.8);
        x = Math.max(0, Math.min(W - w * 0.6, x + (r() - 0.4) * W * 0.3));
        y += H * (0.1 + r() * 0.05);
      }
      const fx = W * (0.3 + r() * 0.4);
      for (let i = 0; i < 9; i++) line(fx + i * 7, y, fx + i * 7, H, p.a, 1.6, 0.55 - i * 0.04);
      rect(0, H * 0.93, W, H * 0.07, p.a, 0.12);
      break;
    }
    default: {
      // Taliesin West hills: stacked desert triangles against a horizon
      const horizon = H * (0.6 + r() * 0.15);
      for (let i = 0; i < 4; i++) {
        const cx = W * (0.1 + r() * 0.8);
        const hw = W * (0.15 + r() * 0.25);
        const ht = H * (0.15 + r() * 0.25);
        poly([[cx - hw, horizon], [cx, horizon - ht], [cx + hw, horizon]], C[i % 3], i === 0 ? 0.9 : 0.55);
      }
      poly([[W * 0.5, H * 0.12], [W * 0.56, H * 0.24], [W * 0.44, H * 0.24]], p.ink, 0.6, true, 1.5);
      rect(0, horizon, W, H - horizon, p.bg, 1);
      for (let i = 0; i < 3; i++) rect(0, horizon + 8 + i * 14, W * (0.4 + r() * 0.6), 3, C[(i + 1) % 3], 0.6);
      line(0, horizon, W, horizon, p.ink, 1.2, 0.5);
    }
  }
  return parts.join('');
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
  const defs =
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${p.bg2}"/><stop offset="1" stop-color="${p.bg}"/></linearGradient>` +
    `<radialGradient id="glow" cx="0.68" cy="0.42" r="0.6"><stop offset="0" stop-color="${p.a}" stop-opacity="${p.light ? 0.22 : 0.3}"/><stop offset="1" stop-color="${p.a}" stop-opacity="0"/></radialGradient></defs>`;
  let body = `<rect width="${W}" height="${H}" fill="url(#g)"/>`;
  const flip = (inner: string) => (mirror ? `<g transform="translate(${W} 0) scale(-1 1)">${inner}</g>` : inner);
  if (ref.variant === 'person') {
    // abstract portrait: ringed head + shoulder arc, never a likeness
    body += `<circle cx="200" cy="165" r="70" fill="${p.a}" fill-opacity="0.85"/>`;
    body += `<circle cx="200" cy="165" r="96" fill="none" stroke="${p.a}" stroke-opacity="0.4" stroke-width="2"/>`;
    body += `<path d="M70 400 C 80 290, 320 290, 330 400 Z" fill="${p.b}" fill-opacity="0.8"/>`;
    body += `<line x1="0" y1="330" x2="400" y2="330" stroke="${p.ink}" stroke-opacity="0.18"/>`;
  } else if (ref.variant === 'logo') {
    body += `<rect x="40" y="40" width="220" height="220" fill="none" stroke="${p.a}" stroke-width="6"/>`;
    body += `<rect x="110" y="110" width="80" height="80" fill="${p.b}"/>`;
    body += `<text x="150" y="292" font-family="Jost, sans-serif" font-size="30" font-weight="500" text-anchor="middle" fill="${p.ink}">${esc(ref.label.slice(0, 12))}</text>`;
  } else if (ref.variant === 'backdrop') {
    // a full field, not a dark void: soft glow, a faint came grid across the whole frame, the horizon carried to the
    // left edge, and the motif large on the right two thirds (the left third sits under the text scrim)
    body += `<rect width="${W}" height="${H}" fill="url(#glow)"/>`;
    const grid: string[] = [];
    for (let x = 0; x <= W; x += 100) grid.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="${p.ink}" stroke-opacity="${p.light ? 0.07 : 0.05}"/>`);
    for (let y = 0; y <= H; y += 100) grid.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${p.ink}" stroke-opacity="${p.light ? 0.07 : 0.05}"/>`);
    body += grid.join('');
    body += `<g transform="translate(${W * 0.3} ${H * 0.02}) scale(0.72)">${flip(motif(r, p, W, H, style))}</g>`;
    body += `<rect x="0" y="${H * 0.78}" width="${W}" height="3" fill="${p.b}" fill-opacity="0.35"/>`;
    body += `<rect x="0" y="${H * 0.8}" width="${W * 0.55}" height="2" fill="${p.a}" fill-opacity="0.3"/>`;
  } else {
    if (ref.variant === 'still') body += `<rect width="${W}" height="${H}" fill="url(#glow)"/>`;
    body += flip(motif(r, p, W, H, style));
  }
  if (ref.variant === 'cover') {
    // the poster field without the title: the card sets the title in Jost as its own (parallax) layer
    body += `<rect x="0" y="${H * 0.68}" width="${W}" height="${H * 0.32}" fill="${p.bg}" fill-opacity="${p.light ? 0.7 : 0.55}"/>`;
  }
  if (ref.variant === 'poster') {
    const lines = wrapTitle(ref.label, 13);
    const fs = lines.some((l) => l.length > 10) ? 34 : 40;
    const y0 = H - 46 - (lines.length - 1) * (fs + 6);
    body += `<rect x="0" y="${y0 - fs - 26}" width="${W}" height="${H - y0 + fs + 26}" fill="${p.bg}" fill-opacity="0.78"/>`;
    body += `<line x1="28" y1="${y0 - fs - 10}" x2="${W - 28}" y2="${y0 - fs - 10}" stroke="${p.ink}" stroke-opacity="0.35"/>`;
    lines.forEach((l, i) => {
      body += `<text x="28" y="${y0 + i * (fs + 6)}" font-family="Jost, Futura, sans-serif" font-weight="300" font-size="${fs}" letter-spacing="3" fill="${p.ink}">${esc(l)}</text>`;
    });
    body += `<rect x="${W - 40}" y="24" width="12" height="12" fill="${p.ink}" fill-opacity="0.55"/>`;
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

export function proc(seed: string, label: string, variant: Extract<ImageRef, { kind: 'proc' }>['variant']): ImageRef {
  return { kind: 'proc', seed, label, variant };
}
