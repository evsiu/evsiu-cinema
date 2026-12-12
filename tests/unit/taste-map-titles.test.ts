// 12 Dec: the live map carried 6 picks with no title (the rebuild reached past what the first cut checked) and the page's
// first poster read crashed the whole app to black. Every node must carry its title, and the app must survive one that doesn't.
import { describe, expect, it } from 'vitest';
import { buildTasteMap, cleanTasteMap, type TasteSeed } from '../../shared/catalog/taste-map';
import type { RelatedHit } from '../../shared/catalog/related';
import type { Candidate } from '../../shared/catalog/merge';
import type { TasteMapData, TitleSummary } from '../../shared/types';
import { taggedMap } from '../../server/src/catalog/catalog';

const NOW = Date.UTC(2026, 11, 12);
const C = (id: number): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, date: '2010-01-01', voteCount: 2000, voteAverage: 7, language: 'en', hasPoster: true, genreIds: [28, 53] });
const S = (id: number): TasteSeed => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `S${id}`, signal: 'finished', at: NOW });
const T = (key: string): TitleSummary => ({ id: key, title: key, kind: 'movie', year: 2010 } as unknown as TitleSummary);

describe('taste map titles', () => {
  it('the rebuild picks only titles the first cut checked, so every node gets a title', () => {
    const seeds = [S(1), S(2), S(3)];
    const related = new Map<string, RelatedHit[]>(seeds.map((sd, i) => [sd.key, Array.from({ length: 30 }, (_, j) => ({ c: C(100 + i * 50 + j), s: 1 - j / 40, why: { kind: 'fans' as const } }))]));
    const exclude = new Set<string>();
    const first = buildTasteMap({ seeds, related, exclude, now: NOW, maxPicks: 6 });
    const checked = new Set(first.nodes.filter((n) => n.role === 'pick').map((n) => n.key));
    const onlyChecked = new Map([...related].map(([k, hs]) => [k, hs.filter((h) => checked.has(h.c.key))]));
    const second = buildTasteMap({ seeds, related: onlyChecked, exclude, now: NOW });
    for (const n of second.nodes) if (n.role === 'pick') expect(checked.has(n.key)).toBe(true);
    const out = taggedMap(second, (k) => (checked.has(k) || seeds.some((s) => s.key === k) ? T(k) : undefined));
    expect(out.nodes.length).toBe(second.nodes.length);
    expect(out.nodes.every((n) => !!n.title)).toBe(true);
  });

  it('taggedMap drops a node it has no title for and keeps every line joined to real nodes', () => {
    const seeds = [S(1)];
    const related = new Map<string, RelatedHit[]>([[seeds[0]!.key, [1, 2, 3, 4].map((j) => ({ c: C(10 + j), s: 1 - j / 10, why: { kind: 'fans' as const } }))]]);
    const map = buildTasteMap({ seeds, related, exclude: new Set(), now: NOW });
    const out = taggedMap(map, (k) => (k === 'movie:12' ? undefined : T(k)));
    expect(out.nodes.some((n) => n.title.id === 'movie:12')).toBe(false);
    expect(out.nodes.length).toBe(map.nodes.length - 1);
    for (const e of out.edges) {
      expect(out.nodes[e.a]).toBeDefined();
      expect(out.nodes[e.b]).toBeDefined();
    }
  });

  it('the app cleans a map that still carries a titleless node (an older server or cache)', () => {
    const bad = {
      ready: true,
      nodes: [
        { title: T('a'), role: 'seed', score: 1, pos: [0, 0, 0] },
        { role: 'pick', score: 0.5, pos: [1, 0, 0] },
        { title: T('c'), role: 'pick', score: 0.4, pos: [0, 1, 0] },
      ],
      edges: [{ a: 0, b: 1, w: 1, why: 'x' }, { a: 0, b: 2, w: 0.5, why: 'y' }],
    } as unknown as TasteMapData;
    const out = cleanTasteMap(bad);
    expect(out.nodes.map((n) => n.title.id)).toEqual(['a', 'c']);
    expect(out.edges).toEqual([{ a: 0, b: 1, w: 0.5, why: 'y' }]);
    const good = cleanTasteMap(out);
    expect(good.nodes).toBe(out.nodes);
  });
});
