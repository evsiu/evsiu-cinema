// Search speed (10 Dec 2026): a fresh word used to wait for up to five upstream rounds one after another (the keyword / studio lookups,
// then 3 pages per step until the page was full: "office" took 3 s on the NAS though each TMDB answer takes 0.1-0.3 s). Now the words'
// first page is read beside the lookups and one step reads every page the answer needs: two rounds at most.
import { describe, expect, it } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { SearchService, type SearchPorts, type SearchSession } from '../../server/src/catalog/search-service';

const LAT = 120;
const ts = (id: string, title: string, popularity: number): TitleSummary => ({
  id, kind: 'movie', title, year: 2010, genres: [], overview: '', popularity,
  poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' }, availability: { state: 'available' } as unknown as TitleSummary['availability'],
});
function rig(words: string, o: { keyword: boolean; totalPages?: number }) {
  const starts: number[] = [];
  const calls: string[] = [];
  const t0 = Date.now();
  const later = <T>(name: string, v: T) => { starts.push(Date.now() - t0); calls.push(name); return new Promise<T>((r) => setTimeout(() => r(v), LAT)); };
  const total = o.totalPages ?? 40;
  const pg = (p: number, base: number) => ({ page: p, totalPages: total, totalResults: total * 20, results: p > total ? [] : Array.from({ length: 20 }, (_, i) => ({ id: base + p * 100 + i, mediaType: 'movie', title: `${words} ${p}-${i}`, overview: '', posterPath: '/p.jpg', voteCount: 500, popularity: 40 - p })) });
  const cs = {
    search: (_q: string, _u: unknown, p = 1) => later(`search:${p}`, pg(p, 0)),
    searchKeyword: (q: string) => later('kw', { page: 1, totalPages: 1, totalResults: 1, results: o.keyword ? [{ id: 9, name: q }] : [] }),
    searchCompany: () => later('co', { page: 1, totalPages: 1, totalResults: 0, results: [] }),
    discoverMovies: (p: { page: number; sortBy: string }) => later(`dm:${p.sortBy}:${p.page}`, pg(p.page, p.sortBy.startsWith('vote') ? 300000 : 100000)),
    discoverTv: (p: { page: number; sortBy: string }) => later(`dt:${p.sortBy}:${p.page}`, pg(p.page, p.sortBy.startsWith('vote') ? 400000 : 200000)),
  };
  const ports: SearchPorts = {
    jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
    cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
    tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
    mapSeerr: async (rs) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || '', r.popularity ?? 0)),
    kidsSafe: async (_s, x) => x,
    cacheDir: '/tmp/evsiu-search-rounds-test',
  };
  // a round: calls started together (within a third of one answer's time)
  const rounds = () => { const xs = [...starts].sort((a, b) => a - b); let n = 0; let at = -Infinity; for (const x of xs) if (x - at > LAT / 3) { n++; at = x; } return n; };
  return { svc: new SearchService(ports), rounds, calls };
}
const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };

describe('a fresh search waits for two upstream rounds at most', () => {
  for (const pageSize of [60, 120]) {
    it(`plain words, ${pageSize} a page: the first page beside the lookups, then the rest together`, async () => {
      const r = rig('office', { keyword: false });
      const pg = await r.svc.search(sess, { q: 'office', pageSize });
      expect(pg.items.length).toBe(pageSize);
      expect(r.rounds()).toBeLessThanOrEqual(2);
    });
    it(`a keyword's catalogue too, ${pageSize} a page`, async () => {
      const r = rig('batman', { keyword: true });
      const pg = await r.svc.search(sess, { q: 'batman', pageSize });
      expect(pg.items.length).toBe(pageSize);
      expect(r.rounds()).toBeLessThanOrEqual(2);
    });
  }
  it('a short list is never asked for pages past its end', async () => {
    const r = rig('rare words', { keyword: false, totalPages: 2 });
    await r.svc.search(sess, { q: 'rare words', pageSize: 120 });
    expect(r.calls.filter((c) => c.startsWith('search:')).sort()).toEqual(['search:1', 'search:2']);
  });
});

describe('the lookups and catalogue lists come from TMDB itself when the token is set', () => {
  it('maps Seerr discover parameters to TMDB names, and keeps a list with an unknown one on Seerr', async () => {
    const { tmdbDiscoverParams } = await import('../../server/src/catalog/search-service');
    expect(tmdbDiscoverParams('movie', { keywords: '9715', sortBy: 'popularity.desc', studio: 2, page: 3 })).toEqual({ with_keywords: '9715', sort_by: 'popularity.desc', with_companies: 2, page: 3 });
    expect(tmdbDiscoverParams('tv', { network: 49, firstAirDateLte: '2026-12-10', watchProviders: '8|9', watchRegion: 'US', page: 1 })).toEqual({ with_networks: 49, 'first_air_date.lte': '2026-12-10', with_watch_providers: '8|9', watch_region: 'US', page: 1 });
    expect(tmdbDiscoverParams('tv', { studio: 2 })).toBeNull();
    expect(tmdbDiscoverParams('movie', { certificationLte: 'PG', certificationCountry: 'US', certificationMode: 'range' })).toEqual({ 'certification.lte': 'PG', certification_country: 'US' });
    expect(tmdbDiscoverParams('movie', { voteCountLte: 3 })).toBeNull();
  });
  it('a keyword word reads its keyword and lists from TMDB, the words themselves from Seerr (TMDB when Seerr fails)', async () => {
    const seen: string[] = [];
    const pg = (p: number, base: number) => ({ page: p, totalPages: 3, totalResults: 60, results: Array.from({ length: 20 }, (_, i) => ({ id: base + p * 100 + i, mediaType: 'movie', title: `batman ${p}-${i}`, overview: '', posterPath: '/p.jpg', voteCount: 500, popularity: 40 - p })) });
    let seerrDown = false;
    const cs = {
      search: async (_q: string, _u: unknown, p = 1) => {
        if (seerrDown) throw new Error('Seerr GET /search → 503');
        return (seen.push('seerr:search'), pg(p, 0));
      },
      searchKeyword: async () => (seen.push('seerr:keyword'), { page: 1, totalPages: 1, totalResults: 1, results: [{ id: 9, name: 'batman' }] }),
      searchCompany: async () => (seen.push('seerr:company'), { page: 1, totalPages: 1, totalResults: 0, results: [] }),
      discoverMovies: async (p: { page: number }) => (seen.push('seerr:discover'), pg(p.page, 100000)),
      discoverTv: async (p: { page: number }) => (seen.push('seerr:discover'), pg(p.page, 200000)),
    };
    const tm = {
      search: async (_m: string, _q: string, p = 1) => (seen.push('tmdb:search'), pg(p, 0)),
      searchKeyword: async () => (seen.push('tmdb:keyword'), { page: 1, totalPages: 1, totalResults: 1, results: [{ id: 9, name: 'batman' }] }),
      searchCompany: async () => (seen.push('tmdb:company'), { page: 1, totalPages: 1, totalResults: 0, results: [] }),
      discover: async (media: 'movie' | 'tv', p: Record<string, unknown>, page: number) => (seen.push(`tmdb:discover:${p.with_keywords}`), pg(page, media === 'movie' ? 300000 : 400000)),
    };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdb: () => tm as unknown as ReturnType<NonNullable<SearchPorts['tmdb']>>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || '', r.popularity ?? 0)),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-rounds-test-2',
    };
    const pgOut = await new SearchService(ports).search(sess, { q: 'batman', pageSize: 60, exact: true });
    expect(pgOut.items.length).toBeGreaterThan(0);
    expect(seen).toContain('seerr:search');
    expect(seen).toContain('tmdb:keyword');
    expect(seen.some((x) => x.startsWith('tmdb:discover:9'))).toBe(true);
    expect(seen.filter((x) => x === 'seerr:keyword' || x === 'seerr:company' || x === 'seerr:discover')).toEqual([]);
    // Seerr failing: TMDB answers the words
    seerrDown = true;
    seen.length = 0;
    const again = await new SearchService(ports).search(sess, { q: 'batman returns', pageSize: 60, exact: true });
    expect(again.items.length).toBeGreaterThan(0);
    expect(seen).toContain('tmdb:search');
  });
});
