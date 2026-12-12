import { describe, expect, it } from 'vitest';
import { SearchIndex, type SearchDoc } from '../../shared/search/engine';
import { buildSearchPage, docFromSummary, libraryView } from '../../shared/search/page';
import { hasTag } from '../../server/src/catalog/search-service';

const mk = (id: string, title: string, library: boolean, extra: Partial<SearchDoc> = {}): SearchDoc => ({
  ...docFromSummary({
    id, kind: 'movie', title, year: 2020, genres: [], overview: '', popularity: 10,
    poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' },
    availability: { state: library ? 'ready' : 'available' },
  } as never),
  ...extra,
});

describe('"In your library" is the Everywhere search with the other titles hidden', () => {
  it('same hits, same order, only library titles, counts unchanged', () => {
    const hit = (d: SearchDoc, score: number) => ({ doc: d, score, fields: ['title' as const], themes: [] });
    const lib = [hit(mk('a', 'Dune', true), 50), hit(mk('b', 'Dune: Part Two', true), 40)];
    const rem = [hit(mk('c', 'Dune (1984)', false), 45)];
    const all = buildSearchPage({ query: { q: 'dune', pageSize: 10 }, text: 'dune', themes: [], libHits: lib, remoteHits: rem, upstreamMore: true });
    const nas = libraryView({ ...all, corrected: 'dune' });
    expect(nas.items.map((t) => t.title)).toEqual(['Dune', 'Dune: Part Two']);
    expect(nas.total).toBe(2);
    expect(nas.hasMore).toBe(false);
    expect(nas.counts).toEqual(all.counts);
    expect(nas.corrected).toBe('dune');
    expect(JSON.parse(JSON.stringify(all)).items.length).toBe(3);
  });
  it('a page without the view keeps only its library titles', () => {
    const all = buildSearchPage({ query: { q: 'x' }, text: 'x', themes: [], libHits: [], remoteHits: [{ doc: mk('c', 'X', false), score: 1, fields: ['title'], themes: [] }], upstreamMore: false });
    const bare = JSON.parse(JSON.stringify(all));
    expect(libraryView(bare).items).toEqual([]);
  });
});

describe("a theme's own words match as written", () => {
  it('"christmas" does not reach a title that merely starts like one of its words (Elfriede: elf..., Santana: santa...)', () => {
    const idx = new SearchIndex([
      mk('a', 'Elfriede', true),
      mk('c', 'Santana Live', true),
      mk('b', 'A Christmas Carol', true),
    ]);
    expect(idx.search('christmas').map((h) => h.doc.title)).toEqual(['A Christmas Carol']);
  });
  it('the words typed may still be half-typed', () => {
    const idx = new SearchIndex([mk('a', 'Casablanca', true)]);
    expect(idx.search('casab').map((h) => h.doc.title)).toEqual(['Casablanca']);
  });
});

describe('a facet decided by its TMDB tag (musicals)', () => {
  it('needs the tag, not one of the genres', () => {
    expect(hasTag(mk('a', 'Casablanca', true, { genres: ['Drama', 'Romance'] }), 'musical')).toBe(false);
    expect(hasTag(mk('b', 'La La Land', true, { tags: ['musical', 'jazz'] }), 'musical')).toBe(true);
    expect(hasTag(mk('c', 'Les Mis', true, { keywords: ['Musicals'] }), 'musical')).toBe(true);
  });
});

describe('library titles found by the words hold them where a person would look', async () => {
  const { SearchService } = await import('../../server/src/catalog/search-service');
  type Ports = ConstructorParameters<typeof SearchService>[0];
  const jfItems = [
    { Id: 'j1', Name: 'Spider-Man: Brand New Day', Type: 'Movie', ProductionYear: 2026, Genres: ['Action'], People: [{ Name: 'Tom Holland', Type: 'Actor' }, { Name: 'Keith Moon', Type: 'Actor' }], Overview: 'Peter Parker again.' },
    { Id: 'j2', Name: 'Percy Jackson and the Olympians', Type: 'Series', ProductionYear: 2023, Genres: ['Fantasy'], People: [], Overview: 'He must stop an all-out war.' },
    { Id: 'j3', Name: 'Casablanca', Type: 'Movie', ProductionYear: 1943, Genres: ['Drama', 'Romance'], Tags: ['world war ii'], People: [{ Name: 'Humphrey Bogart', Type: 'Actor' }], Overview: 'Rick runs a nightclub.' },
  ];
  const svc = new SearchService({
    jf: { libraryAll: async () => ({ items: jfItems, total: jfItems.length, pages: 1, nonCatalog: 0 }) } as unknown as Ports['jf'],
    cs: () => null,
    tmdbIndex: async () => null,
    mapSeerr: async () => [],
    kidsSafe: async (_s: unknown, x: never) => x,
    cacheDir: '/tmp/evsiu-search-libview-test',
  } as unknown as Ports);
  const sess = { token: 't', userId: 'u', profile: { isKids: false } };
  const lib = async (q: string) => (await svc.search(sess, { q, where: 'nas', pageSize: 60 })).items.map((t) => t.title);
  it('an actor who shares a word with the query is no match ("moon"); their whole name is', async () => {
    expect(await lib('moon')).toEqual([]);
    expect(await lib('keith moon')).toEqual(['Spider-Man: Brand New Day']);
    expect(await lib('humphrey bogart')).toEqual(['Casablanca']);
  });
  it('a word only in the plot is no match, a tag is ("war")', async () => {
    expect(await lib('war')).toEqual(['Casablanca']);
  });
});

describe('a country facet and a co-production in the library', async () => {
  const { SearchService } = await import('../../server/src/catalog/search-service');
  type Ports = ConstructorParameters<typeof SearchService>[0];
  const jfItems = [
    { Id: 'k1', Name: 'Avatar Aang: The Last Airbender', Type: 'Movie', ProductionYear: 2026, Genres: ['Animation'], ProductionLocations: ['United States of America', 'South Korea'], People: [] },
    { Id: 'k2', Name: 'Parasite', Type: 'Movie', ProductionYear: 2019, Genres: ['Thriller'], ProductionLocations: ['South Korea'], People: [] },
  ];
  const svc = new SearchService({
    jf: { libraryAll: async () => ({ items: jfItems, total: jfItems.length, pages: 1, nonCatalog: 0 }) } as unknown as Ports['jf'],
    cs: () => null, tmdbIndex: async () => null, mapSeerr: async () => [], kidsSafe: async (_s: unknown, x: never) => x, cacheDir: '/tmp/evsiu-search-libview-test2',
  } as unknown as Ports);
  const sess = { token: 't', userId: 'u', profile: { isKids: false } };
  it('"korean movies" is Parasite, not an American film animated in Korea', async () => {
    const spec = await svc.facetSpec(sess, 'korean movies');
    expect(spec).toBeTruthy();
    const pg = await svc.facetSearch(sess, { q: 'korean movies', where: 'nas' }, spec!);
    expect(pg.items.map((t) => t.title)).toEqual(['Parasite']);
  });
});
