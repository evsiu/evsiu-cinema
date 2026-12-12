// Where each title sits in the galaxy: a 3D force layout of the link graph (d3-force-3d, the engine 3d-force-graph uses).
// Linked titles pull together, everything pushes apart (Barnes-Hut), and each title is also drawn gently towards its region's
// centre so regions read as clouds. Regions are placed first (a small layout of the region graph), and every title starts at
// its region's spot, or where it was last week (warm start: the galaxy keeps its shape from week to week).
// Deterministic for the same input (seeded random). Runs on the server in a worker thread (about 2 s a tick for 128k titles).
import { forceLink, forceManyBody, forceSimulation } from 'd3-force-3d';
import { GALAXY_RADIUS } from './types';

export interface LayoutInput {
  n: number;
  /** undirected links (i < j), with weight 0..~2 */
  links: { s: number; t: number; w: number }[];
  region: Int32Array;
  /** last week's position per title, if it was in the galaxy */
  prev?: (i: number) => [number, number, number] | undefined;
  ticks?: number;
  seed?: number;
  onTick?: (done: number, total: number) => void;
}

interface SimNode {
  index?: number;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** region centres: the region graph laid out on its own (few hundred nodes, fast) */
export function layoutRegions(nReg: number, sizes: readonly number[], links: { a: number; b: number; w: number }[], seed = 7): [number, number, number][] {
  const rnd = mulberry32(seed);
  const nodes: SimNode[] = Array.from({ length: nReg }, (_, i) => {
    // a Fibonacci sphere start: well spread and deterministic
    const k = (i + 0.5) / Math.max(1, nReg);
    const phi = Math.acos(1 - 2 * k), th = Math.PI * (1 + Math.sqrt(5)) * i;
    return { x: 400 * Math.sin(phi) * Math.cos(th), y: 400 * Math.cos(phi) * 0.6, z: 400 * Math.sin(phi) * Math.sin(th) };
  });
  const maxW = Math.max(1e-9, ...links.map((l) => l.w));
  const sim = forceSimulation(nodes, 3)
    .randomSource(rnd)
    .force('link', forceLink(links.map((l) => ({ source: l.a, target: l.b, w: l.w }))).strength((l: { w: number }) => 0.05 + 0.6 * (l.w / maxW)).distance(120))
    .force('charge', forceManyBody().strength((_: SimNode, i: number) => -60 - 4 * Math.sqrt(sizes[i] ?? 1)))
    .stop();
  for (let i = 0; i < 300; i++) sim.tick();
  return fit(nodes.map((p) => [p.x ?? 0, (p.y ?? 0) * 0.7, p.z ?? 0]), GALAXY_RADIUS * 0.8);
}

export function layoutGalaxy(inp: LayoutInput, centres: readonly [number, number, number][]): Float32Array {
  const rnd = mulberry32(inp.seed ?? 11);
  const nodes: SimNode[] = new Array(inp.n);
  let warm = 0;
  for (let i = 0; i < inp.n; i++) {
    const p = inp.prev?.(i);
    if (p) {
      warm++;
      nodes[i] = { x: p[0], y: p[1], z: p[2] };
    } else {
      const c = centres[inp.region[i]!] ?? [0, 0, 0];
      const r = 40 * Math.cbrt(rnd());
      const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      nodes[i] = { x: c[0] + r * s * Math.cos(th), y: c[1] + r * u, z: c[2] + r * s * Math.sin(th) };
    }
  }
  // a mostly warm start needs only a short settle
  const isWarm = warm > inp.n * 0.8;
  const ticks = inp.ticks ?? (isWarm ? 60 : 220);
  const pull = 0.02;
  const sim = forceSimulation(nodes, 3)
    .randomSource(rnd)
    // a warm start only settles the new titles in: low energy, so the rest barely move
    .alpha(isWarm ? 0.15 : 1)
    .alphaDecay(1 - Math.pow(0.001 / (isWarm ? 0.15 : 1), 1 / ticks))
    // a link's length is its similarity: the more alike two titles are, the shorter the line between them
    .force('link', forceLink(inp.links.map((l) => ({ source: l.s, target: l.t, w: l.w }))).strength((l: { w: number }) => 0.15 + 0.35 * Math.min(1, l.w)).distance((l: { w: number }) => linkLength(l.w)).iterations(1))
    .force('charge', forceManyBody().strength(-6).theta(1.2).distanceMax(220))
    .force('region', (alpha: number) => {
      for (let i = 0; i < nodes.length; i++) {
        const c = centres[inp.region[i]!];
        if (!c) continue;
        const nd = nodes[i]!;
        nd.vx = (nd.vx ?? 0) + (c[0] - (nd.x ?? 0)) * pull * alpha;
        nd.vy = (nd.vy ?? 0) + (c[1] - (nd.y ?? 0)) * pull * alpha;
        nd.vz = (nd.vz ?? 0) + (c[2] - (nd.z ?? 0)) * pull * alpha;
      }
    })
    .stop();
  for (let t = 0; t < ticks; t++) {
    sim.tick();
    inp.onTick?.(t + 1, ticks);
  }
  const raw = nodes.map((p) => [p.x ?? 0, p.y ?? 0, p.z ?? 0] as [number, number, number]);
  // a warm start is already in galaxy units: re-fitting would shift and rescale everything for a few new titles
  const pts = isWarm ? raw : fit(raw, GALAXY_RADIUS);
  const out = new Float32Array(inp.n * 3);
  pts.forEach((p, i) => out.set(p, i * 3));
  return out;
}

/** centre on the median and scale so the 99th-percentile distance is `radius` (a few far strays don't shrink everything) */
export function fit(pts: [number, number, number][], radius: number): [number, number, number][] {
  if (!pts.length) return pts;
  const med = (k: 0 | 1 | 2) => [...pts.map((p) => p[k])].sort((a, b) => a - b)[Math.floor(pts.length / 2)]!;
  const c = [med(0), med(1), med(2)];
  const d = pts.map((p) => Math.hypot(p[0] - c[0]!, p[1] - c[1]!, p[2] - c[2]!)).sort((a, b) => a - b);
  const scale = radius / Math.max(1e-9, d[Math.min(d.length - 1, Math.floor(d.length * 0.99))]!);
  return pts.map((p) => [(p[0] - c[0]!) * scale, (p[1] - c[1]!) * scale, (p[2] - c[2]!) * scale]);
}

/** the resting length of a link of weight w (0..2, both directions added): 6 units for the closest pair, 34 for the faintest */
export const linkLength = (w: number): number => 6 + 28 * (1 - Math.min(1, w / 1.5));
