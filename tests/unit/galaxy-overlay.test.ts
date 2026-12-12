// Your Map placed into the galaxy (web/src/components/galaxyOverlay.ts): nodes move to their titles' galaxy places, take their
// region's colour, never sit on top of each other, and the backdrop is everything else (or the nearest N on a TV).
import { describe, expect, it } from 'vitest';
import { declutter, keyOfTitle, placeInGalaxy } from '../../web/src/components/galaxyOverlay';
import type { Galaxy } from '../../shared/galaxy/types';
import type { TasteMapData, TitleSummary } from '../../shared/types';

const title = (tmdbId: number, kind: 'movie' | 'show' = 'movie') => ({ id: `t${tmdbId}`, kind, tmdbId, title: `T${tmdbId}` }) as unknown as TitleSummary;
function galaxy(n: number): Galaxy {
  const keys = Int32Array.from({ length: n }, (_, i) => (i + 1) * 2);
  const pos = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) pos.set([i * 10, 0, 0], 3 * i);
  return { builtAt: 0, keys, pos, region: new Uint16Array(n), hue: Uint8Array.from({ length: n }, (_, i) => i % 256), fame: new Uint8Array(n).fill(100), regions: [{ id: 0, name: 'All', hue: 200, size: n, x: 0, y: 0, z: 0 }] };
}

describe('placeInGalaxy', () => {
  const data: TasteMapData = {
    ready: true,
    nodes: [
      { title: title(3), role: 'seed', score: 1, pos: [0, 0, 0] },
      { title: title(5), role: 'pick', score: 0.5, pos: [0, 0, 0] },
      { title: title(999), role: 'pick', score: 0.5, pos: [0.5, 0.5, 0.5] },
    ],
    edges: [{ a: 0, b: 2, w: 1, why: 'Same genre' }],
  };
  it('puts each node at its galaxy place (relative to the middle of yours) and colours it by region', () => {
    const p = placeInGalaxy(data, galaxy(100), Infinity);
    expect(p.gi).toEqual([2, 4, -1]);
    expect(p.data.nodes[1]!.pos[0]).toBeGreaterThan(p.data.nodes[0]!.pos[0]);
    expect(p.colors[0]).toMatch(/^#[0-9a-f]{6}$/);
    // not in the galaxy: next to what it links to, in that title's colour
    expect(p.colors[2]).toBe(p.colors[0]);
    expect(Math.abs(p.data.nodes[2]!.pos[0] - p.data.nodes[0]!.pos[0])).toBeLessThan(0.5);
  });
  it('backdrop: everything else on desktop, the nearest N on a TV', () => {
    expect(placeInGalaxy(data, galaxy(100), Infinity).bg.idx.length).toBe(98);
    const tv = placeInGalaxy(data, galaxy(100), 10).bg;
    expect(tv.idx.length).toBe(10);
    // nearest to yours (galaxy indexes 2 and 4): 0-9 minus those, then 10, 11
    expect([...tv.idx].sort((a, b) => a - b)).toEqual([0, 1, 3, 5, 6, 7, 8, 9, 10, 11]);
  });
  it('keys: movie = id × 2, show = id × 2 + 1', () => {
    expect(keyOfTitle(title(7))).toBe(14);
    expect(keyOfTitle(title(7, 'show'))).toBe(15);
  });
  it('declutter: no two of your bubbles closer than the minimum', () => {
    const pos: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0.01, 0, 0], [1, 1, 1]];
    declutter(pos, 0.2);
    for (let a = 0; a < pos.length; a++) for (let b = a + 1; b < pos.length; b++) expect(Math.hypot(pos[a]![0] - pos[b]![0], pos[a]![1] - pos[b]![1], pos[a]![2] - pos[b]![2])).toBeGreaterThan(0.19);
  });
});
