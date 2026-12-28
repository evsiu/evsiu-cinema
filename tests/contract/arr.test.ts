// Round 8 (8C) · live features against fake upstreams through the real BFF:
//   - honest Preparing states from fake Radarr/Sonarr. Every request the BFF makes is checked against the published
//     OpenAPI specs (path + declared query parameters + X-Api-Key), and every fake response is validated against the
//     spec's response schema, so the parser reads the shapes Radarr/Sonarr really send;
//   - "Notify me when it's ready" → watcher → in-app notification + an encrypted Web Push (decrypted here);
//   - ratings for a title not on the NAS persist across a BFF restart (state DB, not memory);
//   - Leaving Soon from a fake Maintainerr (collections API, shaped per Maintainerr@ad3911b8 source);
//   - Sports fixtures from a fake Sportarr (/api/calendar, shaped per Sportarr@66bbf979 source).
import { createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from 'ajv';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StatusResponse } from '../../shared/api';
import type { AppNotification, HomeData, SportsEvent, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig, type Config } from '../../server/src/config';
import type { Round8 } from '../../server/src/routes/status-notify';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

type Spec = { paths: Record<string, Record<string, { parameters?: { name: string; in: string }[] }>>; components: { schemas: Record<string, unknown> } };
const spec = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/${f}`, import.meta.url), 'utf8')) as Spec;
const SPECS = { radarr: spec('radarr-openapi.json'), sonarr: spec('sonarr-openapi.json') };
const ajv = new Ajv({ strict: false, allErrors: true, logger: false });
/** OAS 3.0 → JSON Schema: `nullable` (with or without a type) becomes "or null" (as deploy/setup's validator does) */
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
  // The generated spec types CommandResource.body as the base `Command` (additionalProperties: false), but the API
  // serializes the concrete command: a MoviesSearch body carries movieIds, a SeriesSearch body seriesId — which is
  // exactly what Radarr's / Sonarr's own UIs match running commands on. Only that one schema is relaxed.
  c.schemas.Command = { ...c.schemas.Command, additionalProperties: true };
  ajv.addSchema({ $id: `${k}#`, components: c });
}
const compiled = new Map<string, ReturnType<typeof ajv.compile>>();
const valid = (app: 'radarr' | 'sonarr', schema: unknown, body: unknown): string | null => {
  const key = JSON.stringify(schema);
  let v = compiled.get(key);
  if (!v) compiled.set(key, (v = ajv.compile(schema as object)));
  return v(body) ? null : `${app}: ${ajv.errorsText(v.errors)}`;
};
const ref = (app: 'radarr' | 'sonarr', name: string) => ({ $ref: `${app}#/components/schemas/${name}` });
const arrOf = (app: 'radarr' | 'sonarr', name: string) => ({ type: 'array', items: ref(app, name) });

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

// ---------- the fake Radarr / Sonarr ----------
type Scenario = 'searching' | 'no-releases' | 'indexers-down' | 'downloading' | 'import-blocked' | 'client-down';
let scenario: Scenario = 'searching';
const arrCalls: { app: 'radarr' | 'sonarr'; method: string; path: string; query: Record<string, string[]>; apiKey?: string }[] = [];
const responseErrors: string[] = [];

function radarrState() {
  const movie = { id: 31, tmdbId: 900002, title: 'Ashfall', hasFile: false, monitored: true };
  const cmd = (status: string, message: string) => [{ id: 7, name: 'MoviesSearch', commandName: 'Movie Search', message, body: { movieIds: [31], sendUpdatesToClient: true }, priority: 'normal', status, queued: iso(60_000), started: iso(59_000), ended: status === 'completed' ? iso(50_000) : null, trigger: 'manual' }];
  const health =
    scenario === 'indexers-down'
      ? [{ id: 1, source: 'IndexerStatusCheck', type: 'error', message: 'All indexers are unavailable due to failures', wikiUrl: 'https://wiki.servarr.com/radarr/system#indexers-are-unavailable-due-to-failures' }]
      : scenario === 'client-down'
        ? [{ id: 2, source: 'DownloadClientCheck', type: 'error', message: 'Unable to communicate with NzbDav', wikiUrl: 'https://wiki.servarr.com/radarr/system#download-clients-are-unavailable' }]
        : [];
  const queueItem = (o: Record<string, unknown>) => ({ id: 91, movieId: 31, title: 'Ashfall.2026.2160p.WEB-DL', size: 9_000_000_000, sizeleft: 3_600_000_000, timeleft: '00:04:10', added: iso(120_000), protocol: 'usenet', downloadClient: 'NzbDav', downloadId: 'SABnzbd_nzo_1', indexer: 'NZBgeek', statusMessages: [], ...o });
  const queue =
    scenario === 'downloading'
      ? [queueItem({ status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading' })]
      : scenario === 'import-blocked'
        ? [queueItem({ status: 'completed', sizeleft: 0, trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked', statusMessages: [{ title: 'Ashfall.2026.2160p.WEB-DL', messages: ['No files found are eligible for import'] }] })]
        : [];
  const commands = scenario === 'no-releases' ? cmd('completed', 'Completed search for 1 movies. 0 reports downloaded.') : cmd('started', 'Searching indexers for [Ashfall]. 3 active indexers');
  return { movie, health, queue, commands };
}

let arr: FastifyInstance;
let arrUrl = '';
let side: FastifyInstance; // Maintainerr + Sportarr
let sideUrl = '';
const sideCalls: { path: string; apiKey?: string }[] = [];

async function startArr() {
  arr = Fastify();
  arr.addHook('onRequest', async (req) => {
    const u = new URL(req.url, 'http://x');
    const [, app, ...rest] = u.pathname.split('/');
    const query: Record<string, string[]> = {};
    for (const [k, v] of u.searchParams) (query[k] ??= []).push(v);
    arrCalls.push({ app: app as 'radarr' | 'sonarr', method: req.method, path: `/${rest.join('/')}`, query, apiKey: req.headers['x-api-key'] as string | undefined });
  });
  const send = (app: 'radarr' | 'sonarr', schema: unknown, body: unknown) => {
    const e = valid(app, schema, body);
    if (e) responseErrors.push(e);
    return body;
  };
  for (const app of ['radarr', 'sonarr'] as const) {
    arr.get(`/${app}/api/v3/tag`, async () => []);
    arr.get(`/${app}/api/v3/health`, async () => send(app, arrOf(app, 'HealthResource'), app === 'radarr' ? radarrState().health : []));
    arr.get(`/${app}/api/v3/command`, async () =>
      send(app, arrOf(app, 'CommandResource'), app === 'radarr' ? radarrState().commands : [{ id: 8, name: 'SeriesSearch', message: 'Series search completed. 0 reports downloaded.', body: { seriesId: 41 }, priority: 'normal', status: 'completed', queued: iso(60_000), started: iso(59_000), ended: iso(55_000), trigger: 'manual' }]),
    );
  }
  arr.get('/radarr/api/v3/movie', async (req) => {
    const q = new URL(req.url, 'http://x').searchParams;
    const m = radarrState().movie;
    // (round 9: without ?tmdbId Radarr lists every movie — the BFF's availability truth index reads that)
    return send('radarr', arrOf('radarr', 'MovieResource'), !q.get('tmdbId') || q.get('tmdbId') === String(m.tmdbId) ? [m] : []);
  });
  arr.get('/radarr/api/v3/queue', async () => {
    const records = radarrState().queue;
    return send('radarr', ref('radarr', 'QueueResourcePagingResource'), { page: 1, pageSize: 20, sortKey: 'timeleft', sortDirection: 'ascending', totalRecords: records.length, records });
  });
  arr.get('/radarr/api/v3/history/movie', async () => send('radarr', arrOf('radarr', 'HistoryResource'), scenario === 'downloading' ? [{ id: 1, movieId: 31, sourceTitle: 'Ashfall.2026.2160p.WEB-DL', date: iso(100_000), eventType: 'grabbed', downloadId: 'SABnzbd_nzo_1', data: {} }] : []));
  arr.get('/sonarr/api/v3/series', async () => send('sonarr', arrOf('sonarr', 'SeriesResource'), [{ id: 41, tvdbId: 7001, tmdbId: 900101, title: 'Low Tide', monitored: true }]));
  arr.get('/sonarr/api/v3/queue', async () => send('sonarr', ref('sonarr', 'QueueResourcePagingResource'), { page: 1, pageSize: 50, totalRecords: 0, records: [] }));
  arr.get('/sonarr/api/v3/history/series', async () => send('sonarr', arrOf('sonarr', 'HistoryResource'), []));
  await arr.listen({ port: 0, host: '127.0.0.1' });
  arrUrl = `http://127.0.0.1:${(arr.server.address() as AddressInfo).port}`;

  side = Fastify();
  side.addHook('onRequest', async (req) => void sideCalls.push({ path: req.url, apiKey: req.headers['x-api-key'] as string | undefined }));
  // Maintainerr (collections.controller.ts): GET /api/collections, GET /api/collections/media?collectionId=
  side.get('/maintainerr/api/collections', async () => [
    { id: 1, title: 'Movies — on demand', isActive: true, deleteAfterDays: 30, type: 'movie', libraryId: 'lib1', arrAction: 0, media: [], mediaCount: 1 },
    { id: 2, title: 'Shows — old seasons', isActive: true, deleteAfterDays: 7, type: 'season', libraryId: 'lib2', arrAction: 0, media: [], mediaCount: 1 },
    { id: 3, title: 'Inactive', isActive: false, deleteAfterDays: 1, type: 'movie', libraryId: 'lib1', arrAction: 0, media: [], mediaCount: 0 },
  ]);
  side.get<{ Querystring: { collectionId: string } }>('/maintainerr/api/collections/media', async (req) =>
    req.query.collectionId === '1'
      ? [{ id: 11, collectionId: 1, mediaServerId: J.IDS.meridian, tmdbId: 900001, addDate: new Date(NOW - 25 * 86_400_000).toISOString(), isManual: false }]
      : req.query.collectionId === '2'
        ? [{ id: 12, collectionId: 2, mediaServerId: J.IDS.ep1, tvdbId: 7001, addDate: new Date(NOW - 5 * 86_400_000).toISOString(), isManual: false }]
        : [],
  );
  // Sportarr (SearchAndCalendarEndpoints.cs): GET /api/calendar?start&end → EventResponse[]
  side.get('/sportarr/api/calendar', async () => [
    { id: 501, title: 'Arsenal vs Chelsea', sport: 'Soccer', leagueName: 'English Premier League', homeTeamName: 'Arsenal', awayTeamName: 'Chelsea', eventDate: new Date(NOW + 20 * 3600_000).toISOString().replace('Z', ''), broadcast: 'NBC', monitored: true, hasFile: false },
    { id: 502, title: 'Old final', sport: 'Soccer', leagueName: 'UEFA', eventDate: new Date(NOW - 5 * 86_400_000).toISOString(), monitored: true, hasFile: false },
  ]);
  await side.listen({ port: 0, host: '127.0.0.1' });
  sideUrl = `http://127.0.0.1:${(side.server.address() as AddressInfo).port}`;
}

// ---------- the BFF ----------
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: { status: unknown; episodeStatus: unknown };
let cfg: Config;
let sid = '';
const pushes: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
const H = () => ({ 'x-evsiu-session': sid });

const fetchImpl: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('https://fcm.googleapis.com/')) {
    pushes.push({ url, headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {})), body: Buffer.from(init!.body as Uint8Array) });
    return new Response(null, { status: 201 });
  }
  return fetch(input, init);
};

async function boot() {
  const built = await buildApp(cfg, { fetchImpl });
  app = built.app;
  catalog = built.catalog as unknown as typeof catalog;
  await app.ready();
  sid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.edison, pin: '1234' } })).json() as { session: string }).session;
}

beforeAll(async () => {
  await startArr();
  fakes = await startFakes();
  process.env.MAINTAINERR_URL = `${sideUrl}/maintainerr`;
  process.env.SPORTARR_URL = `${sideUrl}/sportarr`;
  process.env.SPORTARR_API_KEY = 'sp-key';
  process.env.NOTIFY_EVERY_SEC = '3600';
  const cacheDir = mkdtempSync(join(tmpdir(), 'c8-arr-'));
  cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent',
    HEADSTORE_DIR: join(cacheDir, 'heads'), HEADSTORE_GB: '1', RADARR_URL: `${arrUrl}/radarr`, RADARR_API_KEY: 'rk', SONARR_URL: `${arrUrl}/sonarr`, SONARR_API_KEY: 'sk', LAN_CIDRS: '127.0.0.0/8',
  });
  await boot();
});
afterAll(async () => {
  for (const k of ['MAINTAINERR_URL', 'SPORTARR_URL', 'SPORTARR_API_KEY', 'NOTIFY_EVERY_SEC']) delete process.env[k];
  await app?.close();
  await fakes?.close();
  await arr?.close();
  await side?.close();
});

const status = async (): Promise<StatusResponse> => (await app.inject({ method: 'GET', url: '/api/status/tmdb-movie-900002', headers: H() })).json();
const waitStage = async (stage: string) => {
  // a real BFF caches arr reads (3 s; health 30 s): start each scenario from a clean cache
  (app as unknown as { round8: Round8 }).round8.arr.flush();
  let s = await status();
  // the BFF caches arr reads for 3 s; a scenario change shows within that
  for (let i = 0; i < 40 && s.event.stage !== stage; i++) {
    await new Promise((r) => setTimeout(r, 150));
    s = await status();
  }
  return s;
};

describe('Preparing: Radarr/Sonarr states through /api/status', () => {
  beforeAll(async () => {
    await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900002' } });
    // Seerr says "processing" with no download yet (the search is Radarr's business)
    fakes.state.ashfallPolls = ['movie-ashfall-processing'];
  });

  it('searching: the search command is running on 3 indexers', async () => {
    scenario = 'searching';
    const s = await waitStage('searching');
    expect(s.event).toMatchObject({ step: 'searching', stage: 'searching', stalled: false, message: 'Searching 3 indexers' });
    // honest-progress payload (additive): the stage id, the indexer count, the server's quiet-time clock
    expect(s.event).toMatchObject({ stageId: 'searching', indexers: 3 });
    expect(typeof s.event.idleMs).toBe('number');
    expect(s.event.retries).toBeUndefined();
  });

  it('no releases: the search finished with 0 reports → stalled, honest message', async () => {
    scenario = 'no-releases';
    const s = await waitStage('no-releases');
    expect(s.event).toMatchObject({ step: 'searching', stalled: true });
    expect(s.event.message).toMatch(/No release found/);
  });

  it('indexers down: IndexerStatusCheck error → stalled', async () => {
    scenario = 'indexers-down';
    const s = await waitStage('indexers-down');
    expect(s.event.stalled).toBe(true);
    expect(s.event.message).toContain('Search is down');
  });

  it('download client down (NzbDav) → stalled', async () => {
    scenario = 'client-down';
    const s = await waitStage('downloader-down');
    expect(s.event.stalled).toBe(true);
  });

  it('downloading: % and ETA from the queue', async () => {
    scenario = 'downloading';
    const s = await waitStage('downloading');
    expect(s.event).toMatchObject({ stage: 'downloading', etaSec: 250, stalled: false });
    expect(s.event.message).toContain('60%');
    // honest-progress payload: real bytes as sub-progress, the source (indexer, size, protocol; never a URL or key)
    expect(s.event).toMatchObject({ stageId: 'fetching', sub: { kind: 'bytes', done: 5_400_000_000, total: 9_000_000_000 }, source: { indexer: 'NZBgeek', sizeBytes: 9_000_000_000, protocol: 'usenet' } });
    expect(JSON.stringify(s.event)).not.toMatch(/apikey|SABnzbd_nzo/i);
  });

  it('import blocked: the reason from statusMessages', async () => {
    scenario = 'import-blocked';
    const s = await waitStage('import-blocked');
    expect(s.event).toMatchObject({ step: 'library', stalled: true });
    expect(s.event.message).toContain('No files found are eligible for import');
  });

  it('every Radarr/Sonarr request is a spec operation with declared query parameters and the API key; every fake response matched the spec', () => {
    const reads = arrCalls.filter((c) => c.path !== '/api/v3/tag');
    expect(reads.length).toBeGreaterThan(5);
    for (const c of reads) {
      // one film or show is read by its id (/movie/31 = the spec's /movie/{id}); on a slow machine a search's question for it lands in this list
      const paths = SPECS[c.app].paths;
      const op = (paths[c.path] ?? paths[c.path.replace(/\/\d+$/, '/{id}')])?.[c.method.toLowerCase()];
      expect(op, `${c.app} ${c.method} ${c.path}`).toBeTruthy();
      const declared = new Set((op!.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name));
      for (const k of Object.keys(c.query)) expect(declared.has(k), `${c.app} ${c.path} ?${k}`).toBe(true);
      expect(c.apiKey).toBe(c.app === 'radarr' ? 'rk' : 'sk');
    }
    // the queue is filtered to this movie (movieIds, an array parameter)
    expect(reads.some((c) => c.path === '/api/v3/queue' && c.query.movieIds?.[0] === '31')).toBe(true);
    expect(responseErrors, responseErrors.join('\n')).toEqual([]);
  });

  it('GET /api/prepare/weights: seed weights (flagged) until this server has finished preparations; needs a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/prepare/weights' })).statusCode).toBe(401);
    const w = (await app.inject({ method: 'GET', url: '/api/prepare/weights', headers: H() })).json() as Record<string, { from: string; samples: number; sec: Record<string, number> }>;
    for (const k of ['movie', 'episode', 'season', 'show']) expect(w[k]).toMatchObject({ from: 'seed', samples: 0 });
    expect(Object.keys(w.episode!.sec)).toEqual(['request', 'adding', 'searching', 'chosen', 'fetching', 'importing', 'library', 'verifying']);
    expect((w as unknown as { seedBasis: string }).seedBasis).toMatch(/median of \d+ finished preparations on the NAS/);
  });

  it('Sonarr: a series search that found nothing → no releases', async () => {
    const r8 = (app as unknown as { round8: Round8 }).round8;
    const snap = await r8.arr.snapshot('tv', 900101);
    expect(snap).toMatchObject({ app: 'sonarr', known: true });
    expect(snap!.search?.message).toContain('0 reports downloaded');
  });
});

describe('Notify me when it’s ready → in-app + Web Push', () => {
  it('watch → ready → a notification for this profile and an encrypted push to its browser', async () => {
    const ua = createECDH('prime256v1');
    const uaPub = ua.generateKeys();
    const auth = randomBytes(16);
    const key = (await app.inject({ method: 'GET', url: '/api/push/key', headers: H() })).json() as { publicKey: string };
    expect(Buffer.from(key.publicKey, 'base64url').length).toBe(65);
    // only browser push services
    expect((await app.inject({ method: 'POST', url: '/api/push/subscribe', headers: H(), payload: { endpoint: 'https://192.168.1.1/x', keys: { p256dh: uaPub.toString('base64url'), auth: auth.toString('base64url') } } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/push/subscribe', headers: H(), payload: { endpoint: 'https://fcm.googleapis.com/fcm/send/c8', keys: { p256dh: uaPub.toString('base64url'), auth: auth.toString('base64url') } } })).statusCode).toBe(200);
    const r = (await app.inject({ method: 'POST', url: '/api/notify', headers: H(), payload: { titleId: 'tmdb-movie-900002', title: 'Ashfall' } })).json();
    expect(r).toEqual({ ok: true, push: true });
    const r8 = (app as unknown as { round8: Round8 }).round8;
    // still preparing: nothing yet
    expect(await r8.checkWatches()).toBe(0);
    // it lands in the library
    fakes.state.ashfallPolls = ['movie-ashfall-available'];
    let n = 0;
    for (let i = 0; i < 5 && !n; i++) n = await r8.checkWatches();
    expect(n).toBe(1);
    const list = (await app.inject({ method: 'GET', url: '/api/notifications', headers: H() })).json() as AppNotification[];
    expect(list[0]).toMatchObject({ titleId: 'tmdb-movie-900002', message: 'Ashfall is ready to watch', read: false });
    // the push: aes128gcm, VAPID, decryptable by the browser's keys
    expect(pushes).toHaveLength(1);
    expect(pushes[0].headers['content-encoding']).toBe('aes128gcm');
    expect(pushes[0].headers.authorization).toMatch(/^vapid t=.+, k=/);
    const b = pushes[0].body;
    const asPub = b.subarray(21, 21 + b[20]);
    const shared = (() => {
      const e = createECDH('prime256v1');
      e.setPrivateKey(ua.getPrivateKey());
      return e.computeSecret(asPub);
    })();
    const h = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
    const ikm = h(h(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]));
    const prk = h(b.subarray(0, 16), ikm);
    const d = createDecipheriv('aes-128-gcm', h(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), h(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12));
    const ct = b.subarray(21 + b[20]);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    expect(JSON.parse(plain.subarray(0, plain.length - 1).toString())).toMatchObject({ title: 'Ready to watch', body: 'Ashfall is ready to watch', url: '/title/movie/tmdb-movie-900002' });
    // notified once, not on every tick
    expect(await r8.checkWatches()).toBe(0);
    await app.inject({ method: 'POST', url: '/api/notifications/read', headers: H() });
    expect(((await app.inject({ method: 'GET', url: '/api/notifications', headers: H() })).json() as AppNotification[])[0].read).toBe(true);
  });
});

describe('Notify me, for as long as the app keeps looking', () => {
  type Says = Record<string, 'searching' | 'failed' | 'ready'>;
  /** the round with the catalog answering as told, per title or episode */
  const round = async (says: Says) => {
    const cat = catalog;
    const was = { status: cat.status, episodeStatus: cat.episodeStatus };
    const answer = (id: string) => ({ titleId: 'tmdb-tv-900101', availability: { state: 'preparing' }, event: { step: says[id] ?? 'searching', progress: 0, message: '' } });
    cat.status = async (_s: unknown, id: string) => answer(id);
    cat.episodeStatus = async (_s: unknown, _t: string, id: string) => answer(id);
    try {
      return await (app as unknown as { round8: Round8 }).round8.checkWatches();
    } finally {
      Object.assign(cat, was);
    }
  };
  const ask = (episodeId?: string, title = 'Low Tide') => app.inject({ method: 'POST', url: '/api/notify', headers: H(), payload: { titleId: 'tmdb-tv-900101', episodeId, title, kind: 'show' } });
  const heard = async () => ((await app.inject({ method: 'GET', url: '/api/notifications', headers: H() })).json() as AppNotification[]).filter((n) => n.titleId === 'tmdb-tv-900101').map((n) => n.message);
  const [e4, e5] = ['tmdbep-900101-1-4', 'tmdbep-900101-1-5'];

  it('two episodes of one show are each announced, whichever comes first', async () => {
    await ask(e4, 'Episode 4');
    await ask(e5, 'Episode 5');
    await ask(e5, 'Episode 5');
    expect(await round({ [e5]: 'ready' })).toBe(1);
    expect(await round({ [e4]: 'ready', [e5]: 'ready' })).toBe(1);
    expect((await heard()).sort()).toEqual(['Episode 4 is ready to watch', 'Episode 5 is ready to watch']);
  });

  it('cancelling one episode leaves the reminder for the other', async () => {
    await ask(e4);
    await ask(e5);
    const r8 = (app as unknown as { round8: Round8 }).round8;
    const [profile] = r8.store.pendingWatches().map((w) => w.profile);
    r8.trackForget(profile!, 'tmdb-tv-900101', e4);
    expect(r8.store.pendingWatches().map((w) => w.episodeId)).toEqual([e5]);
    await app.inject({ method: 'DELETE', url: '/api/notify/tmdb-tv-900101', headers: H() });
    expect(r8.store.pendingWatches()).toEqual([]);
  });

  it('a title that could not be prepared is said once, and still announced when it is ready after all', async () => {
    await ask(undefined, 'Low Tide');
    const before = (await heard()).length;
    for (let i = 0; i < 3; i++) await round({ 'tmdb-tv-900101': 'failed' });
    expect((await heard()).length).toBe(before + 1);
    expect(await round({ 'tmdb-tv-900101': 'ready' })).toBe(1);
    expect((await heard()).filter((m) => m === 'Low Tide is ready to watch')).toHaveLength(1);
  });
});

describe('Leaving Soon (Maintainerr) and Sports fixtures (Sportarr)', () => {
  it('home gets a Leaving Soon row: the movie with its date, the show whose season is leaving', async () => {
    const home = (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).json() as HomeData;
    const row = home.rows.find((r) => r.id === 'leaving')!;
    expect(row).toBeTruthy();
    expect(row.items.map((i) => i.title.id)).toEqual(['tmdb-tv-900101', 'tmdb-movie-900001']);
    expect(row.items[0].caption).toMatch(/^Part leaving /);
    expect(row.items[1].caption).toMatch(/^Leaving /);
    expect(Date.parse(row.items[1].title.leavingOn!) - NOW).toBeGreaterThan(4.5 * 86_400_000);
    expect(sideCalls.some((c) => c.path === '/maintainerr/api/collections/media?collectionId=1')).toBe(true);
    expect(sideCalls.some((c) => c.path.includes('collectionId=3'))).toBe(false); // inactive collection not read
  });

  it('kids never see an adult title in Leaving Soon', async () => {
    const kid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.kids } })).json() as { session: string }).session;
    const home = (await app.inject({ method: 'GET', url: '/api/home', headers: { 'x-evsiu-session': kid } })).json() as HomeData;
    expect(home.rows.find((r) => r.id === 'leaving')).toBeUndefined(); // PG-13 + TV-MA
  });

  it('/api/sports adds Sportarr’s upcoming fixtures (UTC dates), drops finished ones without a file, sends the API key', async () => {
    const ev = (await app.inject({ method: 'GET', url: '/api/sports', headers: H() })).json() as SportsEvent[];
    const fx = ev.find((e) => e.id === 'sportarr-501')!;
    expect(fx).toMatchObject({ league: 'English Premier League', status: 'upcoming', title: 'Arsenal vs Chelsea' });
    expect(Math.abs(Date.parse(fx.startsAt) - (NOW + 20 * 3600_000))).toBeLessThan(2000);
    expect(ev.some((e) => e.id === 'sportarr-502')).toBe(false);
    const call = sideCalls.find((c) => c.path.startsWith('/sportarr/api/calendar?start='))!;
    expect(call.apiKey).toBe('sp-key');
  });
});

describe('Sports tab holds only real sports', () => {
  it('lists items from the Sports library only — library movies/shows (even genre-tagged Sports) never appear', async () => {
    const ev = (await app.inject({ method: 'GET', url: '/api/sports', headers: H() })).json() as SportsEvent[];
    const jf = ev.filter((e) => e.id.startsWith('jf-'));
    expect(jf.map((e) => e.id)).toEqual(['jf-sp-ep-1']);
    expect(jf[0]).toMatchObject({ league: 'Coastal Football League', status: 'replay' });
  });
});

describe('ratings persist in the state DB', () => {
  it('a rating for a title that is not on the NAS survives a BFF restart', async () => {
    // tmdb-movie-900077: not in the library, so Jellyfin can't hold it
    expect((await app.inject({ method: 'POST', url: '/api/rate', headers: H(), payload: { titleId: 'tmdb-movie-900077', rating: 'love' } })).statusCode).toBe(200);
    await app.close();
    await boot();
    const t = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900077', headers: H() })).json() as TitleDetail;
    expect(t.user?.rating).toBe('love');
    await app.inject({ method: 'POST', url: '/api/rate', headers: H(), payload: { titleId: 'tmdb-movie-900077', rating: null } });
    const t2 = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900077', headers: H() })).json() as TitleDetail;
    expect(t2.user?.rating).toBeUndefined();
  });
});

describe('Google Cast receivers may fetch /api/stream cross-origin', () => {
  it('CORS for Google receiver origins on /api/stream only', async () => {
    const r = await app.inject({ method: 'OPTIONS', url: '/api/stream/x/Videos/y/master.m3u8', headers: { origin: 'https://www.gstatic.com', 'access-control-request-method': 'GET' } });
    expect(r.statusCode).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe('https://www.gstatic.com');
    const evil = await app.inject({ method: 'GET', url: '/api/stream/x/Videos/y/master.m3u8', headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const api = await app.inject({ method: 'GET', url: '/api/home', headers: { ...H(), origin: 'https://www.gstatic.com' } });
    expect(api.headers['access-control-allow-origin']).toBeUndefined();
  });
});
