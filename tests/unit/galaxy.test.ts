// The Map's galaxy engine (shared/galaxy): links, regions, layout, packing. Accuracy on real data is checked offline by
// scripts/galaxy-eval.ts (TMDB 5000 × MovieLens: hit@10 0.519, regions hold 64 % of links, layout keeps a third of each
// title's top links among its 30 nearest of 3,536).
import { describe, expect, it } from 'vitest';
import { buildGalaxy } from '../../shared/galaxy/build';
import { buildLinks, gateClass, linkGraph } from '../../shared/galaxy/links';
import { fit, mulberry32 } from '../../shared/galaxy/layout';
import { fameOf, packGalaxy, unpackGalaxy } from '../../shared/galaxy/pack';
import { blendedHue, louvain, mergeSmall, nameRegions, regionHues } from '../../shared/galaxy/regions';
import { galaxyKey, keyKind, keyTmdbId, type GTitle } from '../../shared/galaxy/types';

const ACTION = 28, DRAMA = 18, ANIM = 16, FAMILY = 10751, DOC = 99, COMEDY = 35;
const t = (id: number, o: Partial<GTitle> = {}): GTitle => ({ key: galaxyKey('movie', id), t: `T${id}`, y: 2000, v: 500, r: 7, g: [ACTION], kw: [], pp: [], rec: [], ...o });

/** two clear clusters: superhero action (1-20) and animated family (101-120), each with shared keywords and co-likes */
function twoWorlds(): GTitle[] {
  const r = mulberry32(3);
  const out: GTitle[] = [];
  for (let i = 1; i <= 20; i++) out.push(t(i, { g: [ACTION], kw: [900, 901, 902 + (i % 3)], pp: [5000 + (i % 4)], rec: Array.from({ length: 8 }, () => galaxyKey('movie', 1 + Math.floor(r() * 20))) }));
  for (let i = 101; i <= 120; i++) out.push(t(i, { g: [ANIM, FAMILY], kw: [800, 801, 802 + (i % 3)], pp: [6000 + (i % 4)], rec: Array.from({ length: 8 }, () => galaxyKey('movie', 101 + Math.floor(r() * 20))) }));
  return out;
}

describe('galaxy keys', () => {
  it('pack kind and TMDB id into one integer and back', () => {
    expect(galaxyKey('movie', 550)).toBe(1100);
    expect(galaxyKey('tv', 1399)).toBe(2799);
    expect(keyKind(2799)).toBe('tv');
    expect(keyTmdbId(2799)).toBe(1399);
    expect(keyKind(1100)).toBe('movie');
  });
});

describe('links', () => {
  it('never cross a gate: animation, documentary, kids/family and unscripted stay on their side', () => {
    expect(gateClass([ANIM, FAMILY])).not.toBe(gateClass([ACTION]));
    expect(gateClass([DOC])).not.toBe(gateClass([DRAMA]));
    expect(gateClass([10764])).not.toBe(gateClass([DRAMA]));
    expect(gateClass([ACTION, DRAMA])).toBe(gateClass([COMEDY]));
    const ts = twoWorlds();
    // a co-like across the gate (TMDB does list those) is still not a link
    ts[0]!.rec.push(galaxyKey('movie', 101));
    const links = buildLinks(ts);
    links.forEach((ls, i) => {
      for (const l of ls) expect(gateClass(ts[i]!.g)).toBe(gateClass(ts[l.to]!.g));
    });
  });

  it('co-likes and rare shared facts make a link; a single common fact does not', () => {
    const ts = [
      t(1, { kw: [10, 11], rec: [galaxyKey('movie', 2)] }),
      t(2, { kw: [10, 11] }),
      t(3, { kw: [10, 11] }),
      t(4, { kw: [12] }),
      t(5, { kw: [12] }),
      ...Array.from({ length: 60 }, (_, i) => t(100 + i, { kw: [99] })),
    ];
    const links = buildLinks(ts, { maxShare: 0.5 });
    const to = (i: number) => links[i]!.map((l) => ts[l.to]!.key);
    // 1 → 2 is both co-liked and shares two keywords: the first link, labelled "fans"
    expect(to(0)[0]).toBe(galaxyKey('movie', 2));
    expect(links[0]![0]!.why).toBe('fans');
    expect(to(0)).toContain(galaxyKey('movie', 3));
    // links are symmetric for co-likes: 2 links back to 1
    expect(to(1)).toContain(galaxyKey('movie', 1));
    // the best link of a title has weight 1
    for (const ls of links) if (ls.length) expect(ls[0]!.w).toBe(1);
    // a shared keyword names the link with that keyword
    expect(links[3]!.find((l) => ts[l.to]!.key === galaxyKey('movie', 5))?.why).toBe('keyword');
  });

  it('a film series is the strongest tie and says so', () => {
    const ts = [t(1, { c: 77, kw: [1] }), t(2, { c: 77, kw: [2] }), t(3, { kw: [1, 2] }), t(4, { kw: [1, 2] })];
    const links = buildLinks(ts);
    expect(ts[links[0]![0]!.to]!.key).toBe(galaxyKey('movie', 2));
    expect(links[0]![0]!.why).toBe('franchise');
  });

  it('is deterministic and keeps at most k links per title', () => {
    const ts = twoWorlds();
    const a = buildLinks(ts, { k: 5 }), b = buildLinks(ts, { k: 5 });
    expect(a).toEqual(b);
    for (const ls of a) expect(ls.length).toBeLessThanOrEqual(5);
  });
});

describe('regions', () => {
  it('Louvain finds the two worlds', () => {
    const ts = twoWorlds();
    const g = linkGraph(buildLinks(ts));
    const c = louvain(g);
    const a = new Set(Array.from(c.slice(0, 20))), b = new Set(Array.from(c.slice(20)));
    for (const x of a) expect(b.has(x)).toBe(false);
  });

  it('small groups join the region they link to most, and ids are ordered by size', () => {
    // 0-5 a ring, 6-7 a pair linked to 0
    const g: Map<number, number>[] = Array.from({ length: 8 }, () => new Map());
    const link = (i: number, j: number, w = 1) => (g[i]!.set(j, w), g[j]!.set(i, w));
    for (let i = 0; i < 6; i++) link(i, (i + 1) % 6);
    link(6, 7);
    link(6, 0, 0.5);
    const c = mergeSmall(Int32Array.from([0, 0, 0, 0, 0, 0, 1, 1]), g, 4, 3);
    expect(new Set(c).size).toBe(1);
    expect(c[0]).toBe(0);
  });

  it('names come from telling keywords, never mood tags or making-of tags, and are unique', () => {
    const ts: GTitle[] = [
      ...Array.from({ length: 10 }, (_, i) => t(i, { g: [ACTION], kw: [1, 2, 3] })),
      ...Array.from({ length: 10 }, (_, i) => t(50 + i, { g: [DRAMA], kw: [4, 2, 5] })),
      ...Array.from({ length: 10 }, (_, i) => t(80 + i, { g: [COMEDY], kw: [6] })),
    ];
    const region = Int32Array.from(ts.map((_, i) => Math.floor(i / 10)));
    const kw: Record<number, string> = { 1: 'superhero', 2: 'duringcreditsstinger', 3: 'suspenseful', 4: 'world war ii', 5: 'awestruck' };
    const names = nameRegions(ts, region, (id) => kw[id]);
    expect(names.slice(0, 2)).toEqual(['Superhero', 'World War II']);
    expect(new Set(names).size).toBe(3);
  });

  it('regions next to each other get hues next to each other', () => {
    const h = regionHues([{ x: 1, z: 0, size: 1 }, { x: 0, z: 1, size: 1 }, { x: -1, z: 0, size: 1 }, { x: 0, z: -1, size: 1 }]);
    expect(new Set(h).size).toBe(4);
    const d = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    expect(d(h[0]!, h[1]!)).toBeLessThanOrEqual(90);
    expect(d(h[1]!, h[2]!)).toBeLessThanOrEqual(90);
  });

  it('a title on a border blends towards the region it links to', () => {
    expect(blendedHue(0, [])).toBeCloseTo(0);
    const h = blendedHue(0, [{ hue: 90, w: 2 }]);
    expect(h).toBeGreaterThan(20);
    expect(h).toBeLessThan(70);
  });
});

describe('layout and file', () => {
  it('fit centres the cloud and scales it to the radius', () => {
    const pts = fit(Array.from({ length: 100 }, (_, i) => [i, i * 2, 0] as [number, number, number]), 10);
    const d = pts.map((p) => Math.hypot(...p)).sort((a, b) => a - b);
    expect(d[98]).toBeCloseTo(10, 0);
  });

  it('builds a galaxy: linked titles sit closer than unlinked ones, the same input gives the same galaxy', () => {
    const ts = twoWorlds();
    const a = buildGalaxy(ts, () => undefined, { now: 1, ticks: 120 });
    const b = buildGalaxy([...ts].reverse(), () => undefined, { now: 1, ticks: 120 });
    expect(Array.from(a.galaxy.pos)).toEqual(Array.from(b.galaxy.pos));
    const P = a.galaxy.pos;
    const dist = (i: number, j: number) => Math.hypot(P[3 * i]! - P[3 * j]!, P[3 * i + 1]! - P[3 * j + 1]!, P[3 * i + 2]! - P[3 * j + 2]!);
    let linked = 0, ln = 0, other = 0, on = 0;
    for (let i = 0; i < 40; i++)
      for (let j = i + 1; j < 40; j++) {
        if (a.links[i]!.some((l) => l.to === j)) (linked += dist(i, j)), ln++;
        else (other += dist(i, j)), on++;
      }
    expect(linked / ln).toBeLessThan((other / on) * 0.7);
    // the two worlds are two regions with different colours
    expect(a.galaxy.regions.length).toBeGreaterThanOrEqual(2);
    expect(a.galaxy.region[0]).not.toBe(a.galaxy.region[39]);
  });

  it('a warm start keeps last week\'s shape', () => {
    const ts = twoWorlds();
    const a = buildGalaxy(ts, () => undefined, { now: 1, ticks: 120 });
    const more = [...ts, t(21, { g: [ACTION], kw: [900, 901], rec: [galaxyKey('movie', 1)] })];
    const b = buildGalaxy(more, () => undefined, { now: 2, prev: a.galaxy });
    const ia = new Map(Array.from(a.galaxy.keys, (k, i) => [k, i]));
    let moved = 0;
    b.galaxy.keys.forEach((k, i) => {
      const j = ia.get(k);
      if (j === undefined) return;
      moved += Math.hypot(b.galaxy.pos[3 * i]! - a.galaxy.pos[3 * j]!, b.galaxy.pos[3 * i + 1]! - a.galaxy.pos[3 * j + 1]!, b.galaxy.pos[3 * i + 2]! - a.galaxy.pos[3 * j + 2]!);
    });
    // on average a title moves less than a tenth of the galaxy's radius
    expect(moved / ts.length).toBeLessThan(100);
  });

  it('packs and unpacks losslessly enough (positions within 0.05 units)', () => {
    const { galaxy } = buildGalaxy(twoWorlds(), () => 'x', { now: 1_765_000_000_000, ticks: 40 });
    const u = unpackGalaxy(packGalaxy(galaxy));
    expect(Array.from(u.keys)).toEqual(Array.from(galaxy.keys));
    expect(u.builtAt).toBe(1_765_000_000_000);
    galaxy.pos.forEach((p, i) => expect(Math.abs(u.pos[i]! - p)).toBeLessThan(0.05));
    expect(Array.from(u.region)).toEqual(Array.from(galaxy.region));
    expect(Array.from(u.hue)).toEqual(Array.from(galaxy.hue));
    expect(u.regions).toEqual(galaxy.regions);
    expect(() => unpackGalaxy(new Uint8Array(20))).toThrow();
    expect(fameOf(10)).toBe(50);
    expect(fameOf(1000)).toBe(150);
  });
});
