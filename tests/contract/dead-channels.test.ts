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
// the plain relay (what remote plays and LIVE_REWIND=off use); the rewind store's start-up is tests/contract/live-rewind-relay.test.ts
process.env.LIVE_REWIND = 'off';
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

  it('a channel the picture check hid (its source shows only a "not available" card) answers "not on air" on a press, never plays that card, and asks the check to look again', async () => {
    const real = (catalog as unknown as { playOnce: (...a: unknown[]) => Promise<unknown> }).playOnce;
    let calls = 0;
    (catalog as unknown as { playOnce: unknown }).playOnce = async (...a: unknown[]) => { calls++; return real.apply(catalog, a); };
    const asked: string[] = [];
    let hidden = true;
    let back = false;
    catalog.liveHidden = { isHidden: (n) => hidden && n === 'Desert 3', count: () => (hidden ? 1 : 0), version: 1, look: async (n) => { asked.push(n); return back; } };
    try {
      const r = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(r.statusCode).toBe(503);
      expect(r.json()).toMatchObject({ code: 'channel_unavailable', error: 'Desert 3 isn’t on air right now. Try another channel, or try again later.' });
      expect(calls).toBe(0);
      expect(asked).toEqual(['Desert 3']);
      // a tile preview of it doesn't play the card either, and doesn't ask for a re-check
      const pv = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: { preview: true } });
      expect(pv.statusCode).toBe(503);
      expect(asked).toEqual(['Desert 3']);
      // the check saw it playing again: the next press plays
      hidden = false;
      catalog.liveDirect = () => 'http://gone.origin.test/master.m3u8';
      catalog.liveAlts = () => [];
      catalog.liveAvc = async () => 'http://gone.origin.test/master.m3u8';
      const ok = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(ok.statusCode).toBe(200);
      // still marked, but the look this press asked for finds it playing: that same press plays
      hidden = true;
      back = true;
      const now = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(now.statusCode).toBe(200);
      expect(asked).toEqual(['Desert 3', 'Desert 3']);
    } finally {
      (catalog as unknown as { playOnce: unknown }).playOnce = real;
      catalog.liveHidden = undefined;
    }
  });
  it('a star is stored by this server itself (built the way production builds it), keeps its tile when the channel is gone, and /api/live/status tells its state', async () => {
    const sess = catalog.sessions.get(sid)!;
    const before = new Map(catalog.state.liveFavs(sess.userId));
    const channelId = `jf-${CHANNEL_IDS.desert3}`;
    const url = '/api/live/favorite';
    expect((await app.inject({ method: 'POST', url, headers: H(), payload: { channelId, on: true } })).statusCode).toBeLessThan(300);
    expect(catalog.state.liveFavs(sess.userId).get('desert3')).toBe('Desert 3');
    expect(catalog.state.liveFavKeys().has('desert3')).toBe(true);
    // a channel that is not in Jellyfin's list any more
    catalog.state.setLiveFav(sess.userId, 'goneespn', 'Gone ESPN', true);
    const live = (await catalog.liveTv.guide(sess, 6)).filter((c) => c.favorite);
    expect(live.map((c) => c.name)).toContain('Desert 3');
    catalog.channelHealth.down('Desert 3', 'play-500');
    try {
      const st = (await app.inject({ method: 'GET', url: '/api/live/status', headers: H() })).json() as { id: string; dead: boolean }[];
      expect(st.find((x) => x.id === `jf-${CHANNEL_IDS.desert3}`)).toEqual({ id: `jf-${CHANNEL_IDS.desert3}`, dead: true });
    } finally {
      catalog.channelHealth.ok('Desert 3');
      catalog.state.setLiveFav(sess.userId, 'goneespn', '', false);
      if (!before.has('desert3')) await app.inject({ method: 'POST', url, headers: H(), payload: { channelId, on: false } });
    }
    expect(catalog.state.liveFavs(sess.userId)).toEqual(before);
  });
  it('a play that answers 5xx once is retried once; a play that fails its retry marks the channel DOWN at once (503 "unavailable right now"), and a press while it is down answers at once', async () => {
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
      expect(bad.statusCode).toBe(503);
      expect(bad.json()).toMatchObject({ code: 'channel_unavailable', error: expect.stringMatching(/unavailable right now/) });
      expect(calls).toBe(2); // tried, retried once, then stopped
      expect(catalog.channelHealth.isDown('Desert 3')).toBe(true); // a retried failure is not a strike: it is down for a short while
      expect((await desert())!.dead).toBe(true);
      // while it is down a press does not even try (no spinner): the same clear answer, no play attempt
      calls = 0;
      const again = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(again.statusCode).toBe(503);
      expect(again.json()).toMatchObject({ code: 'channel_unavailable' });
      expect(calls).toBe(0);
      // other channels are untouched
      expect((await guide()).filter((c) => c.dead).map((c) => c.name)).toEqual(['Desert 3']);
      // with a channel marked, each guide length keeps its own marked copy: Live's 6 h and 24 h asks no longer rebuild each other's
      const sess = catalog.sessions.get(sid)!;
      const six = await catalog.live(sess, 6);
      const day = await catalog.live(sess, 24);
      expect(await catalog.live(sess, 6)).toBe(six);
      expect(await catalog.live(sess, 24)).toBe(day);
    } finally {
      (catalog as unknown as { playOnce: unknown }).playOnce = real;
      catalog.channelHealth.ok('Desert 3');
    }
    expect((await desert())!.dead).toBeFalsy();
  });

  it('the first segment 404 twice (retried once): the channel is down, the player gets 503 channel_unavailable (not an endless 404 retry), and a segment that arrives clears it', async () => {
    origin.set('seg404', { mode: 'seg404', ladder: [1_500_000] });
    origin.set('okch', { mode: 'ok', ladder: [1_500_000] });
    const tune = async (name: string) => {
      const urls = [`http://${name}.origin.test/master.m3u8`];
      catalog.liveDirect = () => urls[0];
      catalog.liveAlts = () => [];
      catalog.liveAvc = async () => urls[0];
      const play = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(play.statusCode).toBe(200);
      return play.json().url as string;
    };
    const links = (t: string) => t.split('\n').filter((l) => l && !l.startsWith('#'));
    // a healthy feed first: the first segment arrives and the channel stays clean
    const okUrl = await tune('okch');
    const okMaster = await app.inject({ method: 'GET', url: okUrl, headers: H() });
    expect(okMaster.statusCode).toBe(200);
    const okVar = await app.inject({ method: 'GET', url: links(okMaster.body)[0]! });
    const okSeg = await app.inject({ method: 'GET', url: links(okVar.body)[0]! });
    expect(okSeg.statusCode).toBe(200);
    expect(catalog.channelHealth.isDead('Desert 3')).toBe(false);
    // a feed whose playlists answer and whose segments are gone
    const url = await tune('seg404');
    const master = await app.inject({ method: 'GET', url, headers: H() });
    const variant = await app.inject({ method: 'GET', url: links(master.body)[0]! });
    const segs = links(variant.body);
    // (the relay may have the newest segments in memory from its start-up read; an older one goes to the origin)
    const res = [];
    for (const l of segs) { const r = await app.inject({ method: 'GET', url: l }); res.push(r.statusCode); if (r.statusCode === 503) { expect(r.json()).toMatchObject({ code: 'channel_unavailable' }); break; } }
    expect(res).toContain(503);
    expect(catalog.channelHealth.isDown('Desert 3')).toBe(true);
    expect((await desert())!.dead).toBe(true);
    catalog.channelHealth.ok('Desert 3');
    expect((await desert())!.dead).toBeFalsy();
  });
});
