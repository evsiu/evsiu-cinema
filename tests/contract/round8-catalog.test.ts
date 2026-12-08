// Round 8 · catalog correctness through the LIVE path (real BFF → fake Seerr/Jellyfin), not MockSource:
//  · kids: a title needs a KNOWN US certification within the ceiling, looked up from Seerr's movie / TV detail
//    (release_dates / content_ratings) and cached 30 days; trending and the official charts are never trusted for
//    kids; adult animation / anime / unrated titles never reach a Kids profile — Home, Movies, TV, service pages,
//    genre pages, Browse and Search;
//  · Browse pages through Seerr's discover (hasMore / page n), genre rows link to "See all";
//  · the Netflix service page shows the official films and shows charts separately, with their published numbers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowseResult, HomeData, Row, SearchResults, ServicePage, TitleSummary } from '../../shared/types';
import { certLevel } from '../../shared/filters';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { usCertification } from '../../server/src/catalog/merged';
import { IDS } from '../fixtures/jellyfin';
import { CERT_FIXTURES, startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let kidsSid = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const get = async <T>(url: string, s: string): Promise<T> => {
  const r = await app.inject({ method: 'GET', url, headers: H(s) });
  expect(r.statusCode, `${url} → ${r.body.slice(0, 200)}`).toBe(200);
  return r.json() as T;
};
const fixtureId = (c: (typeof CERT_FIXTURES)[number]) => `tmdb-${c.kind === 'movie' ? 'movie' : 'tv'}-${c.id}`;
const titlesOf = (rows: Row[]) => rows.flatMap((r) => r.items.map((i) => i.title));

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-r8a-')), WEB_DIR: '/nonexistent',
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

describe('US certification from Seerr details', () => {
  it('movie: the first non-empty US release certification; TV: the US content rating; none → ""', () => {
    expect(usCertification('movie', { releases: { results: [{ iso_3166_1: 'GB', release_dates: [{ certification: '15' }] }, { iso_3166_1: 'US', release_dates: [{ certification: '' }, { certification: 'PG-13' }] }] } })).toBe('PG-13');
    expect(usCertification('movie', { releases: { results: [{ iso_3166_1: 'GB', release_dates: [{ certification: '15' }] }] } })).toBe('');
    expect(usCertification('tv', { contentRatings: { results: [{ iso_3166_1: 'DE', rating: '12' }, { iso_3166_1: 'US', rating: 'TV-MA' }] } })).toBe('TV-MA');
    expect(usCertification('tv', {})).toBe('');
  });
});

describe('kids (ceiling PG / TV-PG) through the live BFF', () => {
  const unsafe = CERT_FIXTURES.filter((c) => !c.cert || certLevel(c.cert) > certLevel('PG'));
  const safe = CERT_FIXTURES.filter((c) => c.cert && certLevel(c.cert) <= certLevel('PG'));
  const expectKidsSafe = (ts: TitleSummary[], where: string) => {
    for (const t of ts) {
      expect(t.cert, `${where}: ${t.title} has no certification`).toBeTruthy();
      expect(certLevel(t.cert), `${where}: ${t.title} is ${t.cert}`).toBeLessThanOrEqual(certLevel('PG'));
    }
    const ids = new Set(ts.map((t) => t.id));
    for (const c of unsafe) expect(ids.has(fixtureId(c)), `${where}: ${c.title} leaked`).toBe(false);
  };

  it('the adult profile DOES see the adult-animation fixtures (they really are in the upstream lists)', async () => {
    const home = await get<HomeData>('/api/home', sid);
    const ids = new Set(titlesOf(home.rows).map((t) => t.id));
    expect(unsafe.some((c) => ids.has(fixtureId(c)))).toBe(true);
  });
  it('Home: no uncertified or over-ceiling title; certified kids titles are shown (looked up from Seerr details)', async () => {
    const n = fakes.calls.length;
    const home = await get<HomeData>('/api/home', kidsSid);
    expectKidsSafe([...titlesOf(home.rows), ...home.hero], 'home');
    const ids = new Set(titlesOf(home.rows).map((t) => t.id));
    expect(safe.filter((c) => ids.has(fixtureId(c))).length).toBeGreaterThan(0);
    // the lookups went to Seerr's detail endpoints
    const details = fakes.calls.slice(n).filter((c) => c.server === 'seerr' && /^\/api\/v1\/(movie|tv)\/\d+$/.test(c.path));
    expect(details.some((c) => c.path === '/api/v1/tv/990001')).toBe(true);
    // never the Netflix chart or "Trending" rows for kids
    expect(home.rows.some((r) => r.id.startsWith('netflix-top10') || r.id === 'trending')).toBe(false);
  });
  it('certifications are cached (30 days): a second kids Home makes no new detail lookups', async () => {
    const n = fakes.calls.length;
    await get<HomeData>('/api/home', kidsSid);
    expect(fakes.calls.slice(n).filter((c) => c.server === 'seerr' && /^\/api\/v1\/(movie|tv)\/9900\d\d$/.test(c.path))).toEqual([]);
  });
  it('Movies, TV Shows, the Netflix service page, genre pages, Browse and Search are filtered the same way', async () => {
    const movies = await get<HomeData>('/api/home/movie', kidsSid);
    expectKidsSafe(titlesOf(movies.rows), 'movies');
    const tv = await get<HomeData>('/api/home/show', kidsSid);
    expectKidsSafe(titlesOf(tv.rows), 'tv');
    const svc = await get<ServicePage>('/api/service/netflix', kidsSid);
    expectKidsSafe(titlesOf(svc.rows), 'service');
    expect(svc.rows.some((r) => /top10-(movie|tv)$/.test(r.id))).toBe(false); // no official chart for kids
    for (const g of ['animation', 'family', 'comedy']) {
      const gp = await get<{ rows: Row[] }>(`/api/genre/${g}`, kidsSid);
      expectKidsSafe(titlesOf(gp.rows), `genre ${g}`);
    }
    const n = fakes.calls.length;
    const b = await get<BrowseResult>('/api/browse?genre=animation&decade=2020', kidsSid);
    expectKidsSafe(b.items, 'browse');
    // Browse asks TMDB for the ceiling upstream too
    const disc = fakes.calls.slice(n).filter((c) => c.path.startsWith('/api/v1/discover/'));
    expect(disc.length).toBeGreaterThan(0);
    for (const c of disc) expect(c.query).toMatchObject({ certificationLte: c.path.endsWith('movies') ? 'PG' : 'TV-PG', certificationCountry: 'US', certificationMode: 'range' });
    const s = await get<SearchResults>(`/api/search?q=${encodeURIComponent('Adult Animated')}`, kidsSid);
    expectKidsSafe([...s.movies, ...s.shows, ...(s.top?.type === 'title' ? [s.top.title] : [])], 'search');
  });
  it('a title page for an over-ceiling title is refused for kids', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/title/show/tmdb-tv-990001', headers: H(kidsSid) });
    expect(r.statusCode).toBe(403);
  });
  it('a higher ceiling (KIDS_MAX_CERT=PG-13) shows TV-14 but still never a title without a US certification', async () => {
    // the audit's leak: with a PG-13 ceiling an unknown certification counted as "PG-13" and unrated anime got through
    const cfg = loadConfig({
      MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', KIDS_MAX_CERT: 'PG-13',
      TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-r8b-')), WEB_DIR: '/nonexistent', NETFLIX_TOP10: 'off',
    });
    const { app: app13 } = await buildApp(cfg);
    await app13.ready();
    try {
      const lr = (await app13.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json();
      expect(lr.profile.maxCert).toBe('PG-13');
      const r = await app13.inject({ method: 'GET', url: '/api/home', headers: H(lr.session) });
      const all = titlesOf((r.json() as HomeData).rows);
      expect(all.length).toBeGreaterThan(0);
      for (const t of all) expect(t.cert, t.title).toBeTruthy();
      const ids = new Set(all.map((t) => t.id));
      for (const c of CERT_FIXTURES.filter((x) => !x.cert || certLevel(x.cert) > certLevel('PG-13'))) expect(ids.has(fixtureId(c)), c.title).toBe(false);
      const b = (await app13.inject({ method: 'GET', url: '/api/browse?genre=animation&kind=show', headers: H(lr.session) })).json() as BrowseResult;
      expect(b.items.some((t) => t.id === 'tmdb-tv-990007')).toBe(false); // unrated anime
      expect(b.items.some((t) => t.id === 'tmdb-tv-990003')).toBe(true); // TV-14 is within PG-13
    } finally {
      await app13.close();
    }
  });
});

describe('the whole catalog: Browse pages through Seerr discover', () => {
  it('one Browse page = 3 TMDB pages (60 titles per type); page 2 asks Seerr for pages 4-6; the last page ends it', async () => {
    const n = fakes.calls.length;
    const p1 = await get<BrowseResult>('/api/browse?kind=movie&genre=drama', sid);
    expect(p1).toMatchObject({ page: 1, hasMore: true });
    expect(p1.items.length).toBeGreaterThan(20);
    expect(p1.total).toBeGreaterThanOrEqual(p1.items.length);
    const upstream = (from: number) => fakes.calls.slice(from).filter((c) => c.path === '/api/v1/discover/movies').map((c) => c.query.page ?? '1').sort();
    expect(upstream(n)).toEqual(['1', '2', '3']);
    const n2 = fakes.calls.length;
    const p2 = await get<BrowseResult>('/api/browse?kind=movie&genre=drama&page=2', sid);
    // the fake catalog has 5 TMDB pages: 4 and 5 are asked, 6 is past the end and skipped
    expect(upstream(n2).filter((x) => x !== '6')).toEqual(['4', '5']);
    expect(p2).toMatchObject({ page: 2, hasMore: false });
    const calls = fakes.calls.slice(n).filter((c) => c.path === '/api/v1/discover/movies');
    expect(calls.every((c) => c.query.genre === '18')).toBe(true); // filtered upstream, not after the fact
    expect(new Set(p1.items.map((t) => t.id)).size).toBe(p1.items.length); // no title twice within a page (the client drops repeats across pages)
  });
  it('genre page rows link to See all (Browse with the genre and media type)', async () => {
    const g = await get<{ rows: Row[] }>('/api/genre/drama', sid);
    expect(g.rows.find((r) => r.id === 'g-movies')?.seeAll).toBe('/browse?genre=drama&kind=movie');
    expect(g.rows.find((r) => r.id === 'g-shows')?.seeAll).toBe('/browse?genre=drama&kind=show');
  });
});

describe('Netflix service page: official charts, split and numbered as published', () => {
  it('films and shows are separate rows labelled "Official", each item carries its chart rank', async () => {
    const svc = await get<ServicePage>('/api/service/netflix', sid);
    const films = svc.rows.find((r) => r.id === 'netflix-top10-movie');
    const shows = svc.rows.find((r) => r.id === 'netflix-top10-tv');
    expect(films?.title).toBe('Top 10 Films on Netflix');
    expect(shows?.title).toBe('Top 10 Shows on Netflix');
    expect(films?.note).toMatch(/^Official · US · week of 2026-10-04$/);
    for (const r of [films!, shows!]) {
      expect(r.items.every((i) => (r.id.endsWith('movie') ? i.title.kind === 'movie' : i.title.kind === 'show'))).toBe(true);
      expect(r.items.map((i) => i.rank)).toEqual(r.items.map((i) => i.title.official?.netflix));
      const ranks = r.items.map((i) => i.rank!);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      expect(Math.max(...ranks)).toBeLessThanOrEqual(10);
    }
    expect(svc.rows.some((r) => r.id === 'netflix-top10')).toBe(false); // no fused "official" mix
  });
  it('other services: a popularity Top 10, labelled as such', async () => {
    const svc = await get<ServicePage>('/api/service/hulu', sid);
    expect(svc.rows[0]).toMatchObject({ id: 'hulu-top10', title: 'Top 10 on Hulu', note: 'Ranked by popularity · TMDB watch providers' });
  });
});
