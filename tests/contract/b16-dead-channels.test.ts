// Dead-channel handling through the real BFF: a channel whose every stream is gone, or whose play keeps answering 5xx, is flagged `dead` in the
// guide (so it can be greyed and listed last); a tuner that fails once is retried once; a channel that plays again is cleared.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LiveChannel } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { HttpError } from '../../server/src/errors';
import { IDS, CHANNEL_IDS } from '../fixtures/jellyfin';
import { startFakeHlsOrigin, type FakeOrigin } from '../helpers/fake-hls-origin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
process.env.LIVE_PLAY_RETRY_MS = '5';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let origin: FakeOrigin;
let app: FastifyInstance;
let catalog: NonNullable<Awaited<ReturnType<typeof buildApp>>['catalog']>;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const guide = async (): Promise<LiveChannel[]> => {
  const r = await app.inject({ method: 'GET', url: '/api/live', headers: H() });
  expect(r.statusCode).toBe(200);
  const j = r.json();
  return (Array.isArray(j) ? j : j.channels) as LiveChannel[];
};
const desert = async () => (await guide()).find((c) => c.name === 'Desert 3');

beforeAll(async () => {
  fakes = await startFakes();
  origin = await startFakeHlsOrigin({ gone: { mode: 'dead404' }, gone2: { mode: 'dead404' } } as never);
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-deadch-')), WEB_DIR: '/nonexistent',
  });
  const realFetch = fetch;
  const fetchImpl = ((input: unknown, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const m = /^http:\/\/([a-z0-9]+)\.origin\.test(\/.*)?$/.exec(u);
    if (!m) return realFetch(input as never, init);
    return realFetch(`${origin.url}/${m[1]}${m[2] ?? ''}`, init).then((r) => (Object.defineProperty(r, 'url', { value: u }), r));
  }) as typeof fetch;
  ({ app, catalog } = (await buildApp(cfg, { fetchImpl })) as { app: FastifyInstance; catalog: NonNullable<Awaited<ReturnType<typeof buildApp>>['catalog']> });
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await origin?.close();
  await fakes?.close();
});

describe('dead channels (real BFF)', () => {
  it('a healthy guide has no dead channel', async () => {
    const ch = await desert();
    expect(ch).toBeTruthy();
    expect(ch!.dead).toBeFalsy();
  });

  it('every stream gone: the channel is flagged dead in the guide, and a stream that delivers clears it again', async () => {
    const urls = ['gone', 'gone2'].map((s) => `http://${s}.origin.test/master.m3u8`);
    catalog.liveDirect = () => urls[0];
    catalog.liveAlts = () => urls.slice(1);
    catalog.liveAvc = async () => urls[0];
    const play = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
    expect(play.statusCode).toBe(200);
    const master = await app.inject({ method: 'GET', url: play.json().url, headers: H() });
    expect(master.statusCode).toBe(503);
    expect((await desert())!.dead).toBe(true);
    // other channels are untouched
    expect((await guide()).filter((c) => c.dead).map((c) => c.name)).toEqual(['Desert 3']);
    catalog.channelHealth.ok('Desert 3');
    expect((await desert())!.dead).toBeFalsy();
  });

  it('a play that answers 5xx once is retried once; two plays that fail twice each mark the channel dead', async () => {
    const real = (catalog as unknown as { playOnce: (...a: unknown[]) => Promise<unknown> }).playOnce;
    let calls = 0;
    let failFirst = 1;
    (catalog as unknown as { playOnce: unknown }).playOnce = async (...a: unknown[]) => {
      calls++;
      if (failFirst > 0) { failFirst--; throw new HttpError(500, 'tuner busy'); }
      return real.apply(catalog, a);
    };
    try {
      const urls = ['http://gone.origin.test/master.m3u8'];
      catalog.liveDirect = () => urls[0];
      catalog.liveAlts = () => [];
      catalog.liveAvc = async () => urls[0];
      const ok = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(ok.statusCode).toBe(200);
      expect(calls).toBe(2); // one failure, one retry
      expect(catalog.channelHealth.isDead('Desert 3')).toBe(false);
      failFirst = 99;
      calls = 0;
      const bad = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(bad.statusCode).toBe(500);
      expect(calls).toBe(2);
      expect(catalog.channelHealth.isDead('Desert 3')).toBe(false); // one failed play = one strike
      const bad2 = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(bad2.statusCode).toBe(500);
      expect(catalog.channelHealth.isDead('Desert 3')).toBe(true);
      expect((await desert())!.dead).toBe(true);
    } finally {
      (catalog as unknown as { playOnce: unknown }).playOnce = real;
      catalog.channelHealth.ok('Desert 3');
    }
  });
});
