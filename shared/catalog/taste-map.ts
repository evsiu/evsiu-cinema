// The Map: what a profile watches and keeps, drawn as a graph, and the titles that graph points at ("picks").
//
// The math was chosen by an offline test (11 Dec 2026, project file map-graph/exp*.py): 3,536 films, 549 real viewers, each
// viewer's newest favourites hidden. Share of viewers with a hidden favourite in the top 10: plot-text embeddings with cosine
// similarity (the RAG approach) 8-11 %, most popular 39 %, TMDB-style "fans also loved" links alone 50 %, and the hybrid that
// rankRelated already is (those links + rare shared keywords and people + how well known a title is, with genre gates) 55 %.
// So a pick's score is the item-to-item sum that won: every title you watched or kept votes for its related titles, weighted by
// how strong your signal is, and a title several of yours point at rises. No second-hop walk: it scored lower in the same test.
//
// Pure and deterministic: the same inputs give the same picks and the same 3D layout (tests/unit/taste-map.test.ts).
import type { Candidate } from './merge';
import type { RelatedHit, RelatedWhy } from './related';
import { isMoodTag } from './mood';
import type { MapBasis, TasteMapData } from '../types';

/** how a seed title entered the map, strongest first */
export type SeedSignal = 'favourite' | 'finished' | 'watching' | 'list' | 'started';

export interface TasteSeed {
  /** `movie:<tmdb>` / `tv:<tmdb>` */
  key: string;
  kind: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  signal: SeedSignal;
  /** ms epoch of the last play or the add (undefined: no date known, no decay) */
  at?: number;
}

/**
 * Favourite and finished say "I liked this"; watching (a show you keep coming back to) nearly as much; My List is a wish, not a
 * verdict; a film started and left is the weakest hint (it may have been abandoned).
 */
export const SIGNAL_WEIGHT: Record<SeedSignal, number> = { favourite: 1, finished: 1, watching: 0.85, list: 0.6, started: 0.35 };
/** a play a year ago counts half as much as one today, never less than a quarter */
export const HALF_LIFE_DAYS = 365;
export const MAX_SEEDS = 40;
export const MAX_PICKS = 40;
/** at most this many picks may owe most of their score to one seed (one binge can't fill the map) */
export const MAX_PICKS_PER_SEED = 5;

export function seedWeight(seed: TasteSeed, now: number): number {
  const base = SIGNAL_WEIGHT[seed.signal];
  if (!seed.at || seed.at > now) return base;
  const days = (now - seed.at) / 86_400_000;
  return base * Math.max(0.25, Math.pow(0.5, days / HALF_LIFE_DAYS));
}

export interface MapNode<D = unknown> {
  key: string;
  kind: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  role: 'seed' | 'pick';
  /** seeds: how the title entered the map */
  signal?: SeedSignal;
  /** 0..1: seeds = their weight, picks = score against the best pick */
  score: number;
  /** picks: the seeds that point at it most, strongest first (indexes into nodes) */
  via?: number[];
  /** the upstream payload of a pick (for mapping to a TitleSummary) */
  data?: D;
  /** 3D position, inside the unit sphere */
  pos: [number, number, number];
}

export interface MapEdge {
  a: number;
  b: number;
  /** 0..1 */
  w: number;
  why: RelatedWhy;
}

export interface TasteMap<D = unknown> {
  nodes: MapNode<D>[];
  edges: MapEdge[];
}

export interface TasteInput<D = unknown> {
  seeds: TasteSeed[];
  /** each seed's related titles (rankRelatedScored), by seed key */
  related: Map<string, RelatedHit<D>[]>;
  /** never picked: anything the profile has played, kept or rated down (`movie:<tmdb>` / `tv:<tmdb>`) */
  exclude: Set<string>;
  now: number;
  maxPicks?: number;
  /** the real neighbours of any title (the galaxy's links: co-likes, shared people / keywords / series), by node key: a line is
   *  drawn between any two titles on the map that are each other's neighbours, so yours link to each other and picks to picks */
  linksOf?: (key: string) => { key: string; w: number; why: RelatedWhy }[];
}

/** a pick is drawn to its 3 strongest seeds, and to up to 2 more when they vote for it nearly as strongly */
export const PICK_LINKS = 3, PICK_LINKS_STRONG = 5;

/** the strongest seeds, deduped by key (the strongest signal wins), ordered by weight then key so the result is stable */
export function pickSeeds(seeds: TasteSeed[], now: number, max = MAX_SEEDS): TasteSeed[] {
  const best = new Map<string, TasteSeed>();
  for (const s of seeds) {
    const cur = best.get(s.key);
    if (!cur || seedWeight(s, now) > seedWeight(cur, now)) best.set(s.key, s);
  }
  return [...best.values()].sort((a, b) => seedWeight(b, now) - seedWeight(a, now) || a.key.localeCompare(b.key)).slice(0, max);
}

const candKey = (c: Candidate) => `${c.kind === 'movie' ? 'movie' : 'tv'}:${c.tmdbId}`;

export function buildTasteMap<D>(inp: TasteInput<D>): TasteMap<D> {
  const seeds = pickSeeds(inp.seeds, inp.now);
  const seedIdx = new Map(seeds.map((s, i) => [s.key, i]));
  const weights = seeds.map((s) => seedWeight(s, inp.now));
  const maxW = Math.max(...weights, 1e-9);

  interface Acc { c: Candidate<D>; score: number; from: { seed: number; v: number; why: RelatedWhy }[] }
  const acc = new Map<string, Acc>();
  const seedEdges = new Map<string, MapEdge>();
  seeds.forEach((s, si) => {
    const hits = inp.related.get(s.key) ?? [];
    const top = Math.max(...hits.map((h) => h.s), 1e-9);
    for (const h of hits) {
      if (!h.c.tmdbId) continue;
      const k = candKey(h.c);
      const sim = Math.max(0, h.s) / top;
      const other = seedIdx.get(k);
      if (other !== undefined) {
        // two of your own titles related to each other: a line between them (they cluster), no pick
        const [a, b] = si < other ? [si, other] : [other, si];
        const ek = `${a}-${b}`;
        const cur = seedEdges.get(ek);
        if (!cur || sim > cur.w) seedEdges.set(ek, { a, b, w: sim, why: h.why });
        continue;
      }
      if (inp.exclude.has(k)) continue;
      let a = acc.get(k);
      if (!a) acc.set(k, (a = { c: h.c, score: 0, from: [] }));
      const v = weights[si]! * sim;
      a.score += v;
      a.from.push({ seed: si, v, why: h.why });
    }
  });

  const ranked = [...acc.values()].sort((x, y) => y.score - x.score || candKey(x.c).localeCompare(candKey(y.c)));
  const perSeed = new Map<number, number>();
  const picks: Acc[] = [];
  for (const a of ranked) {
    if (picks.length >= (inp.maxPicks ?? MAX_PICKS)) break;
    a.from.sort((x, y) => y.v - x.v || x.seed - y.seed);
    const lead = a.from[0]!.seed;
    const n = perSeed.get(lead) ?? 0;
    if (n >= MAX_PICKS_PER_SEED) continue;
    perSeed.set(lead, n + 1);
    picks.push(a);
  }
  // every one of your titles gets at least its own best match on the map (a film you only started is still yours: live data,
  // 11 Dec, had 20 of 33 titles with no pick at all because a few strong seeds outvoted them); these sit on the map, ranked
  // by their own score, so the top picks (Home's row) are unchanged
  const inPicks = new Set(picks);
  const linked = new Set(picks.flatMap((p) => p.from.slice(0, 3).map((f) => f.seed)));
  const extra = Math.ceil((inp.maxPicks ?? MAX_PICKS) / 2);
  for (let si = 0, added = 0; si < seeds.length && added < extra; si++) {
    if (linked.has(si)) continue;
    let top: Acc | undefined;
    let topV = 0;
    for (const a of acc.values()) {
      if (inPicks.has(a)) continue;
      const f = a.from.find((x) => x.seed === si);
      if (f && f.v > topV) [top, topV] = [a, f.v];
    }
    if (!top) continue;
    // this seed's own line comes first on that pick, whatever else votes for it
    top.from.sort((x, y) => (y.seed === si ? 1 : 0) - (x.seed === si ? 1 : 0) || y.v - x.v || x.seed - y.seed);
    picks.push(top);
    inPicks.add(top);
    added++;
  }
  picks.sort((x, y) => y.score - x.score || candKey(x.c).localeCompare(candKey(y.c)));
  const best = picks[0]?.score ?? 1;

  const nodes: MapNode<D>[] = [
    ...seeds.map((s, i): MapNode<D> => ({ key: s.key, kind: s.kind, tmdbId: s.tmdbId, title: s.title, role: 'seed', signal: s.signal, score: weights[i]! / maxW, pos: [0, 0, 0] })),
    ...picks.map((p): MapNode<D> => ({
      key: candKey(p.c), kind: p.c.kind === 'movie' ? 'movie' : 'tv', tmdbId: p.c.tmdbId!, title: p.c.title, role: 'pick',
      score: p.score / best, via: p.from.slice(0, 3).map((f) => f.seed), data: p.c.data, pos: [0, 0, 0],
    })),
  ];
  const edges: MapEdge[] = [...seedEdges.values()];
  picks.forEach((p, pi) => {
    // a pick is drawn to the (up to) three seeds that vote for it most; each line carries that seed's reason
    const top = p.from[0]?.v ?? 0;
    p.from.slice(0, PICK_LINKS_STRONG).forEach((f, k) => {
      if (k >= PICK_LINKS && f.v < top * 0.6) return;
      edges.push({ a: f.seed, b: seeds.length + pi, w: Math.min(1, f.v / (weights[f.seed]! || 1)), why: f.why });
    });
  });
  if (inp.linksOf) {
    // every pair of titles on the map that are real neighbours of each other gets its line (one per pair, the stronger reason)
    const at = new Map(nodes.map((nd, i) => [nd.key, i]));
    const has = new Set(edges.map((e) => (e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`)));
    nodes.forEach((nd, i) => {
      for (const l of inp.linksOf!(nd.key)) {
        const j = at.get(l.key);
        if (j === undefined || j === i) continue;
        const pair = i < j ? `${i}|${j}` : `${j}|${i}`;
        if (has.has(pair)) continue;
        has.add(pair);
        // the line runs from one of yours where it can (a seed's reason reads from it)
        const [a, b] = nodes[j]!.role === 'seed' && nd.role !== 'seed' ? [j, i] : [i, j];
        edges.push({ a, b, w: Math.max(0, Math.min(1, l.w)), why: l.why });
      }
    });
  }
  layout3d(nodes, edges);
  return { nodes, edges };
}

/** a small seeded PRNG (mulberry32): the layout must not change between two builds of the same map */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Force layout in 3D, computed once on the server so no device runs a simulation: linked titles pull together (stronger link =
 * shorter line), every pair pushes apart, a weak pull to the centre keeps islands in view. O(n²) per step; n ≤ 80, 260 steps.
 */
export function layout3d(nodes: MapNode[], edges: MapEdge[], steps = 260): void {
  const n = nodes.length;
  if (!n) return;
  const P = nodes.map((nd) => {
    const r = rng(hash(nd.key));
    const u = r() * 2 - 1, th = r() * Math.PI * 2, rad = 0.6 + 0.4 * r();
    const s = Math.sqrt(1 - u * u);
    return [rad * s * Math.cos(th), rad * s * Math.sin(th), rad * u];
  });
  const V = P.map(() => [0, 0, 0]);
  for (let it = 0; it < steps; it++) {
    const cool = 1 - it / steps;
    const F = P.map(() => [0, 0, 0]);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = [P[i]![0]! - P[j]![0]!, P[i]![1]! - P[j]![1]!, P[i]![2]! - P[j]![2]!];
        const d2 = d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]! + 1e-4;
        const f = 0.045 / d2;
        for (let k = 0; k < 3; k++) {
          F[i]![k]! += d[k]! * f;
          F[j]![k]! -= d[k]! * f;
        }
      }
    }
    for (const e of edges) {
      const a = P[e.a]!, b = P[e.b]!;
      const d = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const len = Math.sqrt(d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!) + 1e-6;
      const rest = 0.3 + 0.4 * (1 - e.w);
      const f = (0.08 * (len - rest)) / len;
      for (let k = 0; k < 3; k++) {
        F[e.a]![k]! += d[k]! * f;
        F[e.b]![k]! -= d[k]! * f;
      }
    }
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        F[i]![k]! -= P[i]![k]! * 0.035;
        V[i]![k]! = (V[i]![k]! + F[i]![k]!) * 0.6;
        const step = Math.max(-0.05, Math.min(0.05, V[i]![k]!)) * (0.2 + 0.8 * cool);
        P[i]![k]! += step;
      }
    }
  }
  // centre, then fill the sphere: each title keeps its direction and its order of distance from the middle, but the distances are
  // spread evenly through the volume (radius = cube root of its rank). The force layout alone left a thin crowded shell around an
  // empty middle (12 Dec: half the titles at radius 0.92+, "too clustered"); this keeps who is near whom and gives every title room.
  const c = [0, 1, 2].map((k) => P.reduce((s, p) => s + p[k]!, 0) / n);
  const V3 = P.map((p) => [p[0]! - c[0]!, p[1]! - c[1]!, p[2]! - c[2]!]);
  const len = V3.map((v) => Math.hypot(v[0]!, v[1]!, v[2]!));
  const rank = len.map((_l, i) => i).sort((a, b) => len[a]! - len[b]! || a - b);
  const radius = new Array<number>(n);
  rank.forEach((i, r) => void (radius[i] = 0.12 + 0.88 * Math.cbrt((r + 0.5) / n)));
  nodes.forEach((nd, i) => {
    const k = len[i]! > 1e-9 ? radius[i]! / len[i]! : 0;
    nd.pos = V3[i]!.map((x) => Math.trunc(x * k * 1000) / 1000) as [number, number, number];
  });
}

/** the reason under a line, in the app's words */
export function whyLabel(why: RelatedWhy, kind: 'movie' | 'tv'): string {
  switch (why.kind) {
    case 'franchise': return 'Same series';
    case 'people': return kind === 'movie' ? 'Same director' : 'Same creator';
    case 'keyword': return isMoodTag(why.keyword) ? 'Same feel' : why.keyword.charAt(0).toUpperCase() + why.keyword.slice(1);
    case 'fans': return 'Fans also loved';
    case 'language': return 'Same language';
    case 'genre': return 'Same genre';
  }
}

/** Drops any node that came without its title (a map built by an older server could carry some, and one crashed the whole app)
 *  and renumbers the lines so every line still joins two real titles. */
export function cleanTasteMap(data: TasteMapData): TasteMapData {
  return keepNodes(data, (n) => !!n?.title && typeof n.title.title === 'string');
}

/** the map with only the nodes `keep` accepts, every line renumbered and still joining two kept nodes (the same object when all stay) */
export function keepNodes(data: TasteMapData, keep: (n: TasteMapData['nodes'][number]) => boolean): TasteMapData {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const edges = Array.isArray(data?.edges) ? data.edges : [];
  if (nodes.every(keep)) return nodes === data?.nodes && edges === data?.edges ? data : { ...data, nodes, edges };
  const at = new Map<number, number>();
  const kept: TasteMapData['nodes'] = [];
  nodes.forEach((n, i) => { if (keep(n)) { at.set(i, kept.length); kept.push(n); } });
  return { ...data, nodes: kept, edges: edges.filter((e) => at.has(e.a) && at.has(e.b)).map((e) => ({ ...e, a: at.get(e.a)!, b: at.get(e.b)! })) };
}

/** Films / Shows on the Map: only that kind of title, yours and picks alike */
export function kindOnly(data: TasteMapData, kind: 'all' | 'movie' | 'show'): TasteMapData {
  return kind === 'all' ? data : keepNodes(data, (n) => n.title.kind === kind);
}

const WATCHED: ReadonlySet<SeedSignal> = new Set(['finished', 'watching', 'started', 'favourite']);
const LISTED: ReadonlySet<SeedSignal> = new Set(['list', 'favourite']);
/** the seeds a basis grows the map from: a favourite (on My List AND watched) counts for both */
export function basisSeeds<T extends { signal: SeedSignal }>(seeds: T[], basis: MapBasis | undefined): T[] {
  if (!basis || basis === 'all') return seeds;
  const ok = basis === 'watched' ? WATCHED : LISTED;
  return seeds.filter((s) => ok.has(s.signal));
}
export const isMapBasis = (x: unknown): x is MapBasis => x === 'all' || x === 'watched' || x === 'list';
