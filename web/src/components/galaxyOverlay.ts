// Puts your Map (your titles and the picks) into the galaxy: every node moves to its title's place among all ~128k titles,
// takes its taste region's colour, and the rest of the galaxy becomes the dim backdrop around it. Pure (tests/unit/galaxy-overlay.test.ts).
import type { Galaxy } from '../../../shared/galaxy/types';
import { galaxyKey } from '../../../shared/galaxy/types';
import type { TasteMapData, TitleSummary } from '../../../shared/types';

export interface Backdrop {
  /** galaxy index of each backdrop dot */
  idx: Int32Array;
  /** x, y, z per dot, in the map's unit space (your titles span about -1..1) */
  pos: Float32Array;
  /** r, g, b per dot, 0..1 */
  rgb: Float32Array;
  /** relative size per dot (better known = larger), 0.5..1.7 */
  size: Float32Array;
  /** hue bucket per dot (0..11), for drawing many dots in a few fills; dots are ordered by bucket */
  bucket: Uint8Array;
  /** where each bucket starts in the dot order (13 entries) */
  bucketStart: Int32Array;
  regions: { name: string; x: number; y: number; z: number; r: number; color: string; size: number }[];
}

export interface Placed {
  data: TasteMapData;
  /** each node's galaxy index (-1 = not in the galaxy) */
  gi: number[];
  /** each node's colour (its taste region's) */
  colors: string[];
  bg: Backdrop;
  /** galaxy → map space */
  toMap: (gx: number, gy: number, gz: number) => [number, number, number];
}

export const keyOfTitle = (t: Pick<TitleSummary, 'kind' | 'tmdbId'>): number | undefined => (t.tmdbId ? galaxyKey(t.kind === 'show' ? 'tv' : 'movie', t.tmdbId) : undefined);

export function hueColor(h: number, s = 0.78, l = 0.62): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}
export const hex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

/**
 * `maxDots`: how many of the other titles to draw around yours (a TV draws the nearest few thousand; desktop all of them).
 */
export function placeInGalaxy(data: TasteMapData, g: Galaxy, maxDots: number): Placed {
  const n = g.keys.length;
  const index = new Map<number, number>();
  g.keys.forEach((k, i) => index.set(k, i));
  const gi = data.nodes.map((nd) => {
    const k = keyOfTitle(nd.title);
    return k === undefined ? -1 : (index.get(k) ?? -1);
  });
  const P = g.pos;
  // the middle of your titles, and a scale that makes them span about the unit sphere (as the server's own layout did)
  const found = gi.filter((i) => i >= 0);
  let cx = 0, cy = 0, cz = 0;
  for (const i of found) (cx += P[3 * i]!), (cy += P[3 * i + 1]!), (cz += P[3 * i + 2]!);
  if (found.length) (cx /= found.length), (cy /= found.length), (cz /= found.length);
  const d = found.map((i) => Math.hypot(P[3 * i]! - cx, P[3 * i + 1]! - cy, P[3 * i + 2]! - cz)).sort((a, b) => a - b);
  const spread = Math.max(60, d[Math.floor(d.length * 0.9)] ?? 0);
  const s = 1 / spread;
  const toMap = (x: number, y: number, z: number): [number, number, number] => [(x - cx) * s, (y - cy) * s, (z - cz) * s];

  const pos: [number, number, number][] = data.nodes.map((nd, k) => (gi[k]! >= 0 ? toMap(P[3 * gi[k]!]!, P[3 * gi[k]! + 1]!, P[3 * gi[k]! + 2]!) : nd.pos));
  // a title the galaxy doesn't hold (too few votes, a home video): beside the titles it is linked to
  data.nodes.forEach((_nd, k) => {
    if (gi[k]! >= 0) return;
    const nb = data.edges.filter((e) => e.a === k || e.b === k).map((e) => (e.a === k ? e.b : e.a)).filter((j) => gi[j]! >= 0);
    if (!nb.length) {
      pos[k] = [pos[k]![0] * 0.6, pos[k]![1] * 0.6, pos[k]![2] * 0.6];
      return;
    }
    const m = [0, 0, 0];
    for (const j of nb) for (let a = 0; a < 3; a++) m[a] += pos[j]![a]! / nb.length;
    const off = 0.06 + 0.02 * (k % 3);
    pos[k] = [m[0]! + off, m[1]! - off, m[2]! + off * 0.5];
  });
  declutter(pos, 0.2);
  const hueOfIndex = (i: number) => (g.hue[i]! / 255) * 360;
  const colors = data.nodes.map((_nd, k) => {
    if (gi[k]! >= 0) return hex(hueColor(hueOfIndex(gi[k]!), 0.85, 0.6));
    // not in the galaxy: the colour of the region most of its links sit in
    const nb = data.edges.filter((e) => e.a === k || e.b === k).map((e) => (e.a === k ? e.b : e.a)).find((j) => gi[j]! >= 0);
    return nb !== undefined ? hex(hueColor(hueOfIndex(gi[nb]!), 0.85, 0.6)) : '#7aa7ff';
  });

  // the backdrop: everything else, or the nearest `maxDots` to your titles
  const mine = new Set(found);
  let idx: number[];
  if (maxDots >= n) idx = [...Array(n).keys()].filter((i) => !mine.has(i));
  else {
    const dist = new Float32Array(n);
    for (let i = 0; i < n; i++) dist[i] = mine.has(i) ? Infinity : (P[3 * i]! - cx) ** 2 + (P[3 * i + 1]! - cy) ** 2 + (P[3 * i + 2]! - cz) ** 2;
    const order = Int32Array.from({ length: n }, (_, i) => i).sort((a, b) => dist[a]! - dist[b]!);
    idx = Array.from(order.subarray(0, Math.min(maxDots, n - mine.size)));
  }
  // ordered by hue bucket, so a 2D canvas draws each colour as one run
  const bucketOf = (i: number) => Math.floor((g.hue[i]! / 256) * 12);
  idx.sort((a, b) => bucketOf(a) - bucketOf(b) || a - b);
  const m = idx.length;
  const bg: Backdrop = { idx: Int32Array.from(idx), pos: new Float32Array(3 * m), rgb: new Float32Array(3 * m), size: new Float32Array(m), bucket: new Uint8Array(m), bucketStart: new Int32Array(13), regions: [] };
  const lut = Array.from({ length: 256 }, (_, h) => hueColor((h / 255) * 360, 0.7, 0.62));
  idx.forEach((i, k) => {
    const p = toMap(P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!);
    bg.pos.set(p, 3 * k);
    bg.rgb.set(lut[g.hue[i]!]!, 3 * k);
    bg.size[k] = 0.5 + (g.fame[i]! / 255) * 1.2;
    bg.bucket[k] = bucketOf(i);
  });
  for (let b = 0, k = 0; b <= 12; b++) {
    while (k < m && bg.bucket[k]! < b) k++;
    bg.bucketStart[b] = k;
  }
  bg.regions = g.regions.map((r) => {
    const [x, y, z] = toMap(r.x, r.y, r.z);
    return { name: r.name, x, y, z, r: Math.sqrt(r.size) * 2.2 * s, color: hex(hueColor(r.hue, 0.8, 0.5)), size: r.size };
  });
  return { data: { ...data, nodes: data.nodes.map((nd, k) => ({ ...nd, pos: pos[k]! })) }, gi, colors, bg, toMap };
}

/**
 * Linked titles sit close in the galaxy, so your bubbles can land on top of each other: nudge them apart until no two are
 * nearer than `min` (map units), moving each as little as possible. Deterministic.
 */
export function declutter(pos: [number, number, number][], min: number, rounds = 40): void {
  for (let r = 0; r < rounds; r++) {
    let moved = false;
    for (let a = 0; a < pos.length; a++)
      for (let b = a + 1; b < pos.length; b++) {
        const p = pos[a]!, q = pos[b]!;
        let dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
        let d = Math.hypot(dx, dy, dz);
        if (d >= min) continue;
        if (d < 1e-6) {
          // the same spot: split along a fixed direction per pair
          const ang = ((a * 7 + b * 13) % 360) * (Math.PI / 180);
          (dx = Math.cos(ang)), (dy = 0.3), (dz = Math.sin(ang)), (d = Math.hypot(dx, dy, dz));
        }
        const push = (min - Math.min(d, min)) / 2 / d;
        p[0] -= dx * push;
        p[1] -= dy * push;
        p[2] -= dz * push;
        q[0] += dx * push;
        q[1] += dy * push;
        q[2] += dz * push;
        moved = true;
      }
    if (!moved) break;
  }
}
