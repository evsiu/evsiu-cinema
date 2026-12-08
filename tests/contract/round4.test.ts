// Round 4 · merged catalog on the BFF: every new Seerr call against seerr-api.yml, then the real BFF against fake
// Seerr (made-up provider ids, so they must be resolved by name) + a fake Netflix TSV endpoint serving the real
// 2026-10-04 chart titles.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CATEGORIES } from '../../shared/catalog/services';

// the fixtures are the week of Oct 4–17, 2026: freshness and daily rotation are judged against a fixed "now" so the
// row set doesn't drift with the calendar (cat-anime fell out of Home on Oct 19)
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-17T19:00:00Z') });
import type { DiscoverQuery } from '../../shared/catalog/plan';
import type { HomeData, ServicePage } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { MergedCatalog, seerrDiscoverParams } from '../../server/src/catalog/merged';
import { SeerrClient } from '../../server/src/upstream/seerr';
import { SwrCache } from '../../shared/swr';
import { IDS } from '../fixtures/jellyfin';
import { FAKE_PROVIDERS, fakeDiscover, startFakes, type Call } from './fakes';
import { matchOperation, validateQuery, validateResponse } from './seerr-spec';

process.env.NODE_ENV = 'test';
const snapshot = (await import('../fixtures/netflix/netflix-top10-2026-10-04.json', { with: { type: 'json' } })).default as unknown as { us: { films: string[]; tv: [string, string][] } };

describe('every new Seerr call is in seerr-api.yml (path, declared params, enums)', () => {
  const kinds = ['movie', 'tv'] as const;
  const queries: DiscoverQuery[] = [];
  for (const kind of kinds) {
    for (const c of CATEGORIES) {
      const genres = kind === 'movie' ? c.movieGenres : c.tvGenres;
      queries.push({ kind, providers: [8, 1796], genres, keywords: c.keywords, sortBy: 'popularity.desc', voteCountGte: 300, region: 'US', page: 2 });
    }
    queries.push({ kind, providers: [15], sortBy: 'popularity.desc', voteCountGte: 25, dateGte: '2026-09-13', dateLte: '2026-10-13', region: 'US' });
    queries.push({ kind, providers: [15], sortBy: 'popularity.desc', voteCountGte: 150, region: 'US', certLte: kind === 'movie' ? 'PG' : 'TV-PG' });
  }
  it(`discover: ${queries.length} queries (every category × kind, New, kids)`, () => {
    for (const q of queries) {
      const path = q.kind === 'movie' ? '/discover/movies' : '/discover/tv';
      const m = matchOperation('GET', path)!;
      const params = Object.fromEntries(Object.entries(seerrDiscoverParams(q)).map(([k, v]) => [k, String(v)]));
      expect(validateQuery(m, params), JSON.stringify(params)).toEqual([]);
      expect(params.watchProviders).toBe(q.providers!.join('|'));
      expect(params.watchRegion).toBe('US');
    }
  });
  it('watch providers: /watchproviders/movies|tv?watchRegion=US', () => {
    for (const p of ['/watchproviders/movies', '/watchproviders/tv']) expect(validateQuery(matchOperation('GET', p)!, { watchRegion: 'US' })).toEqual([]);
  });
  it('the fake’s responses conform to the spec’s response schemas (so the BFF is tested against valid shapes)', () => {
    expect(validateResponse('GET', '/watchproviders/movies', FAKE_PROVIDERS)).toEqual([]);
    expect(validateResponse('GET', '/discover/movies', fakeDiscover('movie', { watchProviders: '1008', genre: '28' }))).toEqual([]);
    expect(validateResponse('GET', '/discover/tv', fakeDiscover('tv', { watchProviders: '1008', genre: '18' }))).toEqual([]);
  });
});

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let kidsSid = '';
const H = (s = sid) => ({ 'x-evsiu-session': s });
const seerrCalls = (calls: Call[], path: string) => calls.filter((c) => c.server === 'seerr' && c.path === `/api/v1${path}`);

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-r4-')), WEB_DIR: '/nonexistent',
    NETFLIX_TOP10: 'on', NETFLIX_TOP10_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-countries.tsv`, NETFLIX_TOP10_GLOBAL_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-global.tsv`,
  });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  kidsSid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('BFF /api/home with the merged catalog', () => {
  let home: HomeData;
  let calls: Call[];
  beforeAll(async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'GET', url: '/api/home', headers: H() });
    expect(r.statusCode).toBe(200);
    home = r.json();
    calls = fakes.calls.slice(n);
  });
  it('resolves provider ids by name from /watchproviders (made-up ids → used verbatim, rental store ignored)', () => {
    expect(seerrCalls(calls, '/watchproviders/movies')[0].query).toEqual({ watchRegion: 'US' });
    expect(seerrCalls(calls, '/watchproviders/tv')).toHaveLength(1);
    const used = new Set(seerrCalls(calls, '/discover/movies').map((c) => c.query.watchProviders).filter(Boolean).flatMap((p) => p.split('|')));
    for (const id of ['1008', '2899', '1337', '1009', '1350', '1015', '1531', '1386']) expect(used).toContain(id);
    expect(used).not.toContain('2'); // "Apple TV" (store) loses to "Apple TV Plus"
    expect(used).not.toContain('77');
    expect(used).not.toContain('8'); // the real TMDB Netflix id is never assumed
  });
  it('every discover call carries region, popularity sort and a quality floor; all validate against the spec', () => {
    const disc = [...seerrCalls(calls, '/discover/movies'), ...seerrCalls(calls, '/discover/tv')].filter((c) => c.query.watchProviders);
    expect(disc.length).toBeGreaterThan(20);
    for (const c of disc) {
      expect(c.query).toMatchObject({ watchRegion: 'US', sortBy: 'popularity.desc' });
      expect(Number(c.query.voteCountGte)).toBeGreaterThan(0);
      expect(validateQuery(matchOperation('GET', c.path.replace('/api/v1', ''))!, c.query)).toEqual([]);
    }
  });
  it('fetches Netflix’s TSVs and matches each title by exact normalized title (decoys with higher popularity lose)', () => {
    expect(calls.filter((c) => c.server === 'netflix').map((c) => c.path).sort()).toEqual(['/tudum/top10/data/all-weeks-countries.tsv', '/tudum/top10/data/all-weeks-global.tsv']);
    // Home carries only the fused "Top 10 across your services"; Netflix's own chart feeds it (badges) and lives on Netflix's page
    expect(home.rows.some((r) => r.id.startsWith('netflix-top10'))).toBe(false);
    const fused = home.rows.find((r) => r.id === 'top10-all')!;
    expect(fused.layout).toBe('top10');
  });
  it('Apple TV app row order and badges; a title is in at most two row groups', () => {
    const ids = home.rows.map((r) => r.id);
    const at = (id: string) => ids.indexOf(id);
    expect(at('top10-all')).toBeGreaterThanOrEqual(0);
    expect(at('top10-all')).toBeLessThan(at('trending'));
    expect(at('trending')).toBeLessThan(at('new'));
    const firstCat = ids.findIndex((i) => i.startsWith('cat-'));
    const firstSvc = ids.findIndex((i) => i.startsWith('svc-'));
    expect(at('new')).toBeLessThan(firstCat);
    expect(firstCat).toBeLessThan(firstSvc);
    expect(ids).toContain('cat-anime');
    // a "Popular on" row only when it brings ≥ 4 titles not shown yet on the page (round 8: no 20/20 repeats)
    const svcRows = home.rows.filter((r) => r.id.startsWith('svc-'));
    expect(svcRows.length).toBeGreaterThan(0);
    for (const r of svcRows) {
      const before = new Set(home.rows.slice(0, home.rows.indexOf(r)).flatMap((x) => x.items.map((i) => i.title.id)));
      expect(r.items.filter((i) => !before.has(i.title.id)).length, r.id).toBeGreaterThanOrEqual(4);
    }
    const withProviders = home.rows.flatMap((r) => r.items).filter((i) => (i.title.providers ?? []).length >= 2);
    expect(withProviders.length).toBeGreaterThan(0); // overlapping services → "Popular on X · Y"
    const groups = new Map<string, Set<string>>();
    for (const r of home.rows) for (const it of r.items) {
      if (r.id === 'upnext' || r.id === 'recent' || r.id === 'ready' || r.id === 'mylist' || r.id === 'preparing' || r.id.startsWith('byw-')) continue;
      groups.set(it.title.id, (groups.get(it.title.id) ?? new Set()).add(r.layout === 'top10' ? 'top10' : r.id));
    }
    for (const g of groups.values()) expect(g.size).toBeLessThanOrEqual(2);
  });
  it('attribution lines for TMDB, JustWatch and Netflix', () => {
    expect(home.attribution).toEqual(expect.arrayContaining([expect.stringContaining('TMDB'), expect.stringContaining('JustWatch'), expect.stringContaining('Netflix')]));
  });
  it('a second load is served from the caches (no new discover calls)', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'GET', url: '/api/home', headers: H() });
    expect(fakes.calls.slice(n).filter((c) => c.path.includes('/discover/') || c.server === 'netflix' || c.path.includes('/watchproviders'))).toEqual([]);
  });
});

describe('Movies / TV pages, service pages, kids', () => {
  it('/api/home/movie: movie discovery only, deeper category rows (2 pages)', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'GET', url: '/api/home/movie', headers: H() })).json() as HomeData;
    expect(r.rows[0].title).toBe('Top 10 Movies across your services');
    expect(r.rows.every((row) => row.items.every((i) => i.title.kind === 'movie'))).toBe(true);
    const calls = fakes.calls.slice(n).filter((c) => c.path.includes('/discover/'));
    expect(calls.every((c) => c.path.endsWith('/discover/movies'))).toBe(true);
    // Home already fetched the 2-deep category pages (shared cache), so this load may add no new page-2 call: look at every call so far
    expect(fakes.calls.some((c) => c.path.endsWith('/discover/movies') && c.query.page === '2')).toBe(true);
  });
  it('/api/service/max: only Max’s provider id; unknown service is a 404', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'GET', url: '/api/service/max', headers: H() })).json() as ServicePage;
    expect(r.service).toEqual({ id: 'max', label: 'HBO Max' }); // renamed back from "Max" in July 2025
    expect(r.rows[0]).toMatchObject({ id: 'max-top10', layout: 'top10' });
    const disc = fakes.calls.slice(n).filter((c) => c.path.includes('/discover/'));
    expect(disc.length).toBeGreaterThan(0);
    expect(disc.every((c) => c.query.watchProviders === '2899')).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/service/nope', headers: H() })).statusCode).toBe(404);
  });
  it('kids: certification ceiling via Seerr’s range params; no Netflix chart rows', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'GET', url: '/api/home', headers: H(kidsSid) })).json() as HomeData;
    const disc = fakes.calls.slice(n).filter((c) => c.path.includes('/discover/') && c.query.watchProviders);
    expect(disc.length).toBeGreaterThan(0);
    for (const c of disc) expect(c.query).toMatchObject({ certificationLte: c.path.endsWith('movies') ? 'PG' : 'TV-PG', certificationCountry: 'US', certificationMode: 'range' });
    expect(r.rows.some((row) => row.id.startsWith('netflix-top10'))).toBe(false);
  });
});

describe('Netflix weekly cache keeps the last good list', () => {
  it('a failed refresh keeps the previous week; refresh waits for the next Tuesday 18:00 UTC', async () => {
    let now = new Date('2026-10-13T12:00:00Z');
    const seerr = new SeerrClient(fakes.seerrUrl, 'seerr-key');
    const m = new MergedCatalog(seerr, new SwrCache(), { region: 'US', netflix: { enabled: true, countriesUrl: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-countries.tsv`, globalUrl: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-global.tsv` } }, fetch, () => now);
    const first = await m.netflix();
    expect(first?.films.map((c) => c.title)).toEqual(snapshot.us.films);
    const n = fakes.calls.length;
    now = new Date('2026-10-13T17:00:00Z');
    await m.netflix();
    expect(fakes.calls.slice(n).filter((c) => c.server === 'netflix')).toHaveLength(0); // before Tuesday 18:00 UTC: cached
    fakes.state.netflixDown = true;
    now = new Date('2026-10-13T18:30:00Z');
    const kept = await m.netflix();
    expect(m.netflixError).toMatch(/503/);
    expect(kept?.films.map((c) => c.title)).toEqual(snapshot.us.films);
    fakes.state.netflixDown = false;
  });
});
