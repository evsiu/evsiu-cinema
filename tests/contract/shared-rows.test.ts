// Shared rows are the same for everyone (Edison, 11 Dec 2026): every row that is not personal or the library's own — Top 10, Trending,
// categories, Popular on <service>, Coming Soon, the season rows, holiday tiles, collections, genre rows and the hero — must come out
// IDENTICAL on two installs that read the same upstream data at the same moment, whatever else differs between them:
//   · cold (just started) vs warm (warmed, every cache filled)
//   · a server time zone of UTC-7 vs UTC+14 (a different calendar date most of the day)
//   · what the library holds (a trending title already on one server)
//   · what the indexers find (STREAM_AVAILABLE_ONLY with a Prowlarr that finds nothing vs no Prowlarr)
//   · the install's own Seerr (a friend's Seerr set to another Discover Language / region, or holding a 6-hour-old copy)
//   · which profile asks (Edison vs a second adult)
//   · failed upstream reads on the first try (TMDB answering 500 for a while: the page says partial and fills in, never a different list)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HomeData, Row, TitleSummary } from '../../shared/types';
import { isSharedRow } from '../../shared/rows';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { FAKE_PROVIDERS, startFakes } from './fakes';

process.env.NODE_ENV = 'test';

type Fakes = Awaited<ReturnType<typeof startFakes>>;
let fakesA: Fakes;
let fakesB: Fakes;
const apps: FastifyInstance[] = [];
const FRIEND = 'ffffffff222233334444555555550009';
// a title that is in TMDB's trending fixture: install B's library holds it (an install-specific fact the shared rows must ignore)
let trendingTmdbId = 0;

beforeAll(async () => {
  fakesA = await startFakes();
  const { seerrFixture } = await import('./fakes');
  const tr = (seerrFixture('trending') as { results: { id: number; mediaType: string; title?: string; name?: string }[] }).results.find((r) => r.mediaType === 'movie' && ![900001, 900002, 900033].includes(r.id))!;
  trendingTmdbId = tr.id;
  fakesB = await startFakes({
    extraJellyfinItems: [{ Id: 'bbbbbbbb000011112222333344445555', Name: tr.title ?? tr.name, Type: 'Movie', ProductionYear: 2026, ProviderIds: { Tmdb: String(tr.id) }, ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'] }],
  });
  for (const f of [fakesA, fakesB]) f.state.users.push({ Id: FRIEND, Name: 'Friend', HasPassword: false, HasConfiguredPassword: false, Policy: { IsAdministrator: false, AuthenticationProviderId: 'Default', PasswordResetProviderId: 'Default' } });
});
afterAll(async () => {
  for (const a of apps) await a.close();
  await fakesA?.close();
  await fakesB?.close();
});

interface InstallOpts {
  fakes: Fakes;
  tz: string;
  /** Prowlarr that finds nothing + STREAM_AVAILABLE_ONLY on (the old indexer filter would hide every title not on the NAS) */
  emptyIndexers?: boolean;
  /** this install's Seerr answers its discover / trending lists differently (another Discover Language, or an old copy) */
  oddSeerr?: boolean;
  /** TMDB answers 500 to this many trending / discover reads first */
  tmdbFailures?: number;
}

async function install(o: InstallOpts) {
  process.env.TZ = o.tz;
  let failuresLeft = o.tmdbFailures ?? 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === 'prowlarr.invalid') return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    if (failuresLeft > 0 && /^\/3\/(trending|discover)\//.test(url.pathname)) {
      failuresLeft--;
      return new Response('{"status_message":"down"}', { status: 500, headers: { 'content-type': 'application/json' } });
    }
    const res = await fetch(input, init);
    // a friend's Seerr: Discover Language "ja" and a different trending copy — none of it may reach a shared row
    if (o.oddSeerr && /^\/api\/v1\/discover\/(trending|movies|tv)$/.test(url.pathname)) {
      const j = (await res.json()) as { results?: { originalLanguage?: string }[] };
      return new Response(JSON.stringify({ ...j, results: (j.results ?? []).filter((r) => r.originalLanguage === 'ja').reverse() }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return res;
  }) as typeof fetch;
  const env: Record<string, string> = {
    MODE: 'live', JELLYFIN_URL: o.fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: o.fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${o.fakes.seerrUrl}/t/p`, TMDB_READ_TOKEN: 'tmdb-test-token', TMDB_API_BASE: `${o.fakes.seerrUrl}/3`,
    NETFLIX_TOP10: 'on', NETFLIX_TOP10_URL: `${o.fakes.seerrUrl}/tudum/top10/data/all-weeks-countries.tsv`, NETFLIX_TOP10_GLOBAL_URL: `${o.fakes.seerrUrl}/tudum/top10/data/all-weeks-global.tsv`,
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-shared-')), WEB_DIR: '/nonexistent',
  };
  const prev = { only: process.env.STREAM_AVAILABLE_ONLY, url: process.env.PROWLARR_URL, key: process.env.PROWLARR_API_KEY };
  if (o.emptyIndexers) Object.assign(process.env, { STREAM_AVAILABLE_ONLY: '1', PROWLARR_URL: 'http://prowlarr.invalid', PROWLARR_API_KEY: 'k' });
  const { app, catalog } = await buildApp(loadConfig(env), { fetchImpl: f });
  for (const [k, v] of [['STREAM_AVAILABLE_ONLY', prev.only], ['PROWLARR_URL', prev.url], ['PROWLARR_API_KEY', prev.key]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  if (o.emptyIndexers) process.env.STREAM_AVAILABLE_ONLY = '1';
  await app.ready();
  apps.push(app);
  const login = async (profileId: string, pin?: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: pin ? { profileId, pin } : { profileId } })).json().session as string;
  const sid = await login(IDS.edison, '1234');
  /** a page, asked again until it is whole (a partial answer fills in on the retry: it must never be a different list) */
  const whole = async <T>(url: string, as = sid): Promise<T> => {
    for (let i = 0; i < 40; i++) {
      process.env.TZ = o.tz;
      const r = await app.inject({ method: 'GET', url, headers: { 'x-evsiu-session': as } });
      expect(r.statusCode, url).toBe(200);
      if (!r.headers['x-evsiu-partial'] && !(r.json() as { pending?: string[] }).pending?.length) return r.json() as T;
      await new Promise((res) => setTimeout(res, 250));
    }
    throw new Error(`${url} never finished`);
  };
  return { app, catalog, sid, login, whole };
}

const ids = (ts: TitleSummary[]) => ts.map((t) => t.id);
/** what makes a row the same row: its id, name, note and the titles in order (with chart numbers); badges are this server's own */
const sharedRows = (rows: Row[]) => rows.filter((r) => isSharedRow(r.id)).map((r) => ({ id: r.id, title: r.title, note: r.note ?? null, seeAll: r.seeAll ?? null, items: r.items.map((i) => `${i.title.id}${i.rank ? `#${i.rank}` : ''}`) }));
const page = (d: HomeData) => ({ hero: ids(d.hero), rows: sharedRows(d.rows) });

describe('shared rows: identical on two differently set-up installs at the same moment', () => {
  let A: Awaited<ReturnType<typeof install>>;
  let B: Awaited<ReturnType<typeof install>>;
  beforeAll(async () => {
    // A: cold, Phoenix time, plain setup
    A = await install({ fakes: fakesA, tz: 'America/Phoenix' });
    // B: warmed, UTC+14, a trending film in its library, indexers that find nothing, an odd Seerr and a TMDB that fails its first reads
    B = await install({ fakes: fakesB, tz: 'Pacific/Kiritimati', emptyIndexers: true, oddSeerr: true, tmdbFailures: 6 });
    process.env.TZ = 'Pacific/Kiritimati';
    await B.catalog!.warmCatalog();
  }, 60_000);
  afterAll(() => {
    delete process.env.TZ;
    delete process.env.STREAM_AVAILABLE_ONLY;
  });

  it('Home: the same hero and the same shared rows, title for title', async () => {
    const a = page(await A.whole<HomeData>('/api/home'));
    const b = page(await B.whole<HomeData>('/api/home'));
    expect(a.rows.length).toBeGreaterThan(4);
    expect(a.rows.map((r) => r.id)).toContain('trending');
    expect(b).toEqual(a);
  });

  it('B really is different underneath: its library holds a trending film, and it still sits in the same place', async () => {
    const b = await B.whole<HomeData>('/api/home');
    const t = b.rows.flatMap((r) => r.items).find((i) => i.title.tmdbId === trendingTmdbId);
    expect(t?.title.availability.state).toBe('ready');
    const a = await A.whole<HomeData>('/api/home');
    expect(a.rows.flatMap((r) => r.items).find((i) => i.title.tmdbId === trendingTmdbId)?.title.availability.state).not.toBe('ready');
  });

  it('Movies and TV Shows pages', async () => {
    for (const k of ['movie', 'show']) expect(page(await B.whole<HomeData>(`/api/home/${k}`)), k).toEqual(page(await A.whole<HomeData>(`/api/home/${k}`)));
  });

  it('every service page', async () => {
    const svc = [...new Set(FAKE_PROVIDERS.map((p) => p.name))];
    expect(svc.length).toBeGreaterThan(2);
    for (const id of ['netflix', 'max', 'disney', 'prime', 'apple', 'hulu', 'paramount', 'peacock']) {
      const a = await A.app.inject({ method: 'GET', url: `/api/service/${id}`, headers: { 'x-evsiu-session': A.sid } });
      if (a.statusCode === 404) continue;
      const pa = page(await A.whole<HomeData>(`/api/service/${id}`));
      const pb = page(await B.whole<HomeData>(`/api/service/${id}`));
      expect(pb, id).toEqual(pa);
    }
  });

  it('holiday tiles and collection rows (10 Dec, Hanukkah week; 25 Dec; 1 Jan)', async () => {
    for (const date of ['2026-12-10', '2026-12-25', '2027-01-01']) {
      const fa = await A.whole<{ ids: string[] }>(`/api/seasonal-filled?date=${date}`);
      const fb = await B.whole<{ ids: string[] }>(`/api/seasonal-filled?date=${date}`);
      expect(fb.ids, date).toEqual(fa.ids);
      for (const id of fa.ids.slice(0, 6)) {
        const ra = await A.whole<{ row: Row | null }>(`/api/collections/${id}?date=${date}&limit=20`);
        const rb = await B.whole<{ row: Row | null }>(`/api/collections/${id}?date=${date}&limit=20`);
        expect(sharedRows(rb.row ? [rb.row] : []), `${date} ${id}`).toEqual(sharedRows(ra.row ? [ra.row] : []));
      }
    }
  });

  it('genre pages: the shared film and series rows', async () => {
    for (const g of ['action', 'comedy', 'drama']) {
      const a = await A.whole<{ rows: Row[] }>(`/api/genre/${g}`);
      const b = await B.whole<{ rows: Row[] }>(`/api/genre/${g}`);
      const only = (rows: Row[]) => sharedRows(rows.filter((r) => r.id !== 'g-nas'));
      expect(only(b.rows), g).toEqual(only(a.rows));
    }
  });

  it('a second profile on the same install gets exactly the same shared rows', async () => {
    const friend = await A.login(FRIEND);
    expect(friend).toBeTruthy();
    const pf = page(await A.whole<HomeData>('/api/home', friend));
    const pe = page(await A.whole<HomeData>('/api/home'));
    expect(JSON.stringify(pf, null, 1)).toEqual(JSON.stringify(pe, null, 1));
    for (const k of ['movie', 'show']) expect(page(await A.whole<HomeData>(`/api/home/${k}`, friend))).toEqual(page(await A.whole<HomeData>(`/api/home/${k}`)));
  });

  it('a cold read that failed upstream answers partial (asked again), never a shorter or different list', async () => {
    const C = await install({ fakes: fakesA, tz: 'UTC', tmdbFailures: 40 });
    const first = await C.app.inject({ method: 'GET', url: '/api/home', headers: { 'x-evsiu-session': C.sid } });
    expect(first.statusCode).toBe(200);
    const d = first.json() as HomeData;
    const whole = page(await A.whole<HomeData>('/api/home'));
    // either flagged partial (the app asks again), or already the full answer — never an unflagged different one
    if (!first.headers['x-evsiu-partial']) expect(page(d)).toEqual(whole);
    expect(page(await C.whole<HomeData>('/api/home'))).toEqual(whole);
  }, 30_000);
});
