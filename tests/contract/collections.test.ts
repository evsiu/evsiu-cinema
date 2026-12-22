// Collections through the LIVE path (real BFF → fake Seerr): every collection source — keywords and companies
// resolved by name (/search/keyword, /search/company), sagas from a seed title's TMDB collection (/movie/{id} →
// /collection/{id}), networks from a seed series (/tv/{id}), curated titles by exact search match, genre / runtime /
// language discover recipes — builds from the Seerr fakes, and every request it makes is declared in
// contracts/seerr-api.yml (path, query params, enums, numbers). Then GET /api/collections/:id end to end: kids gating,
// out-of-season, 404, and a warm answer well under the speed budget.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Row } from '../../shared/types';
import { certLevel } from '../../shared/filters';
import { normTitle } from '../../shared/catalog/netflix';
import { normName } from '../../shared/catalog/services';
import { COLLECTIONS, parseDateOverride } from '../../shared/catalog/collections';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { CollectionsService } from '../../server/src/catalog/collections';
import { Awards } from '../../server/src/catalog/awards';
import savedAwards from '../../server/src/catalog/awards.json';
import { SeerrClient } from '../../server/src/upstream/seerr';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';
import { matchOperation, validateQuery, validateResponse } from './seerr-spec';

process.env.NODE_ENV = 'test';

/** every title / seed the registry names, with its year — the fake search answers with an exact match */
const KNOWN = new Map<string, { year: number; kind: 'movie' | 'tv' }>();
for (const c of COLLECTIONS) {
  for (const [k, t, y] of c.source.titles ?? []) KNOWN.set(normTitle(t), { year: y, kind: k === 'm' ? 'movie' : 'tv' });
  for (const s of c.source.seeds ?? []) KNOWN.set(normTitle(s.title), { year: s.year, kind: s.kind });
}
const WINNERS = new Map(savedAwards.map((f) => [f.tmdb, f]));
const idOf = (s: string) => 800000 + ([...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 90000);

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
}

/** wraps the fake Seerr: the TMDB-search / collection endpoints the base fakes don't serve, answered spec-shaped */
function collectionFetch(seen: Seen[], responses: { template: string; body: unknown }[]): typeof fetch {
  const json = (body: unknown, template: string) => {
    responses.push({ template, body });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const query = Object.fromEntries(url.searchParams);
    if (url.pathname.startsWith('/api/v1/')) seen.push({ method: init?.method ?? 'GET', path, query });
    const q = query.query ?? '';
    if (path === '/search/keyword') return json({ page: 1, totalPages: 1, totalResults: 2, results: [{ id: idOf(`kw:${q}x`), name: `${q} (2)` }, { id: idOf(`kw:${q}`), name: q }] }, '/search/keyword');
    if (path === '/search/company') return json({ page: 1, totalPages: 1, totalResults: 1, results: [{ id: idOf(`co:${q}`), name: q, logo_path: null }] }, '/search/company');
    if (path === '/search' && KNOWN.has(normTitle(q))) {
      const k = KNOWN.get(normTitle(q))!;
      const id = idOf(`t:${normTitle(q)}`);
      const base = { id, overview: 'Fixture.', posterPath: `/c${id}.jpg`, backdropPath: null, genreIds: [18], popularity: 50, voteAverage: 8, voteCount: 5000, originalLanguage: 'en' };
      const hit = k.kind === 'movie' ? { ...base, mediaType: 'movie', title: q, originalTitle: q, releaseDate: `${k.year}-06-01`, adult: false, video: false } : { ...base, mediaType: 'tv', name: q, originalName: q, firstAirDate: `${k.year}-06-01`, originCountry: ['US'] };
      return json({ page: 1, totalPages: 1, totalResults: 1, results: [hit] }, '/search');
    }
    const movie = path.match(/^\/movie\/(\d+)$/);
    const winner = movie && WINNERS.get(Number(movie[1]));
    if (winner) return json({ id: Number(movie[1]), title: winner.title, overview: '', releaseDate: `${winner.year}-06-01`, posterPath: '/w.jpg', runtime: 120, genres: [], adult: false, video: false, status: 'Released', voteAverage: 8, voteCount: 5000, popularity: 9, originalLanguage: 'en', credits: { cast: [], crew: [] } }, '/movie/{movieId}');
    if (movie && Number(movie[1]) >= 800000 && Number(movie[1]) < 890000) {
      const id = Number(movie[1]);
      return json({ id, title: 'Seed', overview: '', releaseDate: '1977-05-25', runtime: 120, genres: [], adult: false, video: false, status: 'Released', voteAverage: 8, popularity: 9, originalLanguage: 'en', collection: { id: 10 + (id % 50), name: 'Saga' }, credits: { cast: [], crew: [] } }, '/movie/{movieId}');
    }
    const tv = path.match(/^\/tv\/(\d+)$/);
    if (tv && Number(tv[1]) >= 800000 && Number(tv[1]) < 890000) {
      return json({ id: Number(tv[1]), name: 'Seed', overview: '', firstAirDate: '1999-01-10', genres: [], seasons: [], status: 'Ended', networks: [{ id: 49, name: 'HBO' }], credits: { cast: [], crew: [] } }, '/tv/{tvId}');
    }
    const col = path.match(/^\/collection\/(\d+)$/);
    if (col) {
      const parts = [1977, 1980, 1983, 1999, 2015, 2099].map((y, i) => ({ id: 880000 + Number(col[1]) * 10 + i, mediaType: 'movie', title: `Part ${i + 1}`, originalTitle: `Part ${i + 1}`, releaseDate: `${y}-05-25`, overview: '', posterPath: `/p${i}.jpg`, backdropPath: `/pb${i}.jpg`, genreIds: [12, 878], popularity: 100 - i, voteAverage: 7.5, voteCount: 9000, originalLanguage: 'en', adult: false, video: false }));
      return json({ id: Number(col[1]), name: 'Saga', overview: '', posterPath: '/s.jpg', backdropPath: '/sb.jpg', parts }, '/collection/{collectionId}');
    }
    return fetch(input as RequestInfo, init);
  }) as typeof fetch;
}

let fakes: Awaited<ReturnType<typeof startFakes>>;
const seen: Seen[] = [];
const responses: { template: string; body: unknown }[] = [];

beforeAll(async () => {
  fakes = await startFakes();
});
afterAll(async () => {
  await fakes?.close();
});

describe('collections build from the Seerr fakes', () => {
  let svc: CollectionsService;
  const at = parseDateOverride('2026-10-20', new Date());
  beforeAll(() => {
    svc = new CollectionsService(new SeerrClient(fakes.seerrUrl, 'seerr-key', collectionFetch(seen, responses)), null, 'US', () => at, new Awards(null, () => Promise.reject(new Error('offline'))));
  });
  const SOURCES: [string, string][] = [
    ['superhero', 'keyword'],
    ['halloween', 'keyword, seasonal (in its window)'],
    ['dc', 'companies (one list each)'],
    ['a24', 'company'],
    ['star-wars', 'seed → TMDB collection'],
    ['hbo-prestige', 'seed → network'],
    ['oscar-winners', 'award winners by TMDB id'],
    ['anime-essentials', 'curated titles'],
    ['westerns', 'genre'],
    ['short-sweet', 'runtime'],
    ['80s', 'release window'],
    ['hidden-gems', 'vote ceiling'],
  ];
  for (const [id, what] of SOURCES) {
    it(`${id} (${what}) → ≥ 4 titles`, async () => {
      const row = await svc.row(id);
      expect(row, id).not.toBeNull();
      expect(row!.items.length).toBeGreaterThanOrEqual(4);
      expect(new Set(row!.items.map((m) => m.key)).size).toBe(row!.items.length);
    });
  }
  it('sagas keep release order and leave unreleased parts out', async () => {
    const row = (await svc.row('star-wars'))!;
    const dates = row.items.map((m) => m.date!);
    expect(dates).toEqual([...dates].sort());
    expect(dates.some((d) => d.startsWith('2099'))).toBe(false);
  });
  it('keywords / companies resolve by exact name (not the first result)', () => {
    const kw = responses.find((r) => r.template === '/search/keyword')!.body as { results: { id: number; name: string }[] };
    expect(kw.results[0].name).toMatch(/\(2\)$/);
    const queries = seen.filter((s) => s.path.startsWith('/discover/'));
    const sup = queries.find((s) => s.query.keywords);
    expect(sup?.query.keywords).toBe(String(idOf(`kw:${'superhero'}`)));
    expect(normName('DC Studios')).toBe('dc studios');
    expect(queries.filter((s) => s.query.studio).length).toBeGreaterThanOrEqual(3);
  });
  it('a language recipe sends one query per language and keeps only matching titles', async () => {
    const row = await svc.row('nordic-noir');
    const langs = new Set(seen.filter((s) => s.path.startsWith('/discover/') && s.query.language).map((s) => s.query.language));
    for (const l of ['sv', 'da', 'no', 'is', 'fi']) expect(langs.has(l), l).toBe(true);
    for (const m of row?.items ?? []) expect(['sv', 'da', 'no', 'is', 'fi']).toContain(m.language);
  });
  it('every request is declared in seerr-api.yml, and every answer we fake validates against it', () => {
    expect(seen.length).toBeGreaterThan(20);
    const errs: string[] = [];
    for (const s of seen) {
      const m = matchOperation(s.method, s.path);
      if (!m) {
        errs.push(`undeclared ${s.method} ${s.path}`);
        continue;
      }
      errs.push(...validateQuery(m, s.query).map((e) => `${s.path}: ${e}`));
    }
    for (const r of responses) errs.push(...validateResponse('GET', r.template, r.body).map((e) => `${r.template} response: ${e}`));
    expect(errs).toEqual([]);
    for (const p of ['/search/keyword', '/search/company', '/collection/{collectionId}', '/discover/movies', '/discover/tv']) expect(seen.some((s) => matchOperation(s.method, s.path)?.template === p), p).toBe(true);
  });
  it('lookups are cached: building again calls Seerr no more', async () => {
    const before = seen.length;
    for (const [id] of SOURCES) await svc.row(id);
    expect(seen.length).toBe(before);
  });
});

describe('GET /api/collections/:id (BFF)', () => {
  let app: FastifyInstance;
  let sid = '';
  let kidsSid = '';
  const H = (s: string) => ({ 'x-evsiu-session': s });
  const get = async (url: string, s: string) => app.inject({ method: 'GET', url, headers: H(s) });
  beforeAll(async () => {
    const cfg = loadConfig({
      MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
      TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-coll-')), WEB_DIR: '/nonexistent', NETFLIX_TOP10: 'off',
    });
    ({ app } = await buildApp(cfg, { fetchImpl: collectionFetch([], []) }));
    await app.ready();
    sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
    kidsSid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
  });
  afterAll(async () => {
    await app?.close();
  });
  it('a collection row, linked to its page; warm answers are fast', async () => {
    const r = await get('/api/collections/superhero?date=2026-10-20', sid);
    expect(r.statusCode).toBe(200);
    const row = r.json().row as Row;
    expect(row.id).toBe('col-superhero');
    expect(row.items.length).toBeGreaterThanOrEqual(4);
    expect(row.seeAll).toBe('/collections/superhero');
    const t0 = performance.now();
    const again = await get('/api/collections/superhero?date=2026-10-20', sid);
    const ms = performance.now() - t0;
    expect(again.json().row.items.length).toBe(row.items.length);
    expect(ms).toBeLessThan(50);
  });
  it('a collection page is the whole list: a full answer says hasMore, a short one (the end of the list) does not', async () => {
    const small = (await get('/api/collections/superhero?date=2026-10-20&limit=4', sid)).json() as { row: Row; hasMore: boolean };
    expect(small.row.items.length).toBeGreaterThanOrEqual(4);
    expect(small.hasMore).toBe(true);
    const oscars = (await get('/api/collections/oscar-winners?limit=500', sid)).json() as { row: Row | null; hasMore: boolean };
    expect(oscars.hasMore).toBe(false);
  });
  it('Movies / Shows: one kind only', async () => {
    const m = (await get('/api/collections/westerns?kind=movie', sid)).json().row as Row;
    for (const i of m.items) expect(i.title.kind).toBe('movie');
    const s = (await get('/api/collections/westerns?kind=show', sid)).json().row as Row | null;
    for (const i of s?.items ?? []) expect(i.title.kind).toBe('show');
  });
  it('a small studio (Laika, read by its company since 19 Dec 2026) is served, not hidden by the 8-title rail floor', async () => {
    const r = (await get('/api/collections/laika?limit=100', sid)).json().row as Row | null;
    expect(r, 'laika row').not.toBeNull();
    expect(r!.items.length).toBeGreaterThanOrEqual(4);
  });
  it('seasonal: only in its window', async () => {
    expect((await get('/api/collections/christmas?date=2026-10-20', sid)).json().row).toBeNull();
    expect((await get('/api/collections/christmas?date=2026-12-20', sid)).json().row?.items.length).toBeGreaterThanOrEqual(4);
  });
  it('kids: adult collections are never served; kid collections only carry known certifications within the ceiling', async () => {
    expect((await get('/api/collections/westerns', kidsSid)).json().row).toBeNull();
    expect((await get('/api/collections/slasher', kidsSid)).json().row).toBeNull();
    for (const id of ['kids-family', 'animated', 'pixar', 'halloween-family']) {
      const row = (await get(`/api/collections/${id}?date=2026-10-20`, kidsSid)).json().row as Row | null;
      for (const i of row?.items ?? []) {
        expect(i.title.cert, `${id}: ${i.title.title}`).toBeTruthy();
        expect(certLevel(i.title.cert), `${id}: ${i.title.title}`).toBeLessThanOrEqual(certLevel('PG'));
      }
    }
  });
  it('unknown collection → 404; signed out → 401', async () => {
    expect((await get('/api/collections/nope', sid)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/collections/superhero' })).statusCode).toBe(401);
  });
});

// 11 Dec: Edison's Home showed Winter, Christmas and Hanukkah; a friend's fresh install showed Winter and Hanukkah only. Every Christmas
// collection is built from a TMDB keyword; on a cold install those reads were slow or failed and "couldn't read it" was answered as
// "no titles", so the Christmas tile vanished while the title-list ones (Hanukkah, Winter) stayed. Two installs must agree.
describe('GET /api/seasonal-filled: the same answer on every install, cold or warm', () => {
  const apps: FastifyInstance[] = [];
  afterAll(async () => {
    for (const a of apps) await a.close();
  });
  /** a household install; `keywordDown` = Seerr's keyword search answers 500 (a cold / rate-limited upstream) until switched back */
  async function install(flags: { keywordDown: boolean }) {
    const base = collectionFetch([], []);
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (flags.keywordDown && url.pathname === '/api/v1/search/keyword') return new Response('{"message":"TMDB unavailable"}', { status: 500, headers: { 'content-type': 'application/json' } });
      return base(input, init);
    }) as typeof fetch;
    const cfg = loadConfig({
      MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
      TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-sf-')), WEB_DIR: '/nonexistent', NETFLIX_TOP10: 'off',
    });
    const { app } = await buildApp(cfg, { fetchImpl: f });
    await app.ready();
    apps.push(app);
    const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
    const filled = async (date: string) => (await app.inject({ method: 'GET', url: `/api/seasonal-filled?date=${date}`, headers: { 'x-evsiu-session': sid } })).json() as { ids: string[]; pending: string[] };
    return { filled };
  }
  const XMAS = ['christmas', 'christmas-all', 'christmas-family', 'christmas-romance'];

  it('10 Dec 2026 (Hanukkah week): Winter, Christmas and Hanukkah collections are all there', async () => {
    const a = await install({ keywordDown: false });
    const r = await a.filled('2026-12-10');
    for (const id of [...XMAS, 'hanukkah', 'winter-romance']) expect(r.ids, id).toContain(id);
    expect(r.pending).toEqual([]);
  });
  it('a fresh install whose keyword reads fail keeps the Christmas collections (pending, asked again), then agrees with a warm one', async () => {
    const warm = await (await install({ keywordDown: false })).filled('2026-12-10');
    const flags = { keywordDown: true };
    const fresh = await install(flags);
    const cold = await fresh.filled('2026-12-10');
    for (const id of XMAS) {
      expect(cold.ids, id).toContain(id);
      expect(cold.pending, id).toContain(id);
    }
    flags.keywordDown = false;
    const later = await fresh.filled('2026-12-10');
    expect(later.pending).toEqual([]);
    expect([...later.ids].sort()).toEqual([...warm.ids].sort());
  });
  it('20 Nov 2026: Christmas is not listed before its collections open (no card before its content)', async () => {
    const r = await (await install({ keywordDown: false })).filled('2026-11-20');
    for (const id of XMAS) expect(r.ids, id).not.toContain(id);
    expect(r.ids).toContain('thanksgiving');
    expect(r.pending).toEqual([]);
  });
  it('out of season the holiday is gone on every install (a real "no", not a pending one)', async () => {
    const a = await install({ keywordDown: false });
    const r = await a.filled('2026-07-04');
    for (const id of [...XMAS, 'hanukkah']) expect(r.ids, id).not.toContain(id);
  });
});
