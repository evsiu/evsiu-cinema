// Round 9 · no automatic downloads; one episode at a time; availability from the truth.
//   · "Get" on one episode → Sonarr only: the series added monitoring nothing and searching nothing, then exactly that
//     episode monitored + EpisodeSearch for it. No Seerr request (it would ask Sonarr for whole seasons).
//   · a season / whole-show request is one episode too (no Seerr request); films are unchanged.
//   · pre-warm reasons title-open / play-focus are refused (400); the next-episode (90 s in) pre-warm is the same single-
//     episode path.
//   · the title page lists the episodes TMDB has that the NAS doesn't, each "Get" / "Searching" / "Adding to library".
//   · Preparing that Radarr / Sonarr no longer back (queue item removed, unmonitored, deleted) shows "Get" again on the
//     next poll; Seerr DELETED (7) / BLOCKLISTED (6) are honoured; changes drop cached pages.
// Every Sonarr / Radarr request is checked against contracts/sonarr-openapi.json / radarr-openapi.json (path, method,
// declared query parameters, request body schema) and every fake response against the response schema.
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from 'ajv';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StatusResponse } from '../../shared/api';
import type { TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { seerrFixture, startFakes, type Call } from './fakes';

process.env.NODE_ENV = 'test';

type Op = { parameters?: { name: string; in: string }[]; requestBody?: { content?: Record<string, { schema?: unknown }> } };
type Spec = { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const load = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/${f}`, import.meta.url), 'utf8')) as Spec;
const SPECS = { radarr: load('radarr-openapi.json'), sonarr: load('sonarr-openapi.json') };
const ajv = new Ajv({ strict: false, allErrors: true, logger: false });
function oas30(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(oas30);
  if (!x || typeof x !== 'object') return x;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) if (k !== 'nullable') o[k] = oas30(v);
  if ((x as { nullable?: boolean }).nullable) {
    if (typeof o.type === 'string') o.type = [o.type, 'null'];
    else return { anyOf: [{ type: 'null' }, o] };
  }
  return o;
}
for (const [k, s] of Object.entries(SPECS)) {
  const c = oas30(s.components) as { schemas: Record<string, Record<string, unknown>> };
  c.schemas.Command = { ...c.schemas.Command, additionalProperties: true }; // concrete command bodies (see c8-arr)
  // POST /command: the spec types the body as CommandResource (additionalProperties: false), but Sonarr binds the
  // concrete command's fields from the top level — its own UI sends { name: 'EpisodeSearch', episodeIds: [...] }
  // (frontend/src/Store/Actions/commandActions.js). Only that schema is relaxed; `name` etc. are still checked.
  c.schemas.CommandResource = { ...c.schemas.CommandResource, additionalProperties: true };
  ajv.addSchema({ $id: `${k}#`, components: c });
}
const check = (app: 'radarr' | 'sonarr', schema: unknown, body: unknown): string | null => {
  const v = ajv.compile(oas30(schema) as object);
  return v(body) ? null : `${app}: ${ajv.errorsText(v.errors)}`;
};
const ref = (app: 'radarr' | 'sonarr', name: string) => ({ $ref: `${app}#/components/schemas/${name}` });
const arrOf = (app: 'radarr' | 'sonarr', name: string) => ({ type: 'array', items: ref(app, name) });
/** the spec template for a concrete path ("/api/v3/series/41" → "/api/v3/series/{id}") */
function template(app: 'radarr' | 'sonarr', method: string, path: string): { tpl: string; op: Op } | null {
  const exact = SPECS[app].paths[path]?.[method.toLowerCase()];
  if (exact) return { tpl: path, op: exact };
  for (const [tpl, ops] of Object.entries(SPECS[app].paths)) {
    const re = new RegExp(`^${tpl.replace(/\{[^}]+\}/g, '[^/]+')}$`);
    if (re.test(path) && ops[method.toLowerCase()]) return { tpl, op: ops[method.toLowerCase()] };
  }
  return null;
}

// ---------- fake Sonarr / Radarr ----------
interface Ep { id: number; seriesId: number; seasonNumber: number; episodeNumber: number; title: string; monitored: boolean; hasFile: boolean; airDateUtc: string; absoluteEpisodeNumber?: number }
const arrCalls: { app: 'radarr' | 'sonarr'; method: string; path: string; query: Record<string, string[]>; body: unknown; key?: string }[] = [];
const problems: string[] = [];
const st = {
  series: [] as { id: number; title: string; tvdbId: number; tmdbId: number; monitored: boolean; seasons: { seasonNumber: number; monitored: boolean }[] }[],
  episodes: [] as Ep[],
  sonarrQueue: [] as { id: number; seriesId: number; episodeId: number }[],
  movies: [] as { id: number; title: string; tmdbId: number; monitored: boolean; hasFile: boolean }[],
  radarrQueue: [] as { id: number; movieId: number }[],
};
/** list requests left before the freshly added series' episode list shows up (see the series POST) */
let refreshPolls = 0;
const fillEpisodes = () => {
  for (const n of [1, 2]) for (let e = 1; e <= 6; e++) st.episodes.push({ id: 5000 + n * 100 + e, seriesId: 41, seasonNumber: n, episodeNumber: e, title: `Tide ${n}.${e}`, monitored: false, hasFile: n === 1 && e <= 3, airDateUtc: '2025-01-01T00:00:00Z' });
};
const LOOKUP = { title: 'Low Tide', tvdbId: 990101, tmdbId: 900101, year: 2024, seasons: [{ seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }], images: [], titleSlug: 'low-tide', monitored: false };
let runsOn = false;
const longAnime = () => {
  st.series.push({ id: 50, title: 'Show 900500', tvdbId: 990500, tmdbId: 900500, monitored: true, seasons: [], ...{ seriesType: 'anime' } });
  for (let n = 1; n <= 5; n++) for (let e = 1; e <= 3; e++) st.episodes.push({ id: 6000 + n * 100 + e, seriesId: 50, seasonNumber: n, episodeNumber: e, title: `Part ${(n - 1) * 3 + e}`, monitored: false, hasFile: false, airDateUtc: '2007-02-15T00:00:00Z', absoluteEpisodeNumber: (n - 1) * 3 + e });
};
const statsFor = (id: number) => {
  const eps = st.episodes.filter((e) => e.seriesId === id);
  return { episodeCount: eps.filter((e) => e.monitored).length, episodeFileCount: eps.filter((e) => e.hasFile).length, totalEpisodeCount: eps.length };
};
let arr: FastifyInstance;
let arrUrl = '';

async function startArr() {
  arr = Fastify();
  arr.addHook('preHandler', async (req) => {
    const u = new URL(req.url, 'http://x');
    const [, app, ...rest] = u.pathname.split('/');
    const path = `/${rest.join('/')}`;
    const query: Record<string, string[]> = {};
    for (const [k, v] of u.searchParams) (query[k] ??= []).push(v);
    arrCalls.push({ app: app as 'radarr' | 'sonarr', method: req.method, path, query, body: req.body, key: req.headers['x-api-key'] as string | undefined });
  });
  const send = (app: 'radarr' | 'sonarr', schema: unknown, body: unknown) => {
    const e = check(app, schema, body);
    if (e) problems.push(`response ${e}`);
    return body;
  };
  // Sonarr
  arr.get('/sonarr/api/v3/series', async (req) => {
    const tvdb = new URL(req.url, 'http://x').searchParams.get('tvdbId');
    return send('sonarr', arrOf('sonarr', 'SeriesResource'), st.series.filter((s) => !tvdb || String(s.tvdbId) === tvdb).map((s) => ({ ...s, statistics: statsFor(s.id) })));
  });
  arr.get('/sonarr/api/v3/series/lookup', async () => send('sonarr', arrOf('sonarr', 'SeriesResource'), [LOOKUP]));
  arr.get('/sonarr/api/v3/qualityprofile', async () => send('sonarr', arrOf('sonarr', 'QualityProfileResource'), [{ id: 4, name: 'WEB-2160p' }]));
  arr.get('/sonarr/api/v3/rootfolder', async () => send('sonarr', arrOf('sonarr', 'RootFolderResource'), [{ id: 1, path: '/media/tv' }]));
  arr.post<{ Body: { tvdbId: number; seasons?: { seasonNumber: number; monitored: boolean }[] } }>('/sonarr/api/v3/series', async (req, reply) => {
    const s = { id: 41, title: 'Low Tide', tvdbId: req.body.tvdbId, tmdbId: 900101, monitored: true, seasons: req.body.seasons ?? [] };
    st.series.push(s);
    // Sonarr fills the episode list from its refresh a moment later: the first list request after the add still sees none (the client
    // must retry), the next sees them. Counted in requests, not milliseconds, so a busy machine cannot make the fill late or early.
    refreshPolls = 2;
    return reply.code(201).send(send('sonarr', ref('sonarr', 'SeriesResource'), s));
  });
  arr.get('/sonarr/api/v3/episode', async (req) => {
    const q = new URL(req.url, 'http://x').searchParams;
    if (refreshPolls > 0) {
      refreshPolls--;
      if (refreshPolls === 0) fillEpisodes();
      else return send('sonarr', arrOf('sonarr', 'EpisodeResource'), []);
    }
    return send('sonarr', arrOf('sonarr', 'EpisodeResource'), st.episodes.filter((e) => String(e.seriesId) === q.get('seriesId') && (!q.get('seasonNumber') || String(e.seasonNumber) === q.get('seasonNumber'))));
  });
  arr.put<{ Body: { episodeIds: number[]; monitored: boolean } }>('/sonarr/api/v3/episode/monitor', async (req, reply) => {
    for (const e of st.episodes) if (req.body.episodeIds.includes(e.id)) e.monitored = req.body.monitored;
    return reply.code(202).send();
  });
  arr.post('/sonarr/api/v3/command', async (req, reply) => reply.code(201).send(send('sonarr', ref('sonarr', 'CommandResource'), { id: 77, name: 'EpisodeSearch', body: req.body as object, status: 'queued', priority: 'normal', trigger: 'manual' })));
  arr.get('/sonarr/api/v3/queue', async () => send('sonarr', ref('sonarr', 'QueueResourcePagingResource'), { page: 1, pageSize: 500, totalRecords: st.sonarrQueue.length, records: st.sonarrQueue }));
  // Radarr
  arr.get('/radarr/api/v3/movie', async () => send('radarr', arrOf('radarr', 'MovieResource'), st.movies));
  arr.get('/radarr/api/v3/queue', async () => send('radarr', ref('radarr', 'QueueResourcePagingResource'), { page: 1, pageSize: 500, totalRecords: st.radarrQueue.length, records: st.radarrQueue }));
  for (const app of ['radarr', 'sonarr']) {
    arr.get(`/${app}/api/v3/health`, async () => []);
    arr.get(`/${app}/api/v3/command`, async () => []);
    arr.get(`/${app}/api/v3/tag`, async () => []);
    arr.get(`/${app}/api/v3/history/movie`, async () => []);
    arr.get(`/${app}/api/v3/history/series`, async () => []);
  }
  await arr.listen({ port: 0, host: '127.0.0.1' });
  arrUrl = `http://127.0.0.1:${(arr.server.address() as AddressInfo).port}`;
}

// ---------- the BFF ----------
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const seerrPosts = (cs: Call[]) => cs.filter((c) => c.server === 'seerr' && c.method === 'POST' && c.path === '/api/v1/request');
const movieDetail = (id: number, status: number) => ({ ...(seerrFixture('movie-ashfall-unknown') as object), id, title: `Film ${id}`, mediaInfo: { id: id - 900000, tmdbId: id, status, mediaType: 'movie', requests: [] } });
const tvDetail = (id: number, status: number) => ({ ...(seerrFixture('tv-lowtide') as object), id, name: `Show ${id}`, externalIds: { tvdbId: id + 90000 }, mediaInfo: { id: id - 900000, tmdbId: id, status, mediaType: 'tv', requests: [] } });

beforeAll(async () => {
  await startArr();
  process.env.ARR_TRUTH_SEC = '0'; // every status read rebuilds the truth index (live: 30 s)
  process.env.HOME_BUDGET_MS = '15000'; // live 1.5 s: a cold 2-CPU machine overruns it, the Home snapshot turns partial and reads 'stale'
  fakes = await startFakes({
    seerrOverrides: {
      '/api/v1/movie/900002': () => seerrFixture('movie-ashfall-processing'),
      '/api/v1/movie/900404': movieDetail(900404, 7),
      '/api/v1/movie/900406': movieDetail(900406, 6),
      '/api/v1/tv/900303': tvDetail(900303, 3),
      // Low Tide season 2: E1-6, or E7-12 while `runsOn` is set (TMDB counting on across seasons)
      '/api/v1/tv/900101/season/2': () => ({ id: 7002, seasonNumber: 2, name: 'Season 2', airDate: '2025-01-01', episodes: Array.from({ length: 6 }, (_, i) => ({ id: 70201 + i, seasonNumber: 2, episodeNumber: (runsOn ? 7 : 1) + i, name: `Tide 2.${i + 1}`, overview: '', airDate: `2025-01-0${i + 1}`, stillPath: null })) }),
      // a long anime whose TMDB numbers run on: S1 E1-3, S2 E4-6 ... S5 E13-15
      '/api/v1/tv/900500': { ...tvDetail(900500, 3), seasons: [1, 2, 3, 4, 5].map((n) => ({ id: 9500 + n, seasonNumber: n, episodeCount: 3, name: `Season ${n}`, airDate: '2007-02-15', overview: '', posterPath: null })) },
      ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`/api/v1/tv/900500/season/${n}`, { id: 9500 + n, seasonNumber: n, name: `Season ${n}`, airDate: '2007-02-15', episodes: [1, 2, 3].map((i) => ({ id: 95000 + n * 10 + i, seasonNumber: n, episodeNumber: (n - 1) * 3 + i, name: `Part ${(n - 1) * 3 + i}`, airDate: '2007-02-15', overview: '', stillPath: null })) }])),
    },
  });
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-r9e-')), WEB_DIR: '/nonexistent',
    RADARR_URL: `${arrUrl}/radarr`, RADARR_API_KEY: 'radarr-key', SONARR_URL: `${arrUrl}/sonarr`, SONARR_API_KEY: 'sonarr-key', PREWARM_TAG_SONARR: '8',
  });
  const built = await buildApp(cfg);
  app = built.app;
  catalog = built.catalog!;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  delete process.env.ARR_TRUTH_SEC;
  delete process.env.HOME_BUDGET_MS;
  await app?.close();
  await fakes?.close();
  await arr?.close();
});

describe('one episode at a time (Sonarr)', () => {
  it('Get S2E3 of a show Sonarr doesn’t have: added monitoring nothing, then only that episode monitored + searched; no Seerr request', async () => {
    const n = fakes.calls.length;
    const a = arrCalls.length;
    const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-2-3' } });
    expect(r.statusCode, r.body).toBe(200);
    const s = r.json() as StatusResponse;
    expect(s.availability).toMatchObject({ state: 'preparing', note: 'Searching' });
    expect(seerrPosts(fakes.calls.slice(n))).toEqual([]);
    const calls = arrCalls.slice(a).filter((c) => c.app === 'sonarr');
    const add = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/series')!;
    expect(add.body).toMatchObject({ tvdbId: 990101, monitored: true, monitorNewItems: 'none', qualityProfileId: 4, rootFolderPath: '/media/tv', tags: [8], addOptions: { monitor: 'none', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false } });
    expect((add.body as { seasons: { monitored: boolean }[] }).seasons.every((x) => !x.monitored)).toBe(true);
    const mon = calls.filter((c) => c.method === 'PUT' && c.path === '/api/v3/episode/monitor');
    expect(mon.map((c) => c.body)).toEqual([{ episodeIds: [5203], monitored: true }]);
    const cmd = calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/command');
    expect(cmd.map((c) => c.body)).toEqual([{ name: 'EpisodeSearch', episodeIds: [5203] }]);
    expect(st.episodes.filter((e) => e.monitored).map((e) => e.id)).toEqual([5203]);
    expect(catalog.state.audit.list({ limit: 5 }).find((x) => x.action === 'get.episode')).toMatchObject({ target: 'tmdbep-900101-2-3', ok: true });
  });

  it('a second episode of a show Sonarr has: no add, only that episode', async () => {
    const a = arrCalls.length;
    expect((await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-1-5' } })).statusCode).toBe(200);
    const calls = arrCalls.slice(a).filter((c) => c.app === 'sonarr');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/series')).toBe(false);
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ episodeIds: [5105], monitored: true }]);
    expect(st.episodes.filter((e) => e.monitored).map((e) => e.id).sort()).toEqual([5105, 5203]);
  });

  it('the title page lists the episodes not on the NAS, each with its own state (Get / Searching)', async () => {
    const t = (await app.inject({ method: 'GET', url: `/api/title/show/jf-${IDS.lowtide}`, headers: H() })).json() as TitleDetail;
    const eps = t.seasons!.flatMap((q) => q.episodes);
    const byId = new Map(eps.map((e) => [e.id, e]));
    expect(eps.filter((e) => e.id.startsWith('jfep-')).length).toBe(3); // on the NAS
    expect(byId.get('tmdbep-900101-2-3')!.availability).toMatchObject({ state: 'preparing', note: 'Searching' });
    expect(byId.get('tmdbep-900101-1-5')!.availability).toMatchObject({ state: 'preparing', note: 'Searching' });
    expect(byId.get('tmdbep-900101-1-4')!.availability).toEqual({ state: 'ondemand' }); // → "Get"
    expect(byId.get('tmdbep-900101-2-6')!.availability).toEqual({ state: 'ondemand' });
    expect(t.seasons!.find((q) => q.number === 1)!.availability.state).toBe('partial');
  });

  it('/api/status?episode=: Searching → (file imported) Adding to library → (unmonitored) Get again', async () => {
    const st1 = (await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?episode=tmdbep-900101-2-3', headers: H() })).json() as StatusResponse;
    expect(st1.event.step).toBe('searching');
    st.episodes.find((e) => e.id === 5203)!.hasFile = true;
    const st2 = (await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?episode=tmdbep-900101-2-3', headers: H() })).json() as StatusResponse;
    expect(st2.event.step).toBe('library');
    // someone unmonitors S1E5 in Sonarr: the next poll says "Get", not "Preparing"
    st.episodes.find((e) => e.id === 5105)!.monitored = false;
    const st3 = (await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?episode=tmdbep-900101-1-5', headers: H() })).json() as StatusResponse;
    expect(st3.availability).toEqual({ state: 'ondemand' });
  });

  it('a status read of an episode on its way watches the download again (a restart in the middle of a fetch forgets who asked)', async () => {
    const woke: [string, number | undefined][] = [];
    const had = catalog.watcher;
    catalog.watcher = { activate: (k: string, ms?: number) => void woke.push([k, ms]) } as never;
    try {
      await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?episode=tmdbep-900101-2-3', headers: H() }); // its file is in, not listed yet
      expect(woke).toEqual([['tv:900101', 30_000]]);
      await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?episode=tmdbep-900101-2-6', headers: H() }); // nobody asked for this one
      expect(woke).toHaveLength(1);
    } finally {
      catalog.watcher = had;
    }
  });

  it('a long anime (TMDB S3E8 = S3E2 in the library, as Naruto Shippuden S4E74 = S4E3): the right episode is fetched, seen arriving and Ready', async () => {
    longAnime();
    const id = { titleId: 'tmdb-tv-900500', episodeId: 'tmdbep-900500-3-8' };
    const status = async () => (await app.inject({ method: 'GET', url: `/api/status/${id.titleId}?episode=${id.episodeId}`, headers: H() })).json() as StatusResponse;
    const a = arrCalls.length;
    const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: id });
    expect(r.statusCode, r.body).toBe(200);
    // (it used to be 6502: the 8 was added to the six episodes before the season, the 14th of the show)
    expect(arrCalls.slice(a).filter((c) => c.method === 'PUT' && c.path === '/api/v3/episode/monitor').map((c) => c.body)).toEqual([{ episodeIds: [6302], monitored: true }]);
    expect((await status()).event.step).toBe('searching');
    st.episodes.find((e) => e.id === 6302)!.hasFile = true;
    expect((await status()).event.step).toBe('library');
    // Jellyfin lists it under the file's numbers
    const item = { Id: 'jf-anime-302', Type: 'Episode', ParentIndexNumber: 3, IndexNumber: 2, Name: 'Part 8' };
    const real = catalog.jf.episodes.bind(catalog.jf);
    const spy = vi.spyOn(catalog.jf, 'episodes').mockImplementation(async (tok, user, series, o) => (series === 'jf-anime' ? [item] as never : real(tok, user, series, o)));
    const idx = await catalog.tmdbIndex();
    idx.map.set('tv:900500', [{ id: 'jf-anime' }]);
    const spyIdx = vi.spyOn(catalog, 'tmdbIndex').mockResolvedValue(idx);
    try {
      expect(await status()).toMatchObject({ availability: { state: 'ready' }, event: { step: 'ready' }, jellyfinId: 'jf-anime' });
      // marked watched: written under the library's numbers, as a play of the file is; what comes next is TMDB's E9, not S3E3 or E3
      await vi.waitFor(() => expect(catalog.order.toLibrary(900500, { season: 5, episode: 15 })).toEqual({ season: 5, episode: 3 }));
      expect((await app.inject({ method: 'POST', url: '/api/watched', headers: H(), payload: { ...id, watched: true } })).statusCode).toBe(200);
      expect(catalog.state.ledger.byTitle('ep:tmdb:900500').map((x) => [x.season, x.episode, x.played])).toEqual([[3, 2, true]]);
      const b = arrCalls.length;
      expect((await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: id.titleId } })).statusCode).toBe(200);
      expect(arrCalls.slice(b).filter((c) => c.method === 'PUT' && c.path === '/api/v3/episode/monitor').map((c) => c.body)).toEqual([{ episodeIds: [6303], monitored: true }]);
      expect(catalog.state.audit.list({ limit: 20 }).find((x) => x.action === 'request.show-as-episode')).toMatchObject({ target: 'tmdbep-900500-3-9' });
      // Cancel stops that one, by the same numbers
      await app.inject({ method: 'POST', url: '/api/prepare/cancel', headers: H(), payload: { titleId: id.titleId, episodeId: 'tmdbep-900500-3-9' } });
      expect(st.episodes.filter((e) => e.seriesId === 50 && e.monitored).map((e) => e.id)).toEqual([6302]);
      // another episode of the same season is not Ready because of it
      expect(((await app.inject({ method: 'GET', url: `/api/status/${id.titleId}?episode=tmdbep-900500-3-7`, headers: H() })).json() as StatusResponse).event.step).not.toBe('ready');
    } finally {
      spy.mockRestore();
      spyIdx.mockRestore();
      idx.map.delete('tv:900500');
      st.series = st.series.filter((s) => s.id !== 50);
      st.episodes = st.episodes.filter((e) => e.seriesId !== 50);
    }
  });

  it('the title page of such a show lists each episode once, under TMDB’s number, and it is Ready', async () => {
    runsOn = true;
    const cache = (catalog as unknown as { cache: { invalidate(k: string): void } }).cache;
    const fresh = () => { cache.invalidate(''); catalog.jf.invalidate(); };
    fresh();
    const real = catalog.jf.episodes.bind(catalog.jf);
    let first = '';
    // the library holds S2E1 as well (TMDB's S2E7)
    const spy = vi.spyOn(catalog.jf, 'episodes').mockImplementation(async (tok, user, series, o) => {
      const eps = await real(tok, user, series, o);
      if (series !== IDS.lowtide || !eps.length || o?.limit) return eps;
      first = eps[0]!.Id!;
      return [...eps, { ...eps[0]!, Id: 'lowtide-201', SeasonId: 'lowtide-s2', ParentIndexNumber: 2, IndexNumber: 1, Name: 'Tide 2.1', UserData: undefined }] as never;
    });
    const realSeasons = catalog.jf.seasons.bind(catalog.jf);
    const spySeasons = vi.spyOn(catalog.jf, 'seasons').mockImplementation(async (tok, user, series) => [...(await realSeasons(tok, user, series)).filter((x) => x.IndexNumber !== 2), { Id: 'lowtide-s2', IndexNumber: 2, Name: 'Season 2' }] as never);
    const file = st.episodes.find((e) => e.id === 5201)!;
    file.hasFile = true;
    try {
      const t = (await app.inject({ method: 'GET', url: `/api/title/show/jf-${IDS.lowtide}`, headers: H() })).json() as TitleDetail;
      expect(first).not.toBe('');
      expect(t.seasons!.find((q) => q.number === 2)!.episodes.map((e) => `${e.number} ${e.id}`)).toEqual(['7 jfep-lowtide-201', ...[8, 9, 10, 11, 12].map((n) => `${n} tmdbep-900101-2-${n}`)]);
      expect(t.seasons!.find((q) => q.number === 1)!.episodes.map((e) => e.number)).toEqual([1, 2, 3, 4, 5, 6]);
      const r = (await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?episode=tmdbep-900101-2-7', headers: H() })).json() as StatusResponse;
      expect(r).toMatchObject({ event: { step: 'ready' } });
      expect(catalog.order.toLibrary(900101, { season: 2, episode: 7 })).toEqual({ season: 2, episode: 1 });
    } finally {
      spy.mockRestore();
      spySeasons.mockRestore();
      file.hasFile = false;
      runsOn = false;
      catalog.order.learn(900101, [1, 2, 3, 4, 5, 6].map((n) => ({ tmdb: { season: 2, episode: n + 6 }, library: { season: 2, episode: n + 6 } })));
      fresh();
    }
  });

  it('a season request is ONE episode (its first), never the season: no Seerr request (Edison, 8 Dec: no whole-show fetch)', async () => {
    const n = fakes.calls.length;
    const a = arrCalls.length;
    await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-tv-900101', seasons: [2] } });
    expect(seerrPosts(fakes.calls.slice(n))).toEqual([]);
    const calls = arrCalls.slice(a).filter((c) => c.app === 'sonarr');
    expect(calls.filter((c) => c.method === 'PUT' && c.path === '/api/v3/episode/monitor').map((c) => (c.body as { episodeIds: number[] }).episodeIds.length)).toEqual([1]);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/command' && ['SeasonSearch', 'SeriesSearch'].includes((c.body as { name: string }).name))).toBe(false);
  });

  it('pre-warm: title-open / play-focus are refused; next-episode (90 s in) takes the single-episode path', async () => {
    for (const reason of ['title-open', 'play-focus']) expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900101', reason } })).statusCode).toBe(400);
    const n = fakes.calls.length;
    const a = arrCalls.length;
    const r = await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900101', reason: 'next-episode', episodeId: 'tmdbep-900101-2-4' } });
    expect(r.json().result).toBe('sent');
    // the pre-warm works in the background: wait for its monitor call (bounded), not a fixed 200 ms
    await vi.waitFor(() => expect(arrCalls.slice(a).some((c) => c.method === 'PUT')).toBe(true), { timeout: 10_000, interval: 10 });
    expect(seerrPosts(fakes.calls.slice(n))).toEqual([]);
    expect(arrCalls.slice(a).filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ episodeIds: [5204], monitored: true }]);
    // without an episode a show is never pre-warmed (no season grabs)
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900101', reason: 'next-episode', season: 2 } })).json().result).toBe('skipped');
  });
});

describe('availability from the truth (arr over Seerr)', () => {
  const status = async (id: string) => (await app.inject({ method: 'GET', url: `/api/status/${id}`, headers: H() })).json() as StatusResponse;

  it('Seerr "processing" + Radarr monitoring it with a queue item → Preparing', async () => {
    st.movies = [{ id: 31, title: 'Ashfall', tmdbId: 900002, monitored: true, hasFile: false }];
    st.radarrQueue = [{ id: 91, movieId: 31 }];
    expect((await status('tmdb-movie-900002')).availability.state).toBe('preparing');
  });

  it('queue item removed but still monitored → still Preparing (Radarr keeps searching)', async () => {
    st.radarrQueue = [];
    expect((await status('tmdb-movie-900002')).availability.state).toBe('preparing');
  });

  it('unmonitored in Radarr (cancelled) → "Get" on the next poll, with an honest message', async () => {
    st.movies[0].monitored = false;
    const s = await status('tmdb-movie-900002');
    expect(s.availability).toEqual({ state: 'ondemand' });
    expect(s.event).toMatchObject({ step: 'failed' });
    expect(s.event.message).toMatch(/Radarr isn’t fetching this one/);
  });

  it('Play on a title Seerr says is processing but Radarr dropped: the Preparing poll (heal=1) resets and asks again, once', async () => {
    st.movies = [];
    const n = fakes.calls.length;
    const heal = async () => (await app.inject({ method: 'GET', url: '/api/status/tmdb-movie-900002?heal=1', headers: H() })).json() as StatusResponse;
    const a = await heal();
    expect(a.availability.state).toBe('preparing');
    expect(seerrPosts(fakes.calls.slice(n))).toHaveLength(1);
    // right after asking, "not in Radarr yet" is expected: it waits, and does not ask a second time
    const b = await heal();
    expect(b.availability.state).toBe('preparing');
    expect(seerrPosts(fakes.calls.slice(n))).toHaveLength(1);
    (catalog as unknown as { recentAsks: Map<string, number>; healedAt: Map<string, number> }).recentAsks.clear();
    (catalog as unknown as { healedAt: Map<string, number> }).healedAt.clear();
  });

  it('removed from Radarr → "Get"; the title page agrees (cached pages were dropped on the change)', async () => {
    st.movies = [];
    expect((await status('tmdb-movie-900002')).availability).toEqual({ state: 'ondemand' });
    const t = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900002', headers: H() })).json() as TitleDetail;
    expect(t.availability.state).toBe('ondemand');
    // added back and monitored: Preparing again
    st.movies = [{ id: 32, title: 'Ashfall', tmdbId: 900002, monitored: true, hasFile: false }];
    expect((await status('tmdb-movie-900002')).availability.state).toBe('preparing');
  });

  it('series deleted in Sonarr while Seerr still says processing → "Get"', async () => {
    expect((await status('tmdb-tv-900303')).availability).toEqual({ state: 'ondemand' });
  });

  it('a series with nothing monitored and missing (all unmonitored) → "Get"; one monitored missing episode → Preparing', async () => {
    st.series.push({ id: 43, title: 'Show 900303', tvdbId: 990303, tmdbId: 900303, monitored: true, seasons: [] });
    st.episodes.push({ id: 9001, seriesId: 43, seasonNumber: 1, episodeNumber: 1, title: 'x', monitored: false, hasFile: false, airDateUtc: '2025-01-01T00:00:00Z' });
    expect((await status('tmdb-tv-900303')).availability).toEqual({ state: 'ondemand' });
    st.episodes.find((e) => e.id === 9001)!.monitored = true;
    expect((await status('tmdb-tv-900303')).availability.state).toBe('preparing');
  });

  it('Seerr DELETED (7) → "Get"; BLOCKLISTED (6) → unavailable', async () => {
    expect((await status('tmdb-movie-900404')).availability.state).toBe('ondemand');
    expect((await status('tmdb-movie-900406')).availability).toMatchObject({ state: 'unavailable', note: 'Blocklisted' });
  });

  it('a verdict change drops the cached Home (rebuilt on the next read)', async () => {
    await app.inject({ method: 'GET', url: '/api/home', headers: H() });
    await expect.poll(async () => (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).headers['x-evsiu-snapshot'], { timeout: 25000, interval: 150 }).toBe('fresh');
    st.movies = [];
    // the verdict is re-read from the arr truth asynchronously (a background refresh behind its short cache): ask until the change lands, then the Home must have been dropped
    await expect.poll(async () => {
      await status('tmdb-movie-900002');
      return (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).headers['x-evsiu-snapshot'];
    }, { timeout: 8000, interval: 150 }).toBe('built');
  }, 60_000);
});

describe('contract: every Sonarr / Radarr call is in the published spec', () => {
  it('paths, methods, declared query parameters, API key, request bodies; every fake response matched', () => {
    expect(arrCalls.length).toBeGreaterThan(10);
    for (const c of arrCalls) {
      const m = template(c.app, c.method, c.path);
      expect(m, `${c.app} ${c.method} ${c.path}`).not.toBeNull();
      const declared = new Set((m!.op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name));
      for (const q of Object.keys(c.query)) expect(declared.has(q), `${c.app} ${c.method} ${m!.tpl} ?${q}`).toBe(true);
      expect(c.key).toBe(`${c.app}-key`);
      const schema = m!.op.requestBody?.content?.['application/json']?.schema;
      if (c.body !== undefined && c.body !== null && schema) expect(check(c.app, (schema as { $ref?: string }).$ref ? ref(c.app, (schema as { $ref: string }).$ref.split('/').pop()!) : schema, c.body), `${c.method} ${m!.tpl}`).toBeNull();
    }
    expect(problems).toEqual([]);
  });
});
