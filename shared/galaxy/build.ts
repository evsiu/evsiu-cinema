// Titles in, galaxy out: links → regions → layout → colours. The server runs this weekly in a worker thread.
import { buildLinks, linkGraph, type LinkOptions } from './links';
import { layoutGalaxy, layoutRegions } from './layout';
import { fameOf } from './pack';
import { blendedHue, louvain, mergeSmall, nameRegions, regionHues } from './regions';
import type { GLink, GRegion, GTitle, Galaxy } from './types';

export interface BuildOptions extends LinkOptions {
  /** most regions shown (smaller communities join their closest region) */
  maxRegions?: number;
  /** Louvain resolution: above 1 = more, smaller regions */
  resolution?: number;
  ticks?: number;
  /** last week's galaxy, for a warm start */
  prev?: Galaxy;
  now?: number;
  onProgress?: (stage: string, done: number, total: number) => void;
}

export interface BuiltGalaxy {
  galaxy: Galaxy;
  links: GLink[][];
}

export function buildGalaxy(titles: readonly GTitle[], kwName: (id: number) => string | undefined, opt: BuildOptions = {}): BuiltGalaxy {
  // a stable order: by key (the same title keeps its index between rebuilds of the same set)
  const sorted = [...titles].sort((a, b) => a.key - b.key);
  const n = sorted.length;
  opt.onProgress?.('links', 0, n);
  const links = buildLinks(sorted, opt);
  const graph = linkGraph(links);
  opt.onProgress?.('regions', 0, 1);
  const maxRegions = opt.maxRegions ?? Math.max(6, Math.min(96, Math.round(Math.sqrt(n) * 0.7)));
  const minSize = Math.max(3, Math.floor(n / (maxRegions * 6)));
  const region = mergeSmall(louvain(graph, opt.resolution ?? 2), graph, maxRegions, minSize);
  const nReg = region.reduce((m, c) => Math.max(m, c + 1), 0);
  const sizes = new Array<number>(nReg).fill(0);
  for (const r of region) sizes[r]++;
  // region graph
  const rl = new Map<string, number>();
  graph.forEach((m, i) => {
    for (const [j, w] of m) {
      const a = region[i]!, b = region[j]!;
      if (a < b) rl.set(`${a},${b}`, (rl.get(`${a},${b}`) ?? 0) + w);
    }
  });
  const regionLinks = [...rl.entries()].map(([k, w]) => {
    const [a, b] = k.split(',').map(Number) as [number, number];
    return { a, b, w: w / Math.sqrt(sizes[a]! * sizes[b]!) };
  });
  let centres = layoutRegions(nReg, sizes, regionLinks);
  // warm start: regions keep last week's place where most of their titles were
  const prevIndex = new Map<number, number>();
  if (opt.prev) opt.prev.keys.forEach((k, i) => prevIndex.set(k, i));
  const prevPos = (i: number): [number, number, number] | undefined => {
    const j = prevIndex.get(sorted[i]!.key);
    if (j === undefined || !opt.prev) return undefined;
    const p = opt.prev.pos;
    return [p[3 * j]!, p[3 * j + 1]!, p[3 * j + 2]!];
  };
  if (opt.prev) {
    const sum = Array.from({ length: nReg }, () => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const p = prevPos(i);
      if (!p) continue;
      const s = sum[region[i]!]!;
      s[0] += p[0];
      s[1] += p[1];
      s[2] += p[2];
      s[3]++;
    }
    centres = centres.map((c, r) => {
      const s = sum[r]!;
      return s[3]! >= sizes[r]! * 0.5 ? [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] : c;
    });
  }
  const undirected: { s: number; t: number; w: number }[] = [];
  graph.forEach((m, i) => {
    for (const [j, w] of m) if (i < j) undirected.push({ s: i, t: j, w });
  });
  const pos = layoutGalaxy({ n, links: undirected, region, prev: opt.prev ? prevPos : undefined, ticks: opt.ticks, onTick: (d, t) => opt.onProgress?.('layout', d, t) }, centres);

  // region centroids (after layout), names, hues
  const cen = Array.from({ length: nReg }, () => [0, 0, 0]);
  for (let i = 0; i < n; i++) {
    const c = cen[region[i]!]!;
    c[0] += pos[3 * i]!;
    c[1] += pos[3 * i + 1]!;
    c[2] += pos[3 * i + 2]!;
  }
  const centroids = cen.map((c, r) => ({ x: c[0]! / sizes[r]!, y: c[1]! / sizes[r]!, z: c[2]! / sizes[r]!, size: sizes[r]! }));
  const hues = regionHues(centroids);
  const names = nameRegions(sorted, region, kwName);
  const regions: GRegion[] = centroids.map((c, r) => ({ id: r, name: names[r]!, hue: hues[r]!, size: c.size, x: round(c.x), y: round(c.y), z: round(c.z) }));
  const hue = new Uint8Array(n);
  const fame = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const h = blendedHue(hues[region[i]!]!, links[i]!.slice(0, 6).map((l) => ({ hue: hues[region[l.to]!]!, w: l.w * 0.5 })));
    hue[i] = Math.round((h / 360) * 255) & 0xff;
    fame[i] = fameOf(sorted[i]!.v);
  }
  return {
    galaxy: { builtAt: opt.now ?? Date.now(), keys: Int32Array.from(sorted.map((t) => t.key)), pos, region: Uint16Array.from(region), hue, fame, regions },
    links,
  };
}

const round = (x: number) => Math.round(x * 10) / 10;
