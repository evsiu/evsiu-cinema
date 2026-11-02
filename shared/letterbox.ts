// Trailers are often letterboxed (2.39:1 inside a 16:9 frame) or pillarboxed. `object-fit: cover` can't remove bars that are
// part of the picture, so the preview samples a frame, finds the black edges and zooms to the picture — a uniform scale
// (never a stretch), centred on the picture, so the preview fills the tile like the banner art does.

export interface Bars {
  /** fractions of the frame (0..0.5) that are black at each edge */
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** an edge row / column counts as a bar while it is dark and flat */
const DARK = 22;
const FLAT = 14;
const MAX_BAR = 0.34;

/** `luma`: w×h grey values 0..255. Returns undefined for a frame that is black or flat throughout (a fade: sample again later). */
export function detectBars(luma: ArrayLike<number>, w: number, h: number): Bars | undefined {
  if (w < 8 || h < 8 || luma.length < w * h) return undefined;
  let sum = 0;
  for (let i = 0; i < w * h; i++) sum += luma[i]!;
  if (sum / (w * h) < 12) return undefined;
  const line = (get: (i: number) => number, n: number) => {
    let s = 0;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < n; i++) {
      const v = get(i);
      s += v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return s / n < DARK && hi - lo < FLAT + DARK;
  };
  const row = (y: number) => line((x) => luma[y * w + x]!, w);
  const col = (x: number) => line((y) => luma[y * w + x]!, h);
  const run = (n: number, isBar: (i: number) => boolean) => {
    let k = 0;
    while (k < n * MAX_BAR && isBar(k)) k++;
    return k / n;
  };
  const b: Bars = {
    top: run(h, (i) => row(i)),
    bottom: run(h, (i) => row(h - 1 - i)),
    left: run(w, (i) => col(i)),
    right: run(w, (i) => col(w - 1 - i)),
  };
  // cinema bars are symmetric: a dark scene that only looks like a bar on one side is not one
  if (Math.abs(b.top - b.bottom) > 0.04) b.top = b.bottom = Math.min(b.top, b.bottom);
  if (Math.abs(b.left - b.right) > 0.04) b.left = b.right = Math.min(b.left, b.right);
  // one sample row of noise is not a bar: under 2 % of the frame is left alone
  for (const k of Object.keys(b) as (keyof Bars)[]) if (b[k] < 0.02) b[k] = 0;
  return b;
}

/** CSS transform (uniform scale + a shift that centres the picture) for the video element, or undefined when there is nothing to remove */
export function fillTransform(b: Bars, tileAspect?: number, videoAspect = 16 / 9): string | undefined {
  const v = 1 - b.top - b.bottom;
  const hh = 1 - b.left - b.right;
  let need = 1 / Math.max(0.5, Math.min(v, hh));
  if (tileAspect && tileAspect > 0) {
    // object-fit: cover already crops the frame to the tile: only zoom as far as the bars still showing inside that window
    const visY = tileAspect >= videoAspect ? videoAspect / tileAspect : 1;
    const visX = tileAspect >= videoAspect ? 1 : tileAspect / videoAspect;
    need = Math.max(visY / Math.max(0.5, v), visX / Math.max(0.5, hh));
  }
  const s = Math.min(1.5, need);
  if (s < 1.03) return undefined;
  // the picture's centre, as a fraction of the frame, moves to the middle (translate happens before the scale, in % of the element)
  const ty = (0.5 - (b.top + v / 2)) * 100;
  const tx = (0.5 - (b.left + hh / 2)) * 100;
  return `scale(${s.toFixed(3)}) translate(${tx.toFixed(2)}%, ${ty.toFixed(2)}%)`;
}
