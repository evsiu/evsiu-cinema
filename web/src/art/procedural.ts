// Procedural placeholder art in a Wright-inspired geometric language:
// art-glass came lines, Coonley rings, Prairie horizon bands. Deterministic per seed; palettes from Taliesin tokens.
// Used only by MockSource (LiveSource shows real Jellyfin / TMDB images).
import type { ImageRef } from '../../../shared/types';

type Palette = { bg: string; bg2: string; a: string; b: string; c: string; ink: string };

// Night bases (charcoal with a blue-violet cast, never brown) + Taliesin chromatics.
const PALETTES: Palette[] = [
  { bg: '#0E0F14', bg2: '#1B1C23', a: '#4DA6B5', b: '#E3B270', c: '#95AFB7', ink: '#F5F1EA' },
  { bg: '#13141A', bg2: '#24252D', a: '#B16456', b: '#9DA073', c: '#E6E1D7', ink: '#F5F1EA' },
  { bg: '#101218', bg2: '#1E2A33', a: '#95AFB7', b: '#B16456', c: '#4DA6B5', ink: '#F5F1EA' },
  { bg: '#121319', bg2: '#2A2B33', a: '#E3B270', b: '#4DA6B5', c: '#B16456', ink: '#F5F1EA' },
  { bg: '#0F1116', bg2: '#1C2620', a: '#9DA073', b: '#E3B270', c: '#95AFB7', ink: '#F5F1EA' },
  { bg: '#14141B', bg2: '#2B2230', a: '#B16456', b: '#95AFB7', c: '#E3B270', ink: '#F5F1EA' },
  { bg: '#0E1014', bg2: '#1A2530', a: '#4DA6B5', b: '#E6E1D7', c: '#9DA073', ink: '#F5F1EA' },
  { bg: '#EFE9E0', bg2: '#E5DED4', a: '#94493E', b: '#168DA2', c: '#76846B', ink: '#2A2B30' },
];

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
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

export function paletteFor(seed: string): Palette {
  const h = hash(seed + ':pal');
  // night palettes only: the day palette (index 7) is kept for day-theme work
  return PALETTES[h % 7];
}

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

/** Motif layers drawn in a W×H box. */
function motif(r: () => number, p: Palette, W: number, H: number, style: number): string {
  const parts: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number, col: string, w = 1, op = 0.5) =>
    parts.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="${w}" stroke-opacity="${op}"/>`);
  const rect = (x: number, y: number, w: number, h: number, col: string, op = 1) =>
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${col}" fill-opacity="${op}"/>`);
  const ring = (cx: number, cy: number, rr: number, col: string, w: number, op = 1) =>
    parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rr.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-opacity="${op}"/>`);
  const disc = (cx: number, cy: number, rr: number, col: string, op = 1) =>
    parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rr.toFixed(1)}" fill="${col}" fill-opacity="${op}"/>`);

  if (style === 0) {
    // Prairie horizon: low bands + a ringed sun
    const horizon = H * (0.55 + r() * 0.15);
    const sx = W * (0.25 + r() * 0.5);
    const sr = Math.min(W, H) * (0.12 + r() * 0.08);
    disc(sx, horizon - sr * 0.4, sr, p.b, 0.85);
    for (let i = 1; i <= 3; i++) ring(sx, horizon - sr * 0.4, sr + i * sr * 0.32, p.b, 1, 0.35 - i * 0.08);
    rect(0, horizon, W, H - horizon, p.bg, 1);
    let y = horizon;
    for (let i = 0; i < 6; i++) {
      const h = 2 + r() * (H * 0.035);
      rect(r() * W * 0.2, y, W * (0.6 + r() * 0.4), h, i % 2 ? p.a : p.c, 0.35 + r() * 0.4);
      y += h + 4 + r() * H * 0.03;
    }
    line(0, horizon, W, horizon, p.ink, 1, 0.5);
  } else if (style === 1) {
    // Art-glass window: came grid, symmetric, a few coloured panes
    const cols = 6 + Math.floor(r() * 4);
    const cw = W / cols;
    const rows = Math.round(H / cw);
    const ch = H / rows;
    const filled = new Set<string>();
    for (let i = 0; i < Math.round(cols * rows * 0.06); i++) {
      const c = Math.floor(r() * Math.ceil(cols / 2));
      const rr = Math.floor(r() * rows);
      filled.add(`${c},${rr}`);
    }
    for (const k of filled) {
      const [c, rr] = k.split(',').map(Number);
      const col = [p.a, p.b, p.c][(c + rr) % 3];
      rect(c * cw + 3, rr * ch + 3, cw - 6, ch - 6, col, 0.75);
      rect((cols - 1 - c) * cw + 3, rr * ch + 3, cw - 6, ch - 6, col, 0.75);
    }
    for (let c = 1; c < cols; c++) line(c * cw, 0, c * cw, H, p.ink, 1, 0.16);
    for (let rr = 1; rr < rows; rr++) line(0, rr * ch, W, rr * ch, p.ink, 1, 0.16);
    // the strong vertical spine
    line(W / 2, 0, W / 2, H, p.ink, 2, 0.4);
    for (let i = 0; i < 4; i++) rect(W / 2 - 4, H * (0.15 + i * 0.2), 8, 8, p.b, 0.95);
  } else if (style === 2) {
    // Coonley rings: overlapping concentric circles (kindersymphony clerestory)
    const n = 3 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) {
      const cx = W * (0.15 + r() * 0.7);
      const cy = H * (0.15 + r() * 0.55);
      const rr = Math.min(W, H) * (0.12 + r() * 0.22);
      const col = [p.a, p.b, p.c][i % 3];
      disc(cx, cy, rr * 0.45, col, 0.85);
      ring(cx, cy, rr * 0.7, col, 6, 0.65);
      ring(cx, cy, rr, col, 1, 0.45);
    }
    const y = H * (0.7 + r() * 0.08);
    line(0, y, W, y, p.ink, 1, 0.45);
    rect(W * 0.08, y + 6, W * 0.32, 3, p.a, 0.8);
  } else {
    // Tree-of-life: vertical spine with chevrons and squares
    const cx = W * (0.3 + r() * 0.4);
    line(cx, H * 0.05, cx, H * 0.95, p.ink, 1.5, 0.45);
    for (let i = 0; i < 7; i++) {
      const y = H * (0.12 + i * 0.11);
      const s = W * (0.08 + r() * 0.12);
      parts.push(`<polyline points="${(cx - s).toFixed(1)},${(y + s * 0.6).toFixed(1)} ${cx.toFixed(1)},${y.toFixed(1)} ${(cx + s).toFixed(1)},${(y + s * 0.6).toFixed(1)}" fill="none" stroke="${i % 2 ? p.a : p.b}" stroke-width="2" stroke-opacity="0.75"/>`);
      if (r() > 0.5) rect(cx - s - 6, y + s * 0.6 - 3, 6, 6, p.c, 0.9);
      if (r() > 0.5) rect(cx + s, y + s * 0.6 - 3, 6, 6, p.c, 0.9);
    }
    rect(0, H * 0.82, W, H * 0.006, p.a, 0.6);
  }
  return parts.join('');
}

const cache = new Map<string, string>();

export function svgFor(ref: Extract<ImageRef, { kind: 'proc' }>): string {
  const key = `${ref.variant}|${ref.seed}|${ref.label}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = rng(ref.seed + ':' + ref.variant);
  const p = paletteFor(ref.seed);
  const style = hash(ref.seed + ':style') % 4;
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
  const defs = `<defs><linearGradient id="g" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="${p.bg2}"/><stop offset="1" stop-color="${p.bg}"/></linearGradient></defs>`;
  let body = `<rect width="${W}" height="${H}" fill="url(#g)"/>`;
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
    // the left third sits under the text scrim, so the motif lives centre-right
    body += `<g transform="translate(${W * 0.32} ${H * 0.04}) scale(0.68)">${motif(r, p, W, H, style)}</g>`;
    body += `<rect x="0" y="${H * 0.86}" width="${W}" height="2" fill="${p.a}" fill-opacity="0.25"/>`;
  } else {
    body += motif(r, p, W, H, style);
  }
  if (ref.variant === 'cover') {
    // the poster field without the title: the card sets the title in Jost as its own (parallax) layer
    body += `<rect x="0" y="${H * 0.7}" width="${W}" height="${H * 0.3}" fill="${p.bg}" fill-opacity="0.55"/>`;
  }
  if (ref.variant === 'poster') {
    const lines = wrapTitle(ref.label, 13);
    const fs = lines.some((l) => l.length > 10) ? 34 : 40;
    const y0 = H - 46 - (lines.length - 1) * (fs + 6);
    body += `<rect x="0" y="${y0 - fs - 26}" width="${W}" height="${H - y0 + fs + 26}" fill="${p.bg}" fill-opacity="0.72"/>`;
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
