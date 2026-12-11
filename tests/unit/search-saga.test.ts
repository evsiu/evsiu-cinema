// "batman" lists The Dark Knight: the film series of a widely seen film the words begin comes along (round 6, 10 Dec 2026).
import { describe, expect, it } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { SearchService, type SearchPorts, type SearchSession } from '../../server/src/catalog/search-service';

const ts = (id: string, title: string, popularity: number, votes: number, overview = ''): TitleSummary => ({
  id, kind: 'movie', title, year: 2008, genres: [], overview, popularity, votes,
  poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' }, availability: { state: 'available' } as unknown as TitleSummary['availability'],
});
const m = (id: number, title: string, popularity: number, voteCount: number) => ({ id, mediaType: 'movie', title, overview: '', posterPath: '/p.jpg', popularity, voteCount });
const page = (results: unknown[]) => ({ page: 1, totalPages: 1, totalResults: results.length, results });

describe('a film series comes with its widely seen film', () => {
  it('batman lists The Dark Knight', async () => {
    const multi = [m(268, 'Batman', 15, 9000), m(414906, 'The Batman', 39, 13000), m(272, 'Batman Begins', 12, 23000), m(900, 'Batman: Obscure Short', 1, 3)];
    const tm = {
      search: async (media: string, _q: string, p = 1) => page(p > 1 ? [] : media === 'tv' ? [] : multi),
      collectionOf: async (id: number) => (id === 272 ? 263 : null),
      collection: async (id: number) => page(id === 263 ? [m(272, 'Batman Begins', 12, 23000), { ...m(155, 'The Dark Knight', 30, 34000), overview: 'Batman raises the stakes in his war on crime.' }, m(49026, 'The Dark Knight Rises', 20, 23000)] : []),
      searchKeyword: async () => page([{ id: 9, name: 'batman' }]), searchCompany: async () => page([]), discover: async () => page([m(268, 'Batman', 15, 9000), m(7001, 'Batman Kw Film', 2, 40)]), title: async () => null, searchPerson: async () => [],
    };
    const cs = { search: async (_q: string, _u: unknown, p = 1) => page(p > 1 ? [] : multi), searchKeyword: async () => page([]), searchCompany: async () => page([]), discoverMovies: async () => page([]), discoverTv: async () => page([]) };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdb: () => tm as unknown as ReturnType<NonNullable<SearchPorts['tmdb']>>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || '', r.popularity ?? 0, (r as { voteCount?: number }).voteCount ?? 0, (r as { overview?: string }).overview ?? '')),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-saga-test',
    };
    const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };
    const pg = await new SearchService(ports).search(sess, { q: 'batman', pageSize: 60, exact: true });
    const names = pg.items.map((i) => i.title);
    expect(names).toContain('The Dark Knight');
    expect(names).toContain('The Dark Knight Rises');
    expect(names.indexOf('The Dark Knight')).toBeLessThan(names.indexOf('Batman: Obscure Short') < 0 ? 99 : names.indexOf('Batman: Obscure Short'));
  });
});

describe('a theme reads its best-known titles', () => {
  it('zombie lists Train to Busan before obscure titles that carry the word', async () => {
    const pop = [m(1, 'ZOMBIE LAND SAGA', 24, 400), m(2, 'Zombie Brother', 8, 20), m(3, 'Some Zombie Film', 9, 60)];
    const voted = [m(396535, 'Train to Busan', 10, 8000), m(72190, 'World War Z', 30, 17000)];
    const textHits = [m(2, 'Zombie Brother', 8, 20), m(4, 'Zombie College', 3, 10), m(1, 'ZOMBIE LAND SAGA', 24, 400)];
    const seen: string[] = [];
    const tm = {
      search: async (_m: string, _q: string, p = 1) => page(p > 1 ? [] : textHits),
      collectionOf: async () => null, collection: async () => page([]),
      searchKeyword: async (q: string) => page([{ id: q === 'zombie' ? 12377 : 9999, name: q }]), searchCompany: async () => page([]),
      discover: async (_media: string, p: Record<string, unknown>, pg = 1) => (seen.push(String(p.sort_by)), page(pg > 1 ? [] : p.sort_by === 'vote_count.desc' ? voted : pop)),
      title: async () => null, searchPerson: async () => [],
    };
    const cs = { search: async (_q: string, _u: unknown, p = 1) => page(p > 1 ? [] : textHits), searchKeyword: async (q: string) => page([{ id: 12377, name: q }]), searchCompany: async () => page([]), discoverMovies: async () => page([]), discoverTv: async () => page([]) };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdb: () => tm as unknown as ReturnType<NonNullable<SearchPorts['tmdb']>>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || '', r.popularity ?? 0, (r as { voteCount?: number }).voteCount ?? 0, (r as { overview?: string }).overview ?? '')),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-saga-test2',
    };
    const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };
    const pg = await new SearchService(ports).search(sess, { q: 'zombie', pageSize: 60, exact: true });
    const names = pg.items.map((i) => i.title);
    expect(seen).toContain('vote_count.desc');
    expect(names.slice(0, 3)).toContain('Train to Busan');
  });
});

describe('a list page that times out is asked again', () => {
  it('zombie still lists Train to Busan when its best-known list answered late the first time', async () => {
    const pop = [m(1, 'ZOMBIE LAND SAGA', 24, 400), m(2, 'Zombie Brother', 8, 20)];
    const voted = [m(396535, 'Train to Busan', 10, 8000), m(72190, 'World War Z', 30, 17000)];
    let slowOnce = true;
    const tm = {
      search: async (_m: string, _q: string, p = 1) => page(p > 1 ? [] : pop),
      collectionOf: async () => null, collection: async () => page([]),
      searchKeyword: async (q: string) => page([{ id: q === 'zombie' ? 12377 : 9999, name: q }]), searchCompany: async () => page([]),
      discover: async (media: string, p: Record<string, unknown>, pg = 1) => {
        if (p.sort_by === 'vote_count.desc' && media === 'movie' && pg === 1 && slowOnce) {
          slowOnce = false;
          await new Promise((r) => setTimeout(r, 5600));
        }
        return page(pg > 1 ? [] : p.sort_by === 'vote_count.desc' ? (media === 'movie' ? voted : []) : pop);
      },
      title: async () => null, searchPerson: async () => [],
    };
    const cs = { search: async (_q: string, _u: unknown, p = 1) => page(p > 1 ? [] : pop), searchKeyword: async (q: string) => page([{ id: 12377, name: q }]), searchCompany: async () => page([]), discoverMovies: async () => page([]), discoverTv: async () => page([]) };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdb: () => tm as unknown as ReturnType<NonNullable<SearchPorts['tmdb']>>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || '', r.popularity ?? 0, (r as { voteCount?: number }).voteCount ?? 0, (r as { overview?: string }).overview ?? '')),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-saga-test3',
    };
    const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };
    const pg = await new SearchService(ports).search(sess, { q: 'zombie', pageSize: 60, exact: true });
    expect(slowOnce).toBe(false);
    expect(pg.items.map((i) => i.title)).toContain('Train to Busan');
  }, 20000);
});
