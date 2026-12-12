// Map filters (12 Dec): "based on" picks the seeds the map grows from; Films / Shows keeps one kind of title, lines renumbered.
import { describe, expect, it } from 'vitest';
import { basisSeeds, isMapBasis, keepNodes, kindOnly } from '../../shared/catalog/taste-map';
import type { TasteMapData, TitleSummary } from '../../shared/types';

const sigs = ['favourite', 'finished', 'watching', 'list', 'started'] as const;
const seeds = sigs.map((signal, i) => ({ key: `movie:${i}`, signal }));
const T = (id: string, kind: 'movie' | 'show') => ({ id, title: id, kind } as unknown as TitleSummary);

describe('map filters', () => {
  it('Watched grows from plays (a favourite counts: it was watched), My List from the list and favourites, Everything from all', () => {
    expect(basisSeeds(seeds, 'watched').map((s) => s.signal)).toEqual(['favourite', 'finished', 'watching', 'started']);
    expect(basisSeeds(seeds, 'list').map((s) => s.signal)).toEqual(['favourite', 'list']);
    expect(basisSeeds(seeds, 'all')).toBe(seeds);
    expect(basisSeeds(seeds, undefined)).toBe(seeds);
  });
  it('only known bases pass the query check', () => {
    expect(['all', 'watched', 'list'].every(isMapBasis)).toBe(true);
    expect([undefined, '', 'everything', 'List', 1].some(isMapBasis)).toBe(false);
  });
  it('Films / Shows keeps one kind and every line still joins two kept titles', () => {
    const data: TasteMapData = {
      ready: true,
      nodes: [
        { title: T('a', 'movie'), role: 'seed', score: 1, pos: [0, 0, 0] },
        { title: T('b', 'show'), role: 'pick', score: 0.6, pos: [1, 0, 0] },
        { title: T('c', 'movie'), role: 'pick', score: 0.5, pos: [0, 1, 0] },
        { title: T('d', 'show'), role: 'seed', score: 0.9, pos: [0, 0, 1] },
      ],
      edges: [{ a: 0, b: 1, w: 1, why: 'x' }, { a: 0, b: 2, w: 0.8, why: 'y' }, { a: 3, b: 1, w: 0.7, why: 'z' }],
    };
    const films = kindOnly(data, 'movie');
    expect(films.nodes.map((n) => n.title.id)).toEqual(['a', 'c']);
    expect(films.edges).toEqual([{ a: 0, b: 1, w: 0.8, why: 'y' }]);
    const shows = kindOnly(data, 'show');
    expect(shows.nodes.map((n) => n.title.id)).toEqual(['b', 'd']);
    expect(shows.edges).toEqual([{ a: 1, b: 0, w: 0.7, why: 'z' }]);
    expect(kindOnly(data, 'all')).toBe(data);
    expect(keepNodes(data, () => true)).toBe(data);
  });
});
