// "casa blanca" (live, 11 Dec 2026): TMDB answers the two words with The West Wing (popularity 403: its Spanish title is "El ala oeste de la
// Casa Blanca") and four tiny films; Casablanca (6,397 votes) is what the words mean.
import { describe, expect, it } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { SpellDict } from '../../shared/search/spell';
import { SearchService, type SearchPorts, type SearchSession } from '../../server/src/catalog/search-service';

const r = (id: number, mediaType: 'movie' | 'tv', title: string, popularity: number, voteCount: number) => ({ id, mediaType, ...(mediaType === 'tv' ? { name: title } : { title }), overview: '', posterPath: '/p.jpg', popularity, voteCount });
const page = (results: unknown[]) => ({ page: 1, totalPages: 1, totalResults: results.length, results });
const SEARCH: Record<string, unknown[]> = {
  'casa blanca': [r(1, 'movie', 'Casa Blanca', 0.3, 3), r(2, 'movie', 'Operativo Casa Blanca', 0.5, 0), r(3, 'movie', 'Una nit a Casa Blanca', 0.6, 1), r(4, 'movie', 'Los enredos en la casa blanca', 0.3, 1), r(1920, 'tv', 'The West Wing', 403, 647), r(6, 'tv', 'Cory in the House', 14, 98), r(7, 'movie', 'Olympus Has Fallen', 9.9, 7341)],
  moon: [r(17431, 'movie', 'Moon', 7.6, 6704), r(3570, 'tv', 'Sailor Moon', 79.6, 1065), r(11, 'tv', "Marvel's Moon Girl and Devil Dinosaur", 35.6, 45), r(12, 'tv', 'Moon Knight', 34.9, 3839), r(13, 'tv', 'TONIKAWA: Over the Moon for You', 29.3, 1578), r(14, 'movie', 'Killers of the Flower Moon', 22.7, 4547), r(15, 'movie', 'Moon', 0.4, 0)],
  casablanca: [r(289, 'movie', 'Casablanca', 13.3, 6397), r(9, 'tv', 'Los Casablanca', 7.8, 9), r(10, 'tv', 'Casablanca', 2.7, 7)],
};
describe('casa blanca', () => {
  it('lists Casablanca first, not The West Wing', async () => {
    const d = new SpellDict();
    for (const [t, p] of [['Casablanca', 13], ['The West Wing', 400], ['Casa Blanca', 0.3], ['Olympus Has Fallen', 10]] as const) d.add(t, p);
    expect(d.correct('casa blanca')?.text).toBe('casablanca');
    const find = async (_m: string, q: string, p = 1) => page(p > 1 ? [] : (SEARCH[q.toLowerCase()] ?? []).filter((x) => _m === 'multi' || (x as { mediaType: string }).mediaType === _m));
    const tm = { search: find, collectionOf: async () => null, collection: async () => page([]), searchKeyword: async () => page([]), searchCompany: async () => page([]), discover: async () => page([]), title: async () => null, searchPerson: async () => [] };
    const cs = { search: async (q: string, _u: unknown, p = 1) => find('multi', q, p), searchKeyword: async () => page([]), searchCompany: async () => page([]), discoverMovies: async () => page([]), discoverTv: async () => page([]) };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdb: () => tm as unknown as ReturnType<NonNullable<SearchPorts['tmdb']>>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs) => rs.map((x) => ({
        id: `tmdb-${x.mediaType}-${x.id}`, kind: x.mediaType === 'tv' ? 'show' : 'movie', title: ('title' in x && x.title) || (x as { name?: string }).name || '', year: 2000, genres: [], overview: '', popularity: x.popularity ?? 0, votes: (x as { voteCount?: number }).voteCount ?? 0,
        poster: { kind: 'proc', seed: String(x.id), label: '', variant: 'poster' }, backdrop: { kind: 'proc', seed: String(x.id), label: '', variant: 'backdrop' }, availability: { state: 'available' },
      }) as unknown as TitleSummary),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-casa-test',
      spelling: { dict: d, ready: async () => undefined, learn: () => undefined },
    };
    const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };
    const pg = await new SearchService(ports).search(sess, { q: 'casa blanca', pageSize: 60 });
    const mo = await new SearchService(ports).search(sess, { q: 'moon', pageSize: 60 });
    // "moon" also reads as the space theme: the widely seen film named exactly that still leads (live 11 Dec: Sailor Moon led)
    expect(mo.top?.type === 'title' ? mo.top.title.title : mo.items[0]?.title).toBe('Moon');
    const top = pg.top?.type === 'title' ? pg.top.title.title : pg.items[0]?.title;
    expect({ top, corrected: pg.corrected }).toEqual({ top: 'Casablanca', corrected: 'casablanca' });
  });
});
