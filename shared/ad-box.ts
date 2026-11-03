// Where a channel's own ad plays, found from the picture itself. News and sports channels squeeze the ad into a window and keep their
// frame (a border, an L-band, a ticker, a score bug) around it, and some corners carry a logo over everything. Frames sampled while the
// break runs show it: the pixels of the ad MOVE, the frame's graphics do not. So:
//   box  = the bounding region where pixels change from frame to frame, dense inside and sparse around it (the ad window; null = the whole picture),
//   bugs = small regions inside that window that were already static BEFORE the break and stay static through it (a channel logo, a
//          "LIVE" tag): these are drawn back on top of our ad, so the channel's marks stay exactly as on air.
// Pure functions over small grey frames (the player samples 128 x 72); the player supplies the pixels.

export interface Frac { x: number; y: number; w: number; h: number }
export interface Gray { w: number; h: number; px: Uint8ClampedArray }

const MOVE = 16; // grey levels a moving pixel changes by across the sampled frames
const STILL = 5; // a static pixel changes by less than this

/** per-pixel (max - min) over the frames */
function range(frames: readonly Gray[]): Uint8ClampedArray {
  const n = frames[0]!.px.length;
  const lo = new Uint8ClampedArray(n).fill(255);
  const hi = new Uint8ClampedArray(n);
  for (const f of frames) for (let i = 0; i < n; i++) {
    const v = f.px[i]!;
    if (v < lo[i]!) lo[i] = v;
    if (v > hi[i]!) hi[i] = v;
  }
  const r = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) r[i] = hi[i]! - lo[i]!;
  return r;
}

/** the longest run of indices whose value is >= thr, bridging gaps of up to `gap` */
function longestRun(v: readonly number[], thr: number, gap: number): [number, number] | null {
  let best: [number, number] | null = null;
  let start = -1;
  let last = -1;
  for (let i = 0; i <= v.length; i++) {
    const on = i < v.length && v[i]! >= thr;
    if (on) {
      if (start < 0) start = i;
      last = i;
    } else if (start >= 0 && (i >= v.length || i - last > gap)) {
      if (!best || last - start > best[1] - best[0]) best = [start, last];
      start = -1;
    }
  }
  return best;
}

/**
 * The band of rows (or columns) the ad window occupies. A fixed threshold is wrong on real broadcasts: the frame around a squeezed-back ad
 * is ANIMATED chrome (a thumbnail that changes in the side column, a crawling headline, a clock), which has some motion of its own. The band
 * is where the motion is dense relative to the densest part of the picture, so the little chrome motion falls below it.
 */
function band(density: readonly number[]): [number, number] | null {
  const sorted = density.filter((d) => d > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const peak = sorted[Math.floor(sorted.length * 0.9)] ?? sorted[sorted.length - 1]!;
  return longestRun(density, Math.max(0.2, peak * 0.45), 2);
}

/**
 * The ad window among `during` frames (sampled while the break runs). null = it fills the picture (or there is too little motion to say).
 * Frames from before the break are no longer needed (a viewer who tunes in mid-break has none): what proves a framed window is the picture
 * itself. Inside the box the pixels move densely; outside it little moves (the frame is graphics), and the box is a real part of the
 * picture (between 20 % and 90 % of each side / the area). A frame whose chrome is animated is fine (squeeze-backs on news channels are);
 * a picture that moves everywhere has no box. One measurement is a vote only: see `confirmBox`.
 */
export function detectAdBox(during: readonly Gray[], _before: readonly Gray[] = []): Frac | null {
  if (during.length < 4) return null;
  const { w, h } = during[0]!;
  const r = range(during);
  let moving = 0;
  for (let i = 0; i < r.length; i++) if (r[i]! >= MOVE) moving++;
  if (moving / r.length < 0.06) return null; // a still ad: nothing to measure
  const rows = new Array<number>(h).fill(0);
  for (let y = 0; y < h; y++) {
    let c = 0;
    for (let x = 0; x < w; x++) if (r[y * w + x]! >= MOVE) c++;
    rows[y] = c / w;
  }
  const ry = band(rows);
  if (!ry) return null;
  const cols = new Array<number>(w).fill(0);
  for (let x = 0; x < w; x++) {
    let c = 0;
    for (let y = ry[0]; y <= ry[1]; y++) if (r[y * w + x]! >= MOVE) c++;
    cols[x] = c / (ry[1] - ry[0] + 1);
  }
  const rx = band(cols);
  if (!rx) return null;
  // the rows were measured across the whole width: look once more at them across the window's columns only (a ticker under the window
  // that spans the width must not make the window taller)
  const rows2 = new Array<number>(h).fill(0);
  for (let y = 0; y < h; y++) {
    let c = 0;
    for (let x = rx[0]; x <= rx[1]; x++) if (r[y * w + x]! >= MOVE) c++;
    rows2[y] = c / (rx[1] - rx[0] + 1);
  }
  const ry2 = band(rows2) ?? ry;
  const box = { x: rx[0] / w, y: ry2[0] / h, w: (rx[1] - rx[0] + 1) / w, h: (ry2[1] - ry2[0] + 1) / h };
  if (box.w * box.h >= 0.9 || box.w < 0.2 || box.h < 0.2) return null;
  // proof: the window is dense with motion and what is around it is not. If the surroundings move about as much (a dark ad, a scene
  // change, a picture that moves everywhere) this is not a framed window: the ad covers the whole picture, never a wrong part of it
  const bx0 = Math.floor(box.x * w) - 2, bx1 = Math.ceil((box.x + box.w) * w) + 2;
  const by0 = Math.floor(box.y * h) - 2, by1 = Math.ceil((box.y + box.h) * h) + 2;
  let outside = 0, outMoving = 0, inside = 0, inMoving = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const mv = r[y * w + x]! >= MOVE;
    if (x >= bx0 && x < bx1 && y >= by0 && y < by1) { if (x >= bx0 + 2 && x < bx1 - 2 && y >= by0 + 2 && y < by1 - 2) { inside++; if (mv) inMoving++; } continue; }
    outside++;
    if (mv) outMoving++;
  }
  if (outside < w * h * 0.1 || inside === 0) return null;
  const inDen = inMoving / inside;
  const outDen = outMoving / outside;
  if (inDen < 0.3 || outDen > 0.3 || outDen > inDen * 0.4) return null;
  // moving pixels stop a hair inside a dark edge: give back a pixel each side
  const px = 1 / w;
  const py = 1 / h;
  const x0 = Math.max(0, box.x - px);
  const y0 = Math.max(0, box.y - py);
  return { x: x0, y: y0, w: Math.min(1 - x0, box.w + 2 * px), h: Math.min(1 - y0, box.h + 2 * py) };
}

/** overlap of two boxes over their union (1 = the same box) */
export function boxIou(a: Frac, b: Frac): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const i = ix * iy;
  const u = a.w * a.h + b.w * b.h - i;
  return u > 0 ? i / u : 0;
}

/**
 * One measurement can be fooled (an ad that happens to move only in the middle); the channel's window is the same every time, so it is
 * trusted only once two of the last three measurements agree (overlap >= 0.85), and dropped (whole picture) when the last two found none.
 * `history` = the measurements of this break so far, oldest first (null = no window found). Returns the box to use now: a Frac, null for
 * the whole picture, or undefined while there is nothing to decide on yet (keep what is shown).
 */
export function confirmBox(history: readonly (Frac | null)[]): Frac | null | undefined {
  const h = history.slice(-3);
  for (let i = h.length - 1; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) {
      const a = h[i], b = h[j];
      if (a && b && boxIou(a, b) >= 0.85) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, w: (a.w + b.w) / 2, h: (a.h + b.h) / 2 };
    }
  }
  if (h.length >= 2 && h[h.length - 1] === null && h[h.length - 2] === null) return null;
  return undefined;
}

/**
 * Marks that sit on the picture across the break: static in `before` (the programme just ahead of the break) AND in `during`, inside the
 * box (or the whole frame when there is none), as connected blobs no bigger than 8% of the picture. Each is returned as a padded rectangle.
 */
export function findBugs(before: readonly Gray[], during: readonly Gray[], box: Frac | null): Frac[] {
  if (before.length < 3 || during.length < 3) return [];
  const { w, h } = during[0]!;
  const all = [...before, ...during];
  const rg = range(all);
  const b = box ?? { x: 0, y: 0, w: 1, h: 1 };
  const x0 = Math.floor(b.x * w);
  const y0 = Math.floor(b.y * h);
  const x1 = Math.min(w, Math.ceil((b.x + b.w) * w));
  const y1 = Math.min(h, Math.ceil((b.y + b.h) * h));
  // a mark is not a flat patch: it has an edge (neighbouring grey differs), otherwise a black bar of the ad would count
  const last = during[during.length - 1]!.px;
  const cand = new Uint8Array(w * h);
  for (let y = y0 + 1; y < y1 - 1; y++) for (let x = x0 + 1; x < x1 - 1; x++) {
    const i = y * w + x;
    if (rg[i]! >= STILL) continue;
    const e = Math.abs(last[i]! - last[i + 1]!) + Math.abs(last[i]! - last[i + w]!);
    if (e >= 24) cand[i] = 1;
  }
  // only the corners of the window can hold a bug (a quarter of its width and height)
  const cw = Math.max(2, Math.floor((x1 - x0) * 0.28));
  const ch = Math.max(2, Math.floor((y1 - y0) * 0.28));
  const inCorner = (x: number, y: number) => (x < x0 + cw || x >= x1 - cw) && (y < y0 + ch || y >= y1 - ch);
  const seen = new Uint8Array(w * h);
  const out: Frac[] = [];
  const maxArea = w * h * 0.08;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const s = y * w + x;
    if (!cand[s] || seen[s] || !inCorner(x, y)) continue;
    // grow the blob, bridging 2-px gaps (a logo's letters are not touching)
    let minX = x, maxX = x, minY = y, maxY = y, n = 0;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % w;
      const cy = (c - cx) / w;
      n++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < x0 || nx >= x1 || ny < y0 || ny >= y1) continue;
        const ni = ny * w + nx;
        if (cand[ni] && !seen[ni] && inCorner(nx, ny)) { seen[ni] = 1; stack.push(ni); }
      }
    }
    const area = (maxX - minX + 1) * (maxY - minY + 1);
    if (n < 6 || area > maxArea) continue;
    const pad = 1;
    out.push({ x: Math.max(0, minX - pad) / w, y: Math.max(0, minY - pad) / h, w: Math.min(w, maxX - minX + 1 + 2 * pad) / w, h: Math.min(h, maxY - minY + 1 + 2 * pad) / h });
  }
  return out.slice(0, 6);
}
