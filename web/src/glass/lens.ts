// Liquid Glass lens maths, ported from the evsiu dashboard (src/ui/glass/lens.ts, branch v12-redesign-wip, "Clear" pass) and made pure:
// the pixel functions return typed arrays (unit-testable in node), the canvas / data-URL wrappers are the only DOM part.
// Maps are built once per size (cached by the manager), never per frame.
//   surface  h(t) = (1 - (1-t)^4)^(1/4), t = depth / bezel   (convex squircle: steep at the rim, flat inside)
//   refract  Snell (n 1.5) at the local slope, lateral shift = (base + thickness * h) * tan(deflection), exponent G shapes the falloff
//   specular lit from the top left, a faint counter-light bottom right, alpha only (never refracted)

type V3 = [number, number, number];

/** Signed distance to a rounded rectangle (negative inside) and the outward unit normal. */
export function sdfRR(px: number, py: number, hw: number, hh: number, r: number): V3 {
  const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  const d = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
  let nx: number, ny: number;
  if (ox > 0 || oy > 0) {
    const l = Math.hypot(ox, oy) || 1;
    nx = (px < 0 ? -1 : 1) * ox / l;
    ny = (py < 0 ? -1 : 1) * oy / l;
  } else if (qx > qy) { nx = px < 0 ? -1 : 1; ny = 0; } else { nx = 0; ny = py < 0 ? -1 : 1; }
  return [d, nx, ny];
}

/** Refraction profile across the bezel, normalised to 0..1 (index 0 = at the rim, 256 = where the bezel ends). */
function bezelLut(B: number, Hs: number, H0: number): Float32Array {
  const N = 256, a = new Float32Array(N + 1), n = 1.5;
  let mx = 0;
  for (let k = 0; k <= N; k++) {
    const t = Math.max(k / N, 0.0008), u = 1 - t;
    const hh = Math.pow(1 - Math.pow(u, 4), 0.25);
    const dh = Math.pow(u, 3) * Math.pow(Math.max(1 - Math.pow(u, 4), 1e-6), -0.75);
    const slope = (Hs / B) * dh, th = Math.atan(slope), tr = Math.asin(Math.sin(th) / n);
    let sh = (H0 + Hs * hh) * Math.tan(th - tr);
    if (k === N) sh = 0;
    a[k] = sh;
    if (sh > mx) mx = sh;
  }
  for (let k = 0; k <= N; k++) a[k] /= mx || 1;
  return a;
}

/** Displacement map pixels (RGBA, W x H, 1 px per css px). R and G carry the inward vector (128 = none); the flat middle is exactly neutral. */
export function dispPixels(W: number, H: number, R: number, B: number, G: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4), L = bezelLut(B, B * 0.85, B * 0.3);
  const hw = W / 2, hh = H / 2;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4;
      d[k] = 128; d[k + 1] = 128; d[k + 2] = 128; d[k + 3] = 255;
      // the interior (further than a bezel from every edge) stays neutral: skip the maths
      if (i + 0.5 > B + R && i + 0.5 < W - B - R && j + 0.5 > B && j + 0.5 < H - B) continue;
      if (i + 0.5 > B && i + 0.5 < W - B && j + 0.5 > B + R && j + 0.5 < H - B - R) continue;
      const q = sdfRR(i + 0.5 - hw, j + 0.5 - hh, hw, hh, R), depth = -q[0];
      if (depth < 0) continue;
      const t = Math.min(depth / B, 1), m = Math.pow(L[Math.round(t * 256)], G);
      d[k] = Math.round(127.5 - 127.5 * q[1] * m);
      d[k + 1] = Math.round(127.5 - 127.5 * q[2] * m);
    }
  }
  return d;
}

/** Specular rim pixels (white, alpha only; W*s x H*s). A hairline (about 1 css px, no halo, no bevel), strongest where the edge faces the light (top left), fading along the edge
 *  with the distance from that corner, a fainter counter-light on the opposite corner, a trace all round, and a 3 px inner shoulder on the lit side. `gain` scales it all. */
export function specPixels(W: number, H: number, s: number, R: number, gain: number): { data: Uint8ClampedArray; w: number; h: number } {
  const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s)), d = new Uint8ClampedArray(w * h * 4);
  const lx = -0.62, ly = -0.78;
  const reach = 0.9 * Math.min(W, H) + 80; // how far along the edge the lit rim holds before it fades
  const PEAK = 0.34, OPP = 0.2, BASE = 0.04, SHOULDER = 0.1; // a faint cool edge, never a white stroke
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const px = (i + 0.5) / s, py = (j + 0.5) / s;
      // only a thin band along the edge carries any alpha: skip the interior cheaply
      // (the depth of a rounded rectangle is never less than the distance to the nearest side)
      if (Math.min(px, py, W - px, H - py) > 9) continue;
      const q = sdfRR(px - W / 2, py - H / 2, W / 2, H / 2, R), depth = -q[0];
      if (depth < -0.5 || depth > 9) continue;
      const k = (j * w + i) * 4;
      const cov = Math.min(1, Math.max(0, depth * s + 0.5)), f = q[1] * lx + q[2] * ly;
      const line = Math.exp(-Math.pow(depth / 0.8, 2));
      const lit = Math.pow(Math.max(f, 0), 2.4), opp = Math.pow(Math.max(-f, 0), 2.4);
      const posL = 0.5 + 0.5 * Math.exp(-Math.hypot(px, py) / reach), posO = 0.5 + 0.5 * Math.exp(-Math.hypot(W - px, H - py) / reach);
      const shoulder = Math.exp(-Math.max(depth, 0) / 2.6) * (depth > 0.6 ? 1 : 0);
      const a = Math.min(1, (line * (lit * posL * PEAK + opp * posO * OPP + BASE) + shoulder * lit * posL * SHOULDER) * gain) * cov;
      d[k] = 175; d[k + 1] = 205; d[k + 2] = 255; d[k + 3] = Math.round(a * 255);
    }
  }
  return { data: d, w, h };
}

/** Adaptive dimming (Apple: "if the underlying content is bright, add a dark dimming layer of 35 %"), done per pixel instead of as a flat layer:
 *  out = x - k * x^2 squeezes the highlights (white backdrop -> 1 - k) and leaves the shadows alone (dark art keeps its depth), so white text on clear
 *  glass holds its contrast over a bright sky without the glass going grey over a dark scene. Pure (unit-tested); 9 table steps, linear between. */
export function toneTable(k: number): string {
  const v: string[] = [];
  for (let i = 0; i <= 8; i++) { const x = i / 8; v.push((x - k * x * x).toFixed(4)); }
  return v.join(' ');
}

function toDataUrl(data: Uint8ClampedArray, w: number, h: number): string {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  if (!x) return '';
  const im = x.createImageData(w, h);
  im.data.set(data);
  x.putImageData(im, 0, 0);
  return c.toDataURL('image/png');
}

export const dispUrl = (W: number, H: number, R: number, B: number, G: number): string => toDataUrl(dispPixels(W, H, R, B, G), W, H);
export const specUrl = (W: number, H: number, s: number, R: number, gain: number): string => {
  const p = specPixels(W, H, s, R, gain);
  return toDataUrl(p.data, p.w, p.h);
};

// ---- tier detection. By engine, never by CSS.supports('backdrop-filter','url(#a)'), which lies in browsers that then ignore the reference. ----
//  lens   Chromium (Chrome, Edge, Android Chrome): backdrop-filter: url(#per-element-filter) bends the backdrop at the bezel
//  clear  Safari / iPad / Firefox / iOS Chrome: frost + computed rim, no bend (those engines cannot run url() filters on a backdrop)
//  flat   glass-lite (TV / low end), reduced transparency, forced colours, no backdrop-filter: the CSS flat fill, the manager does nothing
export type GlassTier = 'lens' | 'clear' | 'flat';

export type TierEnv = { lite: boolean; tv: boolean; baked?: boolean; reduced: boolean; forced: boolean; backdrop: boolean; chromium: boolean; urlFilter: boolean; forceClear: boolean };

/** Pure decision (unit-tested). TV layouts never get per-element filters, even with glass forced to full: they get the cheap frost + rim. */
export function tierFor(e: TierEnv): GlassTier {
  // a 4K TV box: the measured rim on every surface, no live filter (the CSS side is styles/glass-baked.css)
  if (e.baked && !e.reduced && !e.forced) return 'clear';
  if (e.lite || e.reduced || e.forced || !e.backdrop) return 'flat';
  if (e.tv || e.forceClear) return 'clear';
  return e.chromium && e.urlFilter ? 'lens' : 'clear';
}

function isChromium(): boolean {
  const ua = navigator.userAgent;
  if (/CriOS|FxiOS|EdgiOS|Firefox/.test(ua)) return false; // iOS browsers are WebKit; Firefox is Gecko
  const nav = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } };
  const b = nav.userAgentData?.brands;
  if (b && b.length) return b.some((x) => /Chromium/.test(x.brand));
  return /Chrome\//.test(ua) && !/Version\/[\d.]+.*Safari/.test(ua);
}

export function detectTier(): GlassTier {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof matchMedia === 'undefined') return 'flat';
  const html = document.documentElement;
  const cs = typeof CSS !== 'undefined' ? CSS : null;
  return tierFor({
    lite: html.classList.contains('glass-lite'),
    tv: html.classList.contains('layout-tv'),
    baked: html.classList.contains('glass-baked'),
    reduced: matchMedia('(prefers-reduced-transparency: reduce)').matches || matchMedia('(prefers-contrast: more)').matches,
    forced: matchMedia('(forced-colors: active)').matches,
    backdrop: !!cs && (cs.supports('backdrop-filter', 'blur(1px)') || cs.supports('-webkit-backdrop-filter', 'blur(1px)')),
    chromium: isChromium(),
    urlFilter: !!cs && cs.supports('backdrop-filter', 'url(#a)'),
    forceClear: html.dataset.glassForce === 'clear', // test hook: look at the Safari / Firefox tier in Chromium
  });
}
