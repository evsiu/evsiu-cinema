// 12 Dec (Edison: "shouldn't we be seeing links between all nodes? things feel too clustered"): titles on the map that are real
// neighbours link to each other (yours to yours, picks to picks), and the layout fills the sphere instead of a crowded shell.
import { describe, expect, it } from 'vitest';
import { buildTasteMap, type TasteSeed } from '../../shared/catalog/taste-map';
import type { RelatedHit } from '../../shared/catalog/related';
import type { Candidate } from '../../shared/catalog/merge';

const NOW = Date.UTC(2026, 11, 12);
const C = (id: number): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, date: '2010-01-01', voteCount: 2000, voteAverage: 7, language: 'en', hasPoster: true, genreIds: [28] });
const S = (id: number): TasteSeed => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `S${id}`, signal: 'finished', at: NOW });

function world(nSeeds: number) {
  const seeds = Array.from({ length: nSeeds }, (_, i) => S(i + 1));
  // each seed has its own small family of related titles (islands without neighbour links)
  const related = new Map<string, RelatedHit[]>(seeds.map((s, i) => [s.key, Array.from({ length: 8 }, (_, j) => ({ c: C(1000 + i * 10 + j), s: 1 - j / 10, why: { kind: 'fans' as const } }))]));
  // neighbours: seed i is a neighbour of seed i+1, and each family's first title of the next family's
  const linksOf = (key: string) => {
    const id = Number(key.split(':')[1]);
    if (id <= nSeeds) return id < nSeeds ? [{ key: `movie:${id + 1}`, w: 0.8, why: { kind: 'people' as const } }] : [];
    const fam = Math.floor((id - 1000) / 10);
    return [{ key: `movie:${1000 + (fam + 1) * 10}`, w: 0.5, why: { kind: 'keyword' as const, keyword: 'heist' } }];
  };
  return { seeds, related, linksOf };
}

const islands = (n: number, edges: { a: number; b: number }[]) => {
  const p = Array.from({ length: n }, (_, i) => i);
  const f = (x: number): number => (p[x] === x ? x : (p[x] = f(p[x]!)));
  for (const e of edges) p[f(e.a)] = f(e.b);
  return new Set(p.map((_, i) => f(i))).size;
};

describe('the map as one web', () => {
  it('neighbours on the map get their line: yours to yours, picks to picks, one line per pair', () => {
    const w = world(10);
    const without = buildTasteMap({ seeds: w.seeds, related: w.related, exclude: new Set(), now: NOW });
    const withL = buildTasteMap({ seeds: w.seeds, related: w.related, exclude: new Set(), now: NOW, linksOf: w.linksOf });
    expect(islands(withL.nodes.length, withL.edges)).toBeLessThan(islands(without.nodes.length, without.edges));
    const seedPairs = withL.edges.filter((e) => withL.nodes[e.a]!.role === 'seed' && withL.nodes[e.b]!.role === 'seed');
    expect(seedPairs.length).toBeGreaterThanOrEqual(9);
    const pairs = withL.edges.map((e) => [Math.min(e.a, e.b), Math.max(e.a, e.b)].join('|'));
    expect(new Set(pairs).size).toBe(pairs.length);
    for (const e of withL.edges) expect(e.a).not.toBe(e.b);
  });
  it('the layout fills the sphere: no crowded shell, every title inside it, same build twice', () => {
    const w = world(30);
    const m = buildTasteMap({ seeds: w.seeds, related: w.related, exclude: new Set(), now: NOW, linksOf: w.linksOf });
    const r = m.nodes.map((n) => Math.hypot(...n.pos)).sort((a, b) => a - b);
    expect(r.at(-1)!).toBeLessThanOrEqual(1.001);
    expect(r.filter((x) => x >= 0.92).length / r.length).toBeLessThan(0.3);
    expect(r[Math.floor(r.length / 2)]!).toBeLessThan(0.85);
    const again = buildTasteMap({ seeds: w.seeds, related: w.related, exclude: new Set(), now: NOW, linksOf: w.linksOf });
    expect(again.nodes.map((n) => n.pos)).toEqual(m.nodes.map((n) => n.pos));
  });
});
