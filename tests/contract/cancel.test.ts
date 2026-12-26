// Batch 14 · "Cancel" on the Preparing screen works for ANY preparation (POST /api/prepare/cancel):
//   · a whole show / a season / several queued episodes / a season pack: every search stopped (EpisodeSearch, SeasonSearch, SeriesSearch), every
//     queue row removed (no blocklist), the episodes un-monitored, the files the request imported deleted, the open Seerr request withdrawn;
//   · what the library already had (Jellyfin lists it) is never un-monitored or deleted, nor is a file the arr held long ago;
//   · a film: Radarr un-monitored, search stopped, queue row removed, imported file deleted, the Seerr request withdrawn;
//   · one episode keeps working; an episode the library lists is kept;
//   · the download client (a fake AltMount, SABnzbd API): the arr's queue delete carries removeFromClient and the client's slot goes; a grab
//     the arr has not queued yet, and a client that ignores the arr's delete, are cleaned up directly (only this item's ids, never another's).
// Every Sonarr / Radarr path + method is checked against contracts/*-openapi.json.
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrepareCancelResult } from '../../shared/api';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { seerrFixture, startFakes } from './fakes';

process.env.NODE_ENV = 'test';

type Op = { parameters?: { name: string; in: string }[] };
type Spec = { paths: Record<string, Record<string, Op>> };
const load = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/${f}`, import.meta.url), 'utf8')) as Spec;
const SPECS = { radarr: load('radarr-openapi.json'), sonarr: load('sonarr-openapi.json') };
function specProblem(app: 'radarr' | 'sonarr', method: string, path: string, query: URLSearchParams): string | null {
  for (const [tpl, ops] of Object.entries(SPECS[app].paths)) {
    if (!new RegExp(`^${tpl.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(path)) continue;
    const op = ops[method.toLowerCase()];
    if (!op) continue;
    const declared = new Set((op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name));
    const bad = [...query.keys()].filter((k) => !declared.has(k));
    return bad.length ? `${method} ${path}: undeclared query ${bad.join(',')}` : null;
  }
  return `${method} ${path} is not in ${app}-openapi.json`;
}

const NOW = Date.now();
const OLD = new Date(NOW - 40 * 86_400_000).toISOString();
const FRESH = new Date(NOW - 5 * 60_000).toISOString();
interface Ep { id: number; seriesId: number; seasonNumber: number; episodeNumber: number; monitored: boolean; hasFile: boolean; episodeFileId: number; title: string }
const altCalls: string[] = [];
const arrCalls: { app: 'radarr' | 'sonarr'; method: string; path: string; query: Record<string, string>; body: unknown }[] = [];
const problems: string[] = [];
const st = {
  episodes: [] as Ep[],
  files: [] as { id: number; seriesId: number; dateAdded: string }[],
  queue: [] as { id: number; seriesId: number; episodeId?: number; seasonNumber?: number }[],
  commands: [] as { id: number; name: string; status: string; body: Record<string, unknown> }[],
  movie: { id: 7, tmdbId: 900002, monitored: true, hasFile: true, movieFile: { id: 70 } },
  radarrQueue: [{ id: 91, movieId: 7, downloadId: 'SABnzbd_nzo_m1' }] as { id: number; movieId: number; downloadId?: string }[],
  radarrCommands: [{ id: 92, name: 'MoviesSearch', status: 'started', body: { movieIds: [7] } }],
  // Radarr's history: a grab 20 s ago that its queue does not list yet (the queue lags the client by seconds)
  radarrHistory: [] as { eventType: string; date: string; downloadId: string }[],
  sonarrHistory: [] as { eventType: string; date: string; downloadId: string; episodeId: number }[],
  // the fake AltMount's queue (SABnzbd API); `clientIgnoresDelete`: the arr's removeFromClient has no effect on it
  alt: [] as { nzo_id: string; status: string; percentage: string; mb: string; mbleft: string; index: number }[],
  clientIgnoresDelete: false,
};
const slot = (id: string, index: number) => ({ nzo_id: id, status: index === 0 ? 'Downloading' : 'Queued', percentage: '10', mb: '1000', mbleft: '900', index });
let arr: FastifyInstance;
let arrUrl = '';
const reset = () => {
  st.episodes = [];
  st.files = [];
  // series 41 (Low Tide, tvdb 990101): S1E1-3 are in the library (Jellyfin lists them; files imported long ago), S1E4 and S1E5 are being fetched
  // (queue + searches), S1E6 has a file Sonarr held long ago that Jellyfin does not list, S2E1 was imported a few minutes ago (not scanned yet),
  // S2E2 is monitored and in a season-pack queue row, S2E3 is not wanted
  const mk = (s: number, e: number, o: Partial<Ep> = {}) => st.episodes.push({ id: 5000 + s * 100 + e, seriesId: 41, seasonNumber: s, episodeNumber: e, monitored: false, hasFile: false, episodeFileId: 0, title: `T${s}.${e}`, ...o });
  for (let e = 1; e <= 3; e++) { mk(1, e, { monitored: true, hasFile: true, episodeFileId: 100 + e }); st.files.push({ id: 100 + e, seriesId: 41, dateAdded: OLD }); }
  mk(1, 4, { monitored: true });
  mk(1, 5, { monitored: true });
  mk(1, 6, { hasFile: true, episodeFileId: 106 }); st.files.push({ id: 106, seriesId: 41, dateAdded: OLD });
  mk(2, 1, { monitored: true, hasFile: true, episodeFileId: 201 }); st.files.push({ id: 201, seriesId: 41, dateAdded: FRESH });
  mk(2, 2, { monitored: true });
  mk(2, 3);
  st.queue = [{ id: 31, seriesId: 41, episodeId: 5104 }, { id: 32, seriesId: 41, episodeId: 5105 }, { id: 33, seriesId: 41, episodeId: 5202, seasonNumber: 2 }, { id: 34, seriesId: 99, episodeId: 9001 }];
  st.commands = [
    { id: 1, name: 'EpisodeSearch', status: 'started', body: { episodeIds: [5104] } },
    { id: 2, name: 'SeasonSearch', status: 'queued', body: { seriesId: 41, seasonNumber: 2 } },
    { id: 3, name: 'SeriesSearch', status: 'queued', body: { seriesId: 41 } },
    { id: 4, name: 'EpisodeSearch', status: 'started', body: { episodeIds: [5101] } }, // a library episode: not this request's
    { id: 5, name: 'SeasonSearch', status: 'started', body: { seriesId: 99, seasonNumber: 1 } }, // another show
    { id: 6, name: 'RssSync', status: 'started', body: {} },
    { id: 7, name: 'EpisodeSearch', status: 'completed', body: { episodeIds: [5105] } },
  ];
  st.movie = { id: 7, tmdbId: 900002, monitored: true, hasFile: true, movieFile: { id: 70 } };
  st.radarrQueue = [{ id: 91, movieId: 7, downloadId: 'SABnzbd_nzo_m1' }];
  st.radarrCommands = [{ id: 92, name: 'MoviesSearch', status: 'started', body: { movieIds: [7] } }];
  st.radarrHistory = [];
  st.sonarrHistory = [];
  st.alt = [];
  st.clientIgnoresDelete = false;
};
const sonarr = () => arrCalls.filter((c) => c.app === 'sonarr' && c.method !== 'GET');
const writes = (a: number) => arrCalls.slice(a).filter((c) => c.method !== 'GET').map((c) => `${c.app} ${c.method} ${c.path}${c.path.endsWith('/queue/31') || /\/queue\/\d+$/.test(c.path) ? `?${new URLSearchParams(c.query)}` : ''}`);

async function startArr() {
  arr = Fastify();
  arr.addHook('preHandler', async (req) => {
    const u = new URL(req.url, 'http://x');
    const [, app, ...rest] = u.pathname.split('/');
    if (app === 'alt') return; // the fake AltMount: not an arr, no OpenAPI spec
    const path = `/${rest.join('/')}`;
    const query: Record<string, string> = {};
    for (const [k, v] of u.searchParams) query[k] = v;
    arrCalls.push({ app: app as 'radarr' | 'sonarr', method: req.method, path, query, body: req.body });
    const p = specProblem(app as 'radarr' | 'sonarr', req.method, path, u.searchParams);
    if (p) problems.push(p);
  });
  arr.get('/sonarr/api/v3/series', async () => {
    const eps = st.episodes.filter((e) => e.seriesId === 41);
    return [{ id: 41, title: 'Low Tide', tvdbId: 990101, tmdbId: 900101, monitored: true, seriesType: 'standard', statistics: { episodeCount: eps.filter((e) => e.monitored).length, episodeFileCount: eps.filter((e) => e.hasFile).length, totalEpisodeCount: eps.length } }];
  });
  arr.get('/sonarr/api/v3/episode', async (req) => st.episodes.filter((e) => String(e.seriesId) === new URL(req.url, 'http://x').searchParams.get('seriesId')));
  arr.get('/sonarr/api/v3/episodefile', async () => st.files);
  arr.delete<{ Params: { id: string } }>('/sonarr/api/v3/episodefile/:id', async (req, reply) => {
    const id = Number(req.params.id);
    st.files = st.files.filter((f) => f.id !== id);
    for (const e of st.episodes) if (e.episodeFileId === id) Object.assign(e, { hasFile: false, episodeFileId: 0 });
    return reply.code(200).send();
  });
  arr.put<{ Body: { episodeIds: number[]; monitored: boolean } }>('/sonarr/api/v3/episode/monitor', async (req, reply) => {
    for (const e of st.episodes) if (req.body.episodeIds.includes(e.id)) e.monitored = req.body.monitored;
    return reply.code(202).send();
  });
  arr.get('/sonarr/api/v3/command', async () => st.commands);
  arr.delete<{ Params: { id: string } }>('/sonarr/api/v3/command/:id', async (req, reply) => {
    st.commands = st.commands.filter((c) => String(c.id) !== req.params.id);
    return reply.code(200).send();
  });
  arr.get('/sonarr/api/v3/queue', async () => ({ page: 1, pageSize: 1000, totalRecords: st.queue.length, records: st.queue }));
  arr.delete<{ Params: { id: string } }>('/sonarr/api/v3/queue/:id', async (req, reply) => {
    st.queue = st.queue.filter((q) => String(q.id) !== req.params.id);
    return reply.code(200).send();
  });
  for (const app of ['radarr', 'sonarr']) {
    arr.get(`/${app}/api/v3/health`, async () => []);
    arr.get(`/${app}/api/v3/tag`, async () => []);
    arr.get(`/${app}/api/v3/history/movie`, async () => (app === 'radarr' ? st.radarrHistory : []));
    arr.get(`/${app}/api/v3/history/series`, async () => (app === 'sonarr' ? st.sonarrHistory : []));
  }
  arr.get('/radarr/api/v3/movie', async () => [st.movie]);
  arr.put('/radarr/api/v3/movie/editor', async (req, reply) => { st.movie.monitored = (req.body as { monitored: boolean }).monitored; return reply.code(202).send(); });
  arr.get('/radarr/api/v3/command', async () => st.radarrCommands);
  arr.delete<{ Params: { id: string } }>('/radarr/api/v3/command/:id', async (req, reply) => { st.radarrCommands = st.radarrCommands.filter((c) => String(c.id) !== req.params.id); return reply.code(200).send(); });
  arr.get('/radarr/api/v3/queue', async () => ({ page: 1, pageSize: 500, totalRecords: st.radarrQueue.length, records: st.radarrQueue }));
  arr.delete<{ Params: { id: string } }>('/radarr/api/v3/queue/:id', async (req, reply) => {
    const row = st.radarrQueue.find((q) => String(q.id) === req.params.id);
    st.radarrQueue = st.radarrQueue.filter((q) => String(q.id) !== req.params.id);
    // a well-behaved client drops the item when asked (removeFromClient=true)
    if (row?.downloadId && new URL(req.url, 'http://x').searchParams.get('removeFromClient') === 'true' && !st.clientIgnoresDelete) st.alt = st.alt.filter((a) => `SABnzbd_${a.nzo_id}` !== row.downloadId && a.nzo_id !== row.downloadId);
    return reply.code(200).send();
  });
  // AltMount's SABnzbd-compatible API
  arr.get('/alt/sabnzbd/api', async (req) => {
    const q = new URL(req.url, 'http://x').searchParams;
    altCalls.push(`${q.get('mode')}${q.get('name') ? `:${q.get('name')}` : ''}${q.get('value') ? `=${q.get('value')}` : ''}`);
    if (q.get('mode') === 'queue' && q.get('name') === 'delete') {
      const ids = (q.get('value') ?? '').split(',');
      st.alt = st.alt.filter((a) => !ids.includes(a.nzo_id));
      return { status: true };
    }
    return { queue: { slots: st.alt } };
  });
  arr.delete<{ Params: { id: string } }>('/radarr/api/v3/moviefile/:id', async (_req, reply) => { st.movie.hasFile = false; return reply.code(200).send(); });
  await arr.listen({ port: 0, host: '127.0.0.1' });
  arrUrl = `http://127.0.0.1:${(arr.server.address() as AddressInfo).port}`;
}

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';
let seerrUser = 0;
const H = () => ({ 'x-evsiu-session': sid });
const cancel = async (payload: Record<string, unknown>) => {
  const r = await app.inject({ method: 'POST', url: '/api/prepare/cancel', headers: H(), payload });
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as PrepareCancelResult;
};
// Seerr: an open request (approved) of THIS profile for a show nobody has in the library, and for the film
const requests = (id: number, mine = true) => [{ id, status: 2, is4k: false, requestedBy: { id: mine ? seerrUser : seerrUser + 50 } }];
const tvNone = (id: number) => ({ ...(seerrFixture('tv-lowtide') as object), id, name: `Show ${id}`, externalIds: { tvdbId: 990101 }, mediaInfo: { id: 5, tmdbId: id, status: 3, mediaType: 'tv', requests: requests(555) } });

beforeAll(async () => {
  await startArr();
  reset();
  process.env.ARR_TRUTH_SEC = '0';
  fakes = await startFakes({
    seerrOverrides: {
      '/api/v1/tv/900303': () => tvNone(900303),
      // a show with two open requests of this profile: one for season 2 only, one for seasons 1 and 2 (SEERR_WITHDRAW_ON_CANCEL)
      '/api/v1/tv/900304': () => ({ ...(tvNone(900304) as object), mediaInfo: { id: 6, tmdbId: 900304, status: 3, mediaType: 'tv', requests: [{ id: 556, status: 2, is4k: false, requestedBy: { id: seerrUser }, seasons: [{ seasonNumber: 2 }] }, { id: 557, status: 2, is4k: false, requestedBy: { id: seerrUser }, seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }] }] } }),
      '/api/v1/movie/900002': () => ({ ...(seerrFixture('movie-ashfall-processing') as object), mediaInfo: { id: 12, tmdbId: 900002, status: 3, mediaType: 'movie', requests: [...requests(777), ...requests(778, false)] } }),
    },
  });
  process.env.ALTMOUNT_URL = `${arrUrl}/alt`;
  process.env.ALTMOUNT_API_KEY = 'alt-key';
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-b14c-')), WEB_DIR: '/nonexistent',
    RADARR_URL: `${arrUrl}/radarr`, RADARR_API_KEY: 'radarr-key', SONARR_URL: `${arrUrl}/sonarr`, SONARR_API_KEY: 'sonarr-key',
  });
  const built = await buildApp(cfg);
  app = built.app;
  catalog = built.catalog!;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  seerrUser = catalog.sessions.get(sid)!.seerrUserId ?? 0;
});
afterAll(async () => {
  delete process.env.ARR_TRUTH_SEC;
  delete process.env.ALTMOUNT_URL;
  delete process.env.ALTMOUNT_API_KEY;
  await app?.close();
  await fakes?.close();
  await arr?.close();
});

describe('Cancel a whole show (no episode id): everything the request created, nothing the library had', () => {
  it('stops searches, drops queue rows, un-monitors, deletes the fresh import; keeps the library\'s episodes and old files', async () => {
    reset();
    const a = arrCalls.length;
    const r = await cancel({ titleId: 'tmdb-tv-900101' });
    expect(r).toMatchObject({ ok: true, kept: false, unmonitored: true, fileDeleted: true, filesDeleted: 1, queueRemoved: 3, searchesStopped: 3, keptInLibrary: 3 });
    // un-monitored: exactly the episodes that were wanted and are not in the library (S1E4, S1E5, S2E1, S2E2), never S1E1-3
    expect(arrCalls.slice(a).find((c) => c.method === 'PUT' && c.path === '/api/v3/episode/monitor')?.body).toEqual({ episodeIds: [5104, 5105, 5201, 5202], monitored: false });
    expect(st.episodes.filter((e) => e.monitored).map((e) => e.id)).toEqual([5101, 5102, 5103]);
    // the running searches of this show (episode, season, series), not another show's, not a library episode's, not RssSync
    expect(st.commands.map((c) => c.id)).toEqual([4, 5, 6, 7]);
    // the queue rows of this show: single episodes and the season pack; another show's row stays; removed from the client, not blocklisted
    expect(st.queue.map((q) => q.id)).toEqual([34]);
    const qd = arrCalls.slice(a).filter((c) => c.method === 'DELETE' && c.path.startsWith('/api/v3/queue/'));
    expect(qd).toHaveLength(3);
    for (const c of qd) expect(c.query).toEqual({ removeFromClient: 'true', blocklist: 'false', skipRedownload: 'true' });
    // only the fresh import is deleted: the library's files and the old one Jellyfin does not list (not this request's) stay
    expect(st.files.map((f) => f.id).sort()).toEqual([101, 102, 103, 106]);
    expect(catalog.state.audit.list({ limit: 20 }).find((x) => x.action === 'prepare.cancel')).toMatchObject({ target: 'tmdb-tv-900101', ok: true });
    expect(problems).toEqual([]);
  });

  it('one season only: the other season\'s episodes stay as they were', async () => {
    reset();
    const r = await cancel({ titleId: 'tmdb-tv-900101', season: 2 });
    expect(r).toMatchObject({ ok: true, unmonitored: true, filesDeleted: 1, queueRemoved: 1, searchesStopped: 2 });
    expect(st.episodes.filter((e) => e.monitored).map((e) => e.id)).toEqual([5101, 5102, 5103, 5104, 5105]); // season 1 untouched
    expect(st.queue.map((q) => q.id)).toEqual([31, 32, 34]);
    expect(st.commands.map((c) => c.id)).toEqual([1, 4, 5, 6, 7]);
  });

  it('cancelling again is harmless (nothing left to stop) and repeats nothing destructive', async () => {
    reset();
    await cancel({ titleId: 'tmdb-tv-900101' });
    const a = arrCalls.length;
    const r = await cancel({ titleId: 'tmdb-tv-900101' });
    expect(r).toMatchObject({ ok: true, unmonitored: false, filesDeleted: 0, queueRemoved: 0, searchesStopped: 0 });
    expect(writes(a)).toEqual([]);
  });

  it('a show nothing of which is in the library: this profile\'s open Seerr request is withdrawn too (another profile\'s is not)', async () => {
    reset();
    for (const e of st.episodes) e.hasFile = false;
    const before = fakes.state.seerrDeleted.requests.length;
    const r = await cancel({ titleId: 'tmdb-tv-900303' });
    expect(r.ok).toBe(true);
    expect(r.keptInLibrary).toBe(0);
    expect(r.requestsWithdrawn).toBe(1);
    expect(fakes.state.seerrDeleted.requests.slice(before)).toEqual([555]);
  });
});

describe('Cancel while the library can’t be read', () => {
  const tryCancel = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/prepare/cancel', headers: H(), payload });
  /** Jellyfin fails this many times when asked for a show's episodes */
  const failing = async (times: number, run: () => Promise<void>) => {
    const real = catalog.jf.episodes;
    let left = times;
    catalog.jf.episodes = async (...a: Parameters<typeof real>) => {
      if (left-- > 0) throw new Error('Jellyfin is starting');
      return real.apply(catalog.jf, a);
    };
    try { await run(); } finally { catalog.jf.episodes = real; }
  };

  it('a show or an episode: says so and touches nothing (it used to take every episode for the request’s own)', async () => {
    reset();
    const a = arrCalls.length;
    await failing(99, async () => {
      for (const p of [{ titleId: 'tmdb-tv-900101' }, { titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-1-2' }]) {
        const r = await tryCancel(p);
        expect(r.statusCode).toBe(503);
        expect(r.json().error).toMatch(/nothing was cancelled/);
      }
    });
    expect(writes(a)).toEqual([]);
  });

  it('one missed answer is asked again', async () => {
    reset();
    await failing(1, async () => { expect(await cancel({ titleId: 'tmdb-tv-900101' })).toMatchObject({ keptInLibrary: 3 }); });
  });

  it('Jellyfin gone quiet right after an import: the library is what it was, not empty', async () => {
    const before = (await catalog.tmdbIndex(true)).map.size;
    expect(before).toBeGreaterThan(0);
    await catalog.triggerScan('movie', 0);
    const read = catalog.jf.tmdbIndex;
    catalog.jf.tmdbIndex = async () => { throw new Error('Jellyfin is busy'); };
    try { expect((await catalog.tmdbIndex()).map.size).toBe(before); } finally { catalog.jf.tmdbIndex = read; }
  });

  it('a film, before the library was ever read: its file stays', async () => {
    reset();
    const c = catalog as unknown as { index: unknown; lastIdx: unknown };
    const [index, last, read] = [c.index, c.lastIdx, catalog.jf.tmdbIndex];
    c.index = c.lastIdx = undefined;
    catalog.jf.tmdbIndex = async () => { throw new Error('Jellyfin is starting'); };
    const a = arrCalls.length;
    try { expect((await tryCancel({ titleId: 'tmdb-movie-900002' })).statusCode).toBe(503); } finally { c.index = index; c.lastIdx = last; catalog.jf.tmdbIndex = read; }
    expect(writes(a)).toEqual([]);
  });
});

describe('Cancel one episode and a film (unchanged behaviour, now with the Seerr request withdrawn for films)', () => {
  it('one episode that is not in the library: its search, queue row and monitoring go; the others stay', async () => {
    reset();
    const r = await cancel({ titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-1-4' });
    expect(r).toMatchObject({ ok: true, unmonitored: true, queueRemoved: 1 });
    expect(st.episodes.find((e) => e.id === 5104)!.monitored).toBe(false);
    expect(st.episodes.find((e) => e.id === 5105)!.monitored).toBe(true);
    expect(st.queue.map((q) => q.id)).toEqual([32, 33, 34]);
  });
  it('an episode the library lists is kept: nothing is touched', async () => {
    reset();
    const a = arrCalls.length;
    expect(await cancel({ titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-1-2' })).toMatchObject({ ok: true, kept: true });
    expect(await cancel({ titleId: 'tmdb-tv-900101', episodeId: `jfep-${IDS.lowtide}` })).toMatchObject({ ok: true, kept: true });
    expect(writes(a)).toEqual([]);
  });
  it('a film not in the library: Radarr un-monitored, search stopped, queue row removed, file deleted, this profile\'s Seerr request withdrawn', async () => {
    reset();
    const before = fakes.state.seerrDeleted.requests.length;
    const r = await cancel({ titleId: 'tmdb-movie-900002' });
    expect(r).toMatchObject({ ok: true, unmonitored: true, queueRemoved: 1, fileDeleted: true, searchesStopped: 1, requestsWithdrawn: 1 });
    expect(st.radarrQueue).toEqual([]);
    expect(st.radarrCommands).toEqual([]);
    expect(fakes.state.seerrDeleted.requests.slice(before)).toEqual([777]);
  });
  it('a film: Radarr\'s queue delete carries removeFromClient=true and no blocklist, and the client\'s slot goes with it', async () => {
    reset();
    st.alt = [slot('nzo_m1', 0), slot('nzo_other', 1)];
    const a = arrCalls.length;
    const r = await cancel({ titleId: 'tmdb-movie-900002' });
    const qd = arrCalls.slice(a).filter((c) => c.app === 'radarr' && c.method === 'DELETE' && c.path.startsWith('/api/v3/queue/'));
    expect(qd).toHaveLength(1);
    expect(qd[0]!.query).toEqual({ removeFromClient: 'true', blocklist: 'false', skipRedownload: 'true' });
    expect(st.alt.map((x) => x.nzo_id)).toEqual(['nzo_other']);
    expect(r.clientRemoved ?? 0).toBe(0); // the arr already did it: nothing left for the direct clean-up
  });
  it('a client that ignores the arr\'s delete, and a grab the arr has not queued yet: AltMount\'s own queue is cleaned for THIS item only', async () => {
    reset();
    st.clientIgnoresDelete = true;
    st.radarrHistory = [{ eventType: 'grabbed', date: new Date().toISOString(), downloadId: 'nzo_m2' }, { eventType: 'grabbed', date: OLD, downloadId: 'nzo_old' }];
    st.alt = [slot('nzo_m1', 0), slot('nzo_m2', 1), slot('nzo_other', 2), slot('nzo_old', 3)];
    altCalls.length = 0;
    const r = await cancel({ titleId: 'tmdb-movie-900002' });
    expect(r).toMatchObject({ ok: true, queueRemoved: 1, clientRemoved: 2 });
    // nzo_other belongs to no item of this request; nzo_old was grabbed long ago (not part of this request)
    expect(st.alt.map((x) => x.nzo_id)).toEqual(['nzo_other', 'nzo_old']);
    expect(altCalls.filter((c) => c.startsWith('queue:delete'))).toEqual(['queue:delete=nzo_m1,nzo_m2']);
  });
  it('one episode and a whole show: a grab Sonarr has not queued yet is removed from AltMount; a library episode\'s download and other shows\' are not', async () => {
    reset();
    const fresh = new Date().toISOString();
    const hist = () => [{ eventType: 'grabbed', date: fresh, downloadId: 'nzo_e4', episodeId: 5104 }, { eventType: 'grabbed', date: fresh, downloadId: 'nzo_lib', episodeId: 5101 }];
    st.clientIgnoresDelete = true;
    st.sonarrHistory = hist();
    st.alt = [slot('nzo_e4', 0), slot('nzo_lib', 1), slot('nzo_other', 2)];
    const e = await cancel({ titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-1-4' });
    expect(e).toMatchObject({ ok: true, clientRemoved: 1 });
    expect(st.alt.map((x) => x.nzo_id)).toEqual(['nzo_lib', 'nzo_other']);
    reset();
    st.clientIgnoresDelete = true;
    st.sonarrHistory = hist();
    st.alt = [slot('nzo_e4', 0), slot('nzo_lib', 1), slot('nzo_other', 2)];
    const s = await cancel({ titleId: 'tmdb-tv-900101' });
    expect(s).toMatchObject({ ok: true, clientRemoved: 1 });
    expect(st.alt.map((x) => x.nzo_id)).toEqual(['nzo_lib', 'nzo_other']);
  });
  it('no AltMount configured or an unreachable one: Cancel still completes (arr side only)', async () => {
    reset();
    const saved = catalog.altQueue;
    catalog.altQueue = undefined;
    st.alt = [slot('nzo_m1', 0)];
    st.clientIgnoresDelete = true;
    expect(await cancel({ titleId: 'tmdb-movie-900002' })).toMatchObject({ ok: true, queueRemoved: 1 });
    expect(st.alt).toHaveLength(1);
    catalog.altQueue = saved;
  });
  it('a film already in the library is kept', async () => {
    reset();
    expect(await cancel({ titleId: 'tmdb-movie-900001' })).toMatchObject({ ok: true, kept: true });
  });
  it('the watched / resume ledger is never touched by a cancel', async () => {
    const before = catalog.state.ledger.all().length;
    await cancel({ titleId: 'tmdb-tv-900101' });
    expect(catalog.state.ledger.all().length).toBe(before);
    expect(sonarr().every((c) => !c.path.includes('/progress'))).toBe(true);
    expect(problems).toEqual([]);
  });
});

describe('SEERR_WITHDRAW_ON_CANCEL (default OFF): cancelling one season also withdraws the profile\'s request for exactly that season', () => {
  it('off by default: the season is cancelled in Sonarr and the Seerr requests are left alone', async () => {
    reset();
    delete process.env.SEERR_WITHDRAW_ON_CANCEL;
    const before = fakes.state.seerrDeleted.requests.length;
    const r = await cancel({ titleId: 'tmdb-tv-900304', season: 2 });
    expect(r.ok).toBe(true);
    expect(r.requestsWithdrawn).toBe(0);
    expect(fakes.state.seerrDeleted.requests.length).toBe(before);
  });
  it('on: only the request that is for exactly that season is withdrawn; a request that also covers season 1 stays', async () => {
    reset();
    process.env.SEERR_WITHDRAW_ON_CANCEL = 'on';
    try {
      const before = fakes.state.seerrDeleted.requests.length;
      const r = await cancel({ titleId: 'tmdb-tv-900304', season: 2 });
      expect(r.requestsWithdrawn).toBe(1);
      expect(fakes.state.seerrDeleted.requests.slice(before)).toEqual([556]);
    } finally {
      delete process.env.SEERR_WITHDRAW_ON_CANCEL;
    }
  });
  it('on, but the library already holds episodes of that season: nothing is withdrawn (the season is not only a request)', async () => {
    reset();
    process.env.SEERR_WITHDRAW_ON_CANCEL = 'on';
    try {
      const before = fakes.state.seerrDeleted.requests.length;
      const r = await cancel({ titleId: 'tmdb-tv-900101', season: 1 }); // Jellyfin lists S1E1-3
      expect(r.requestsWithdrawn).toBe(0);
      expect(fakes.state.seerrDeleted.requests.length).toBe(before);
    } finally {
      delete process.env.SEERR_WITHDRAW_ON_CANCEL;
    }
  });
});

describe('No whole-show fetch (Edison, 8 Dec): a show / season request without an episode is ONE episode through Sonarr, never a Seerr request', () => {
  const run = async (body: Record<string, unknown>) => {
    const order: string[] = [];
    const real = catalog.getEpisode.bind(catalog);
    const seerrPosts = () => fakes.calls.filter((c) => c.server === 'seerr' && c.method === 'POST' && c.path === '/api/v1/request').length;
    const base = seerrPosts();
    (catalog as unknown as { getEpisode: unknown }).getEpisode = async (...a: Parameters<typeof catalog.getEpisode>) => {
      order.push(`episode ${a[2]} (${a[3]})`);
      return real(...a);
    };
    let status = 0;
    try {
      const res = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: body });
      status = res.statusCode;
    } finally {
      (catalog as unknown as { getEpisode: unknown }).getEpisode = real;
    }
    return { order, seerr: seerrPosts() - base, status };
  };
  it('a season: episode 1 of that season only, no Seerr request', async () => {
    reset();
    const r = await run({ titleId: 'tmdb-tv-900101', seasons: [3, 2] });
    expect(r.order).toEqual(['episode tmdbep-900101-2-1 (get)']);
    expect(r.seerr).toBe(0);
  });
  it('the whole show: S1E1 only (nothing watched yet), no Seerr request; the audit says what it became', async () => {
    reset();
    const r = await run({ titleId: 'tmdb-tv-900101' });
    expect(r.order).toEqual(['episode tmdbep-900101-1-1 (get)']);
    expect(r.seerr).toBe(0);
    expect(catalog.state.audit.list({ limit: 20 }).find((x) => x.action === 'request.show-as-episode')).toMatchObject({ target: 'tmdbep-900101-1-1', ok: true });
  });
  it('the Preparing poll without an episode follows the episode the request became', async () => {
    const seen: string[] = [];
    const real = catalog.episodeStatus.bind(catalog);
    (catalog as unknown as { episodeStatus: unknown }).episodeStatus = async (...a: Parameters<typeof catalog.episodeStatus>) => {
      seen.push(a[2]);
      return real(...a);
    };
    try {
      const res = await app.inject({ method: 'GET', url: '/api/status/tmdb-tv-900101?heal=1', headers: H() });
      expect(res.statusCode, res.body).toBe(200);
    } finally {
      (catalog as unknown as { episodeStatus: unknown }).episodeStatus = real;
    }
    expect(seen).toContain('tmdbep-900101-1-1');
  });
  it('a film still goes to Seerr as before', async () => {
    reset();
    const before = fakes.calls.filter((c) => c.server === 'seerr' && c.method === 'POST' && c.path === '/api/v1/request').length;
    await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900002' } });
    expect(fakes.calls.filter((c) => c.server === 'seerr' && c.method === 'POST' && c.path === '/api/v1/request').length - before).toBe(1);
  });
});
