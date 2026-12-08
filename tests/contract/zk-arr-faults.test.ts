// Backlog 6 Nov, through the real BFF with a fault-injecting fake Radarr and a fake AltMount (SABnzbd API):
//   · a 503 / dropped connection from Radarr's queue while the Preparing screen polls does NOT flip the status to failed or reset the progress:
//     the last good state is held, marked degraded + stale, and Radarr is asked again with a backoff, not on every poll;
//   · only after a bounded window (ARR_DEGRADED_FAIL_SEC) the status fails, with a clear reason, and the first good read clears it;
//   · AltMount's queue failing keeps the last good queue position (marked stale) and never fails the preparation;
//   · the long-poll signature includes the AltMount queue position: a queue change releases a held poll at once, a poll with the signature of
//     the unchanged state is held.
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StatusResponse } from '../../shared/api';
import { statusSig } from '../../shared/prepare-stage';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import type { Round8 } from '../../server/src/routes/status-notify';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
let radarrFault: 'none' | '503' | 'drop' = 'none';
let altFault: 'none' | '503' = 'none';
let altSlots: { nzo_id: string; status: string; percentage: string; mb: string; mbleft: string; index: number }[] = [];
let arr: FastifyInstance;
let arrUrl = '';

async function startArr() {
  arr = Fastify();
  const movie = { id: 31, tmdbId: 900002, title: 'Ashfall', hasFile: false, monitored: true };
  arr.get('/radarr/api/v3/tag', async () => []);
  arr.get('/radarr/api/v3/health', async () => []);
  arr.get('/radarr/api/v3/command', async () => [{ id: 7, name: 'MoviesSearch', body: { movieIds: [31] }, status: 'completed', message: 'Completed search for 1 movies. 1 reports downloaded.', queued: iso(60_000), started: iso(59_000), ended: iso(50_000) }]);
  arr.get('/radarr/api/v3/movie', async () => [movie]);
  arr.get('/radarr/api/v3/queue', async (req, reply) => {
    if (radarrFault === '503') return reply.code(503).send({ error: 'busy' });
    if (radarrFault === 'drop') { req.raw.socket.destroy(); return reply; }
    const records = [{ id: 91, movieId: 31, title: 'Ashfall.2026.2160p', size: 10_000, sizeleft: 6_000, timeleft: '00:04:10', protocol: 'usenet', downloadClient: 'AltMount', downloadId: 'SABnzbd_nzo_1', indexer: 'NZBgeek', status: 'downloading', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok', statusMessages: [] }];
    return { page: 1, pageSize: 20, totalRecords: 1, records };
  });
  arr.get('/radarr/api/v3/history/movie', async (_req, reply) => (radarrFault === '503' ? reply.code(503).send({}) : [{ id: 1, movieId: 31, sourceTitle: 'Ashfall.2026.2160p', date: iso(100_000), eventType: 'grabbed', downloadId: 'SABnzbd_nzo_1', data: {} }]));
  arr.get('/sonarr/api/v3/series', async () => []);
  arr.get('/alt/sabnzbd/api', async (_req, reply) => (altFault === '503' ? reply.code(503).send({}) : { queue: { slots: altSlots } }));
  await arr.listen({ port: 0, host: '127.0.0.1' });
  arrUrl = `http://127.0.0.1:${(arr.server.address() as AddressInfo).port}`;
}

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const slot = (id: string, index: number) => ({ nzo_id: id, status: index === 0 ? 'Downloading' : 'Queued', percentage: '10', mb: '1000', mbleft: '900', index });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const poll = async (extra = ''): Promise<StatusResponse> => {
  (app as unknown as { round8: Round8 }).round8.arr.flush(); // (the BFF caches arr reads for 3 s)
  const r = await app.inject({ method: 'GET', url: `/api/status/tmdb-movie-900002${extra ? `?${extra}` : ''}`, headers: H() });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};

beforeAll(async () => {
  await startArr();
  fakes = await startFakes();
  process.env.ARR_TRUTH_SEC = '0';
  process.env.ARR_DEGRADED_FAIL_SEC = '2';
  process.env.ALTMOUNT_URL = `${arrUrl}/alt`;
  process.env.ALTMOUNT_API_KEY = 'alt-key';
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`,
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'zk-arr-')), WEB_DIR: '/nonexistent', RADARR_URL: `${arrUrl}/radarr`, RADARR_API_KEY: 'rk', SONARR_URL: `${arrUrl}/sonarr`, SONARR_API_KEY: 'sk', LAN_CIDRS: '127.0.0.0/8',
  });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.edison, pin: '1234' } })).json() as { session: string }).session;
  await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900002' } });
  fakes.state.ashfallPolls = ['movie-ashfall-processing'];
});
afterAll(async () => {
  for (const k of ['ARR_TRUTH_SEC', 'ARR_DEGRADED_FAIL_SEC', 'ALTMOUNT_URL', 'ALTMOUNT_API_KEY']) delete process.env[k];
  await app?.close();
  await fakes?.close();
  await arr?.close();
});

describe('Radarr transient failures while polling (real BFF, fault-injecting fake)', () => {
  it('a good poll first: downloading, measured, AltMount queue position', async () => {
    altSlots = [slot('nzo_0', 0), slot('nzo_1', 1)];
    const s = await poll();
    expect(s.event).toMatchObject({ step: 'found', stage: 'downloading', stageId: 'fetching', sub: { kind: 'bytes', done: 4000, total: 10_000 }, queue: { ahead: 1, total: 2 } });
    expect(s.event.degraded).toBeUndefined();
    expect(s.event.stale).toBeUndefined();
  });

  it('a 503 from Radarr keeps the last good state (stage, progress, bytes, queue) marked degraded + stale: not failed, not reset', async () => {
    const good = await poll();
    radarrFault = '503';
    const held = await poll();
    expect(held.event.step).not.toBe('failed');
    expect(held.event).toMatchObject({ step: good.event.step, stage: 'downloading', stageId: 'fetching', progress: good.event.progress, sub: { done: 4000, total: 10_000 }, stale: true, degraded: { source: 'arr', reason: 'Radarr answered 503' } });
    expect(held.event.degraded!.failsInSec).toBeGreaterThan(0);
    expect(held.availability.state).toBe('preparing');
  });

  it('polls during the backoff do not ask Radarr again (no hammering), and still answer with the held state', async () => {
    const arrStatus = (app as unknown as { round8: Round8 }).round8.arr;
    const before = arrStatus.counters.coreErrors;
    for (let i = 0; i < 4; i++) {
      const s = await poll();
      expect(s.event).toMatchObject({ stage: 'downloading', stale: true });
    }
    // (the status path asked Radarr's queue / movie at most once more in these four polls: the backoff is 1 s, then 2 s ...)
    expect(arrStatus.counters.coreErrors - before).toBeLessThanOrEqual(1);
  });

  it('a dropped connection is the same; after the bounded window the status fails with a clear reason and the progress it had', async () => {
    radarrFault = 'drop';
    let s = await poll();
    const deadline = Date.now() + 8000;
    while (s.event.step !== 'failed' && Date.now() < deadline) { await sleep(300); s = await poll(); }
    expect(s.event.step).toBe('failed');
    expect(s.event.message).toMatch(/Radarr hasn’t answered for \d+ seconds? \(/);
    expect(s.event.message).toMatch(/try again/i);
    expect(s.event.degraded).toMatchObject({ source: 'arr', failsInSec: 0 });
    expect(s.event.progress).toBeGreaterThan(0.3);
  });

  it('the first good read after that clears everything: downloading again, no degraded flag', async () => {
    radarrFault = 'none';
    let s = await poll();
    const deadline = Date.now() + 20_000; // (the backoff caps at 15 s; here it is at most a few seconds)
    while ((s.event.degraded || s.event.step === 'failed') && Date.now() < deadline) { await sleep(500); s = await poll(); }
    expect(s.event).toMatchObject({ step: 'found', stage: 'downloading', sub: { done: 4000 } });
    expect(s.event.degraded).toBeUndefined();
    expect(s.event.stale).toBeUndefined();
  }, 30_000);
});

describe('AltMount queue failures and the long-poll signature', () => {
  it('AltMount answering 503 keeps the last good queue position, marked stale; the preparation is not failed', async () => {
    altFault = 'none';
    altSlots = [slot('nzo_0', 0), slot('nzo_1', 1)];
    await sleep(1600); // (the queue read is cached 1.5 s)
    expect((await poll()).event.queue).toMatchObject({ ahead: 1, total: 2 });
    altFault = '503';
    await sleep(1600);
    const s = await poll();
    expect(s.event.step).toBe('found');
    expect(s.event).toMatchObject({ queue: { ahead: 1, total: 2 }, stale: true, degraded: { source: 'altmount' } });
    altFault = 'none';
  }, 15_000);

  it('a queue change releases a held poll at once; the unchanged state is held (the signature includes the queue)', async () => {
    altFault = 'none';
    altSlots = [slot('nzo_0', 0), slot('nzo_1', 1)];
    await sleep(5200); // let the AltMount backoff lapse and its cache expire
    const base = await poll();
    expect(base.event.queue).toMatchObject({ ahead: 1, total: 2 });
    expect(base.event.degraded).toBeUndefined();
    // 1. the signature of what the server has right now: the poll is held for the wait (1 s)
    const t0 = Date.now();
    const held = await poll(`wait=1&sig=${encodeURIComponent(statusSig(base.event))}`);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    expect(held.event.queue).toMatchObject({ ahead: 1 });
    // 2. the queue moves (the release in front finished): the old signature no longer matches, so the answer is immediate and carries the change
    altSlots = [slot('nzo_1', 0)];
    await sleep(1600);
    (app as unknown as { round8: Round8 }).round8.arr.flush();
    const t1 = Date.now();
    const woke = await poll(`wait=3&sig=${encodeURIComponent(statusSig(base.event))}`);
    expect(Date.now() - t1).toBeLessThan(700);
    expect(woke.event.queue).toMatchObject({ ahead: 0, total: 1 });
    // 3. what the OLD signature (step|progress|message) could see: unchanged, so it would have kept holding
    const oldSig = (e: StatusResponse['event']) => `${e.step}|${Math.round(e.progress * 100)}|${e.message}`;
    expect(oldSig(woke.event)).toBe(oldSig(base.event));
    expect(statusSig(woke.event)).not.toBe(statusSig(base.event));
  }, 20_000);
});
