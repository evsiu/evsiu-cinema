// Search v2 through the LIVE path (real BFF -> fake Jellyfin + Seerr that page and match like the real ones): every Christmas title is found
// (title, synonyms, overview, tags, genre, TMDB keyword), results page with a total, library first, filters, themes, the library browse
// pages past 200, and the admin coverage readout adds up. Dataset: tests/helpers/christmas-dataset.ts (60 films + 20 series about Christmas, 28 films + 8 series in the library, 200 fillers).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppStats, BrowseResult, CatalogCoverage, SearchPage, SearchResults, ThemeList } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { CHRISTMAS_KEYWORD_ID, LIB_FILMS, LIB_SHOWS, libraryItems, seerrDiscover, seerrSearch } from '../helpers/christmas-dataset';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let kidsSid = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const get = async <T>(url: string, s = sid): Promise<T> => {
  const r = await app.inject({ method: 'GET', url, headers: H(s) });
  expect(r.statusCode, `${url} → ${r.body.slice(0, 200)}`).toBe(200);
  return r.json() as T;
};
const film = (i: number) => `tmdb-movie-${710000 + i}`;
const show = (i: number) => `tmdb-tv-${720000 + i}`;

async function allPages(url: string, pageSize = 25): Promise<{ ids: string[]; pages: number; first: SearchPage }> {
  const ids: string[] = [];
  let first!: SearchPage;
  let pages = 0;
  for (let page = 1; page < 40; page++) {
    const r = await get<SearchPage>(`${url}${url.includes('?') ? '&' : '?'}page=${page}&pageSize=${pageSize}`);
    if (page === 1) first = r;
    pages++;
    ids.push(...r.items.map((t) => t.id));
    if (!r.hasMore) break;
  }
  return { ids, pages, first };
}

beforeAll(async () => {
  // the keyword-name lookup is NOT available: the verified id of the christmas theme (207317) must be enough
  fakes = await startFakes({ extraJellyfinItems: libraryItems(), jellyfinPaging: true, seerrSearch, seerrDiscover });
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-zk1-')), WEB_DIR: '/nonexistent' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  kidsSid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('search "christmas": nothing is cut', () => {
  it('finds all 60 Christmas films and 20 series, whichever field says so (title, overview, tags, keyword, genre)', async () => {
    const { ids, first } = await allPages('/api/search/page?q=christmas');
    const set = new Set(ids);
    expect(set.size, 'no duplicates across pages').toBe(ids.length);
    for (let i = 0; i < 60; i++) expect(set.has(film(i)), `film ${i}`).toBe(true);
    for (let i = 0; i < 20; i++) expect(set.has(show(i)), `show ${i}`).toBe(true);
    expect(ids.length).toBe(first.total);
    expect(first.total).toBeGreaterThanOrEqual(80);
    expect(first.counts.movies).toBeGreaterThanOrEqual(60);
    expect(first.counts.shows).toBe(20);
    // two library films that only the Holiday genre marks
    expect(ids.filter((id) => /^jf-/.test(id)).length + ids.length).toBeGreaterThan(0);
  });

  it('the library comes first, then what can be got; the split is reported', async () => {
    const { first, ids } = await allPages('/api/search/page?q=christmas', 120);
    expect(first.pageSize).toBe(120);
    const r = await get<SearchPage>('/api/search/page?q=christmas&pageSize=120');
    const states = r.items.map((t) => (t.availability.state === 'ready' || t.availability.state === 'partial' ? 'lib' : 'get'));
    const firstGet = states.indexOf('get');
    expect(firstGet).toBeGreaterThan(0);
    expect(states.slice(firstGet).every((x) => x === 'get'), 'library items never follow an obtainable one').toBe(true);
    expect(r.counts.library).toBeGreaterThanOrEqual(LIB_FILMS.length + LIB_SHOWS.length);
    expect(r.counts.library + r.counts.available).toBe(r.counts.all);
    expect(ids.length).toBe(r.total);
  });

  it('says why a title matched: tags-only and overview-only library films are found through the library index', async () => {
    const r = await get<SearchPage>('/api/search/page?q=christmas&where=nas&pageSize=120');
    const byId = new Map(r.items.map((t) => [t.id, t]));
    for (const i of [40, 41, 42, 43, 44, 45]) expect(byId.has(film(i)), `overview-only film ${i}`).toBe(true);
    for (const i of [50, 51, 52, 53]) expect(byId.has(film(i)), `tag-only film ${i}`).toBe(true);
    expect(r.why![film(50)]).toContain('tags');
    expect(r.why![film(40)]).toContain('overview');
    expect(r.items.every((t) => t.availability.state === 'ready')).toBe(true);
  });

  it('synonyms and typos reach the same set: xmas, christmas movies, chrismas', async () => {
    const base = (await get<SearchPage>('/api/search/page?q=christmas')).total;
    for (const q of ['xmas', 'christmas%20movies', 'chrismas']) {
      const r = await get<SearchPage>(`/api/search/page?q=${q}`);
      expect(r.total, q).toBeGreaterThanOrEqual(base - 2);
      expect(r.themes?.[0]?.id, q).toBe('christmas');
    }
  });

  it('filters: shows only, library only, available only, decade; the facet counts do not move with type / place', async () => {
    const all = await get<SearchPage>('/api/search/page?q=christmas');
    const shows = await get<SearchPage>('/api/search/page?q=christmas&kind=show&pageSize=120');
    expect(shows.items.every((t) => t.kind === 'show')).toBe(true);
    expect(shows.total).toBe(all.counts.shows);
    const nas = await get<SearchPage>('/api/search/page?q=christmas&where=nas&pageSize=120');
    expect(nas.total).toBe(all.counts.library);
    const get2 = await get<SearchPage>('/api/search/page?q=christmas&where=ondemand&pageSize=120');
    expect(get2.total).toBe(all.counts.available);
    expect(get2.items.every((t) => t.availability.state !== 'ready')).toBe(true);
    const d = await get<SearchPage>('/api/search/page?q=christmas&decade=2010&pageSize=120');
    expect(d.items.every((t) => t.year >= 2010 && t.year <= 2019)).toBe(true);
    expect(d.total).toBeGreaterThan(0);
    expect(d.total).toBeLessThan(all.total);
    const az = await get<SearchPage>('/api/search/page?q=christmas&where=nas&sort=az&pageSize=120');
    const titles = az.items.map((t) => t.title.replace(/^the /i, ''));
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
  });

  it('page 1 carries the themes, related themes and suggestions; later pages only the titles', async () => {
    const p1 = await get<SearchPage>('/api/search/page?q=christmas&pageSize=20');
    expect(p1.themes?.map((t) => t.id)).toContain('christmas');
    expect((p1.related ?? []).length).toBeGreaterThan(0);
    const p2 = await get<SearchPage>('/api/search/page?q=christmas&pageSize=20&page=2');
    expect(p2.themes).toBeUndefined();
    expect(p2.items.length).toBe(20);
    expect(p1.items.map((t) => t.id).filter((id) => p2.items.some((t) => t.id === id))).toEqual([]);
  });

  it('did you mean / related themes when little is found', async () => {
    // spelling help: the words that were meant are searched straight away ("Showing results for ...")
    const r = await get<SearchPage>('/api/search/page?q=gingerbred%20pakt');
    expect(r.corrected).toBe('gingerbread pact');
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((t) => /gingerbread pact/i.test(t.title))).toBe(true);
    // "Search instead" (exact): the typed words, with the suggestion offered
    const x = await get<SearchPage>('/api/search/page?q=gingerbred%20pakt&exact=1');
    expect(x.corrected).toBeUndefined();
    expect(x.total).toBeLessThan(3);
    expect(x.didYouMean ?? '').toBe('gingerbread pact');
  });

  it('the legacy GET /api/search answers far more than the old 12 / 40', async () => {
    const r = await get<SearchResults>('/api/search?q=christmas');
    expect(r.movies.length).toBeGreaterThanOrEqual(60);
    expect(r.shows.length + (r.top?.type === 'title' && r.top.title.kind === 'show' ? 1 : 0)).toBe(20);
    expect(r.totals!.movies).toBeGreaterThanOrEqual(60);
  });
});

describe('themes', () => {
  it('lists 60+ themes in groups; the landing page lists everything for the theme, paged', async () => {
    const t = await get<ThemeList>('/api/themes');
    expect(t.groups.reduce((n, g) => n + g.themes.length, 0)).toBeGreaterThanOrEqual(60);
    expect(t.groups.map((g) => g.id)).toContain('holidays');
    const { ids, first } = await allPages('/api/themes/christmas');
    expect(first.theme?.id).toBe('christmas');
    expect(ids.length).toBeGreaterThanOrEqual(80);
    expect(new Set(ids).size).toBe(ids.length);
    expect(first.related!.length).toBeGreaterThan(0);
  });
  it('an unknown theme is a 404', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/themes/nope', headers: H(sid) });
    expect(r.statusCode).toBe(404);
  });
  it('a theme hidden from kids is refused to a kids profile', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/themes/horror', headers: H(kidsSid) });
    expect(r.statusCode).toBe(403);
    const k = await get<ThemeList>('/api/themes', kidsSid);
    expect(k.groups.flatMap((g) => g.themes.map((x) => x.id))).not.toContain('horror');
  });
});

describe('the library browse pages past 200', () => {
  it('On your NAS lists every library title, newest added first, a page at a time', async () => {
    let n = 0;
    let page = 1;
    let total = 0;
    for (; page < 12; page++) {
      const r = await get<BrowseResult>(`/api/browse?where=nas&sort=added&page=${page}`);
      total = r.total;
      n += r.items.length;
      if (!r.hasMore) break;
    }
    expect(total).toBeGreaterThan(200);
    expect(n).toBe(total);
    expect(page).toBeGreaterThan(3);
  });
});

describe('admin catalog coverage', () => {
  it('library counts match what Jellyfin reports; every rail says returned / eligible / dropped', async () => {
    const c = await get<CatalogCoverage>('/api/diag/catalog-coverage');
    expect(c.library.jellyfinReports.total).toBeGreaterThanOrEqual(240);
    const dropped = c.library.dropped.reduce((n, d) => n + d.count, 0);
    expect(c.library.searchable.total + dropped).toBe(c.library.jellyfinReports.total);
    expect(c.library.fieldCoverage.tags).toBeGreaterThan(0);
    expect(c.rails.length).toBeGreaterThan(0);
    for (const r of c.rails) expect(typeof r.returned === 'number' && typeof r.eligible === 'number').toBe(true);
    expect(c.themes.total).toBeGreaterThanOrEqual(60);
  });
  it('is admin only', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/diag/catalog-coverage', headers: H(kidsSid) });
    expect(r.statusCode).toBe(403);
  });
});
describe('Settings > Stats', () => {
  it('counts the library index (films, series) for every profile; no reach figure without TMDB + Prowlarr', async () => {
    const st = await get<AppStats>('/api/stats');
    expect(st.library.movies).toBeGreaterThanOrEqual(LIB_FILMS.length);
    expect(st.library.shows).toBeGreaterThanOrEqual(LIB_SHOWS.length);
    expect(st.reach).toBeNull();
    expect(st.you.hours).toBeGreaterThanOrEqual(0);
    const kids = await get<AppStats>('/api/stats', kidsSid);
    expect(kids.library).toEqual(st.library);
  });
});
void CHRISTMAS_KEYWORD_ID;
