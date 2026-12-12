// Offline check of the galaxy (shared/galaxy): recommendation accuracy from its links, region quality, and how well the 3D
// layout keeps linked titles close. Input: a JSON of { titles: GTitle[] (+ i), users: {seeds, hid, seen}[], kw: {id: name} }
// (made from TMDB 5000 × MovieLens by the map-graph experiment). Run: npx tsx scripts/galaxy-eval.ts /tmp/galx/data.json
import { readFileSync } from 'node:fs';
import { buildGalaxy } from '../shared/galaxy/build';
import { linkGraph } from '../shared/galaxy/links';
import type { GTitle } from '../shared/galaxy/types';

const d = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { titles: (GTitle & { i: number })[]; users: { seeds: number[]; hid: number[]; seen: number[] }[]; kw: Record<string, string> };
const cos = Number(process.env.COS ?? 0.6);
const t0 = performance.now();
const { galaxy, links } = buildGalaxy(d.titles, (id) => d.kw[id], { cosine: cos, k: Number(process.env.K ?? 12), now: 0, ...(process.env.MAXR ? { maxRegions: Number(process.env.MAXR), resolution: Number(process.env.RES ?? 1) } : {}) });
console.log(`built ${d.titles.length} titles in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${galaxy.regions.length} regions`);
// galaxy index of each dataset row
const gi = new Map<number, number>();
galaxy.keys.forEach((k, i) => gi.set(k, i));
const rowToG = d.titles.map((t) => gi.get(t.key)!);
const n = galaxy.keys.length;
const graph = linkGraph(links);
const votes = new Float64Array(n);
d.titles.forEach((t) => (votes[gi.get(t.key)!] = t.v));
const lv = Array.from(votes, (v) => Math.log1p(v));
const mx = Math.max(...lv);
const prior = lv.map((x) => x / mx);
const W2 = Number(process.env.W2 ?? 0.3), WP = Number(process.env.WP ?? 0.2);
let hit = 0, prec = 0;
for (const u of d.users) {
  const s = new Float64Array(n);
  const seeds = u.seeds.map((r) => rowToG[r]!);
  for (const a of seeds) for (const [b, w] of graph[a]!) {
    s[b] += w;
    for (const [c, w2] of graph[b]!) s[c] += W2 * w * w2 / 3;
  }
  const seen = new Set(u.seen.map((r) => rowToG[r]!));
  const hid = new Set(u.hid.map((r) => rowToG[r]!));
  const z = Array.from(s);
  const mean = z.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(z.reduce((a, b) => a + (b - mean) ** 2, 0) / n) || 1;
  const pm = prior.reduce((a, b) => a + b, 0) / n, ps = Math.sqrt(prior.reduce((a, b) => a + (b - pm) ** 2, 0) / n) || 1;
  const sc = z.map((x, i) => (seen.has(i) ? -Infinity : (x - mean) / sd + WP * (prior[i]! - pm) / ps));
  const top = sc.map((x, i) => [x, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 10);
  const h = top.filter(([, i]) => hid.has(i)).length;
  if (h) hit++;
  prec += h / 10;
}
console.log(`hit@10 ${(hit / d.users.length).toFixed(3)}  prec@10 ${(prec / d.users.length).toFixed(3)}  (offline reference: co-likes 0.50, hybrid 0.547)`);
// modularity of the regions
let m2 = 0, inside = 0;
const deg = new Float64Array(n);
graph.forEach((mm, i) => mm.forEach((w, j) => ((m2 += w), (deg[i] += w), galaxy.region[i] === galaxy.region[j] && (inside += w))));
const tot = new Map<number, number>();
deg.forEach((k, i) => tot.set(galaxy.region[i]!, (tot.get(galaxy.region[i]!) ?? 0) + k));
let q = inside / m2;
for (const t of tot.values()) q -= (t / m2) ** 2;
console.log(`regions: modularity ${q.toFixed(3)}, links inside a region ${((100 * inside) / m2).toFixed(1)} %`);
console.log(galaxy.regions.slice(0, 40).map((r) => `${r.name} (${r.size})`).join(', '));
// layout: share of each title's top-5 links among its 30 nearest titles in 3D
const P = galaxy.pos;
let kept = 0, total = 0;
for (let i = 0; i < n; i += 7) {
  const dist: [number, number][] = [];
  for (let j = 0; j < n; j++) if (j !== i) dist.push([(P[3 * i]! - P[3 * j]!) ** 2 + (P[3 * i + 1]! - P[3 * j + 1]!) ** 2 + (P[3 * i + 2]! - P[3 * j + 2]!) ** 2, j]);
  dist.sort((a, b) => a[0] - b[0]);
  const near = new Set(dist.slice(0, 30).map((x) => x[1]));
  for (const l of links[i]!.slice(0, 5)) (total++, near.has(l.to) && kept++);
}
console.log(`layout: ${((100 * kept) / total).toFixed(1)} % of top-5 links among the 30 nearest in 3D (random would be ${((100 * 30) / n).toFixed(1)} %)`);
// link length vs similarity: rank correlation between a link's weight and its length in 3D (a truthful picture: strong = short)
const pairs: [number, number][] = [];
graph.forEach((mm, i) => mm.forEach((w, j) => { if (i < j) pairs.push([w, Math.hypot(P[3 * i]! - P[3 * j]!, P[3 * i + 1]! - P[3 * j + 1]!, P[3 * i + 2]! - P[3 * j + 2]!)]); }));
const rank = (xs: number[]) => { const o = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]); const r = new Array<number>(xs.length); o.forEach(([, i], k) => (r[i] = k)); return r; };
const rw = rank(pairs.map((p) => p[0])), rd = rank(pairs.map((p) => p[1]));
const mw = rw.reduce((a, b) => a + b, 0) / rw.length;
let num = 0, dw = 0, dd = 0;
rw.forEach((x, k) => { num += (x - mw) * (rd[k]! - mw); dw += (x - mw) ** 2; dd += (rd[k]! - mw) ** 2; });
console.log(`link length vs similarity: Spearman ${(num / Math.sqrt(dw * dd)).toFixed(2)} (-1 = stronger links always shorter, 0 = unrelated)`);
// spot checks
const name = new Map(d.titles.map((t) => [gi.get(t.key)!, t.t]));
for (const t of ['The Dark Knight', 'Toy Story', 'Spirited Away', 'Mad Max: Fury Road', 'The Notebook', 'Inception']) {
  const i = [...name.entries()].find(([, v]) => v === t)?.[0];
  if (i === undefined) continue;
  console.log(`${t} [${galaxy.regions[galaxy.region[i]!]!.name}] → ${links[i]!.slice(0, 6).map((l) => `${name.get(l.to)} (${l.why}${l.ref && l.why === 'keyword' ? ':' + d.kw[l.ref] : ''})`).join(', ')}`);
}
