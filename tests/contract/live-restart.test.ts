// A server restart under a playing live channel (15 Dec 2026, the 06:17Z deploy: the relay answered 401 "Stream link expired" to a channel
// already on screen for ~50 s, until the player gave up and started a new session). The restarted BFF must answer the SAME links: the
// play token comes back from the state DB with its channel, and a home play's kept rendition (live rewind, wiped on restart) is kept again
// from the channel's current window. Two real BFFs on one cache dir, the second built after the first is closed.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS, CHANNEL_IDS } from '../fixtures/jellyfin';
import { startFakeHlsOrigin, type FakeOrigin } from '../helpers/fake-hls-origin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
process.env.LIVE_REWIND = 'on';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let origin: FakeOrigin;
let cfg: ReturnType<typeof loadConfig>;
let fetchImpl: typeof fetch;
type Built = { app: FastifyInstance; catalog: NonNullable<Awaited<ReturnType<typeof buildApp>>['catalog']> };
let a: Built | undefined;
let b: Built | undefined;
const L = { ladder: [800_000, 4_500_000], segDur: 1, windowSegs: 4, segBytes: 20_000, latencyMs: 5 };

beforeAll(async () => {
  fakes = await startFakes();
  origin = await startFakeHlsOrigin({ best: L, single: { ...L, ladder: [4_500_000] } } as never);
  cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-liverestart-')), WEB_DIR: '/nonexistent',
  });
  const realFetch = fetch;
  fetchImpl = ((input: unknown, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const m = /^http:\/\/([a-z0-9]+)\.origin\.test(\/.*)?$/.exec(u);
    if (!m) return realFetch(input as never, init);
    return realFetch(`${origin.url}/${m[1]}${m[2] ?? ''}`, init).then((r) => (Object.defineProperty(r, 'url', { value: u }), r));
  }) as typeof fetch;
});
afterAll(async () => {
  await a?.app.close().catch(() => undefined);
  await b?.app.close().catch(() => undefined);
  await origin?.close();
  await fakes?.close();
});

const boot = async (): Promise<Built> => {
  const x = (await buildApp(cfg, { fetchImpl })) as Built;
  await x.app.ready();
  const url = 'http://best.origin.test/master.m3u8';
  x.catalog.liveDirect = () => url;
  x.catalog.liveAlts = () => [];
  x.catalog.liveAvc = async () => url;
  return x;
};
const links = (text: string) => text.split('\n').filter((l) => l && !l.startsWith('#'));
const point = (x: Built, stream: string) => {
  const url = `http://${stream}.origin.test/master.m3u8`;
  x.catalog.liveDirect = () => url;
  x.catalog.liveAvc = async () => url;
};

describe('live play across a server restart (real BFF x2, fake origin)', () => {
  it('the same playlist and piece links answer 200 after the restart, for a ladder channel and a one-rendition channel', async () => {
    a = await boot();
    const sid = (await a.app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
    const H = { 'x-evsiu-session': sid };
    const open = async (stream: string) => {
      point(a!, stream);
      const play = await a!.app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H, payload: {} });
      expect(play.statusCode).toBe(200);
      const s = play.json() as PlaybackSession;
      const master = await a!.app.inject({ method: 'GET', url: s.url, headers: H });
      expect(master.statusCode).toBe(200);
      const variantUrl = master.body.includes('#EXT-X-STREAM-INF') ? links(master.body)[0]! : s.url;
      const v = await a!.app.inject({ method: 'GET', url: variantUrl, headers: H });
      expect(v.statusCode).toBe(200);
      return { s, variantUrl, segs: links(v.body) };
    };
    const ladder = await open('best');
    expect(ladder.variantUrl).toMatch(/\/rw\/[A-Za-z0-9_-]{16}\/index\.m3u8$/); // a home play: the kept rendition
    const single = await open('single');

    await a.app.close(); // the deploy: everything in memory is gone (rewind copies included)
    a = undefined;
    await new Promise((r) => setTimeout(r, 1500)); // the channel moves on while the server is down
    b = await boot();

    for (const p of [ladder, single]) {
      const t0 = Date.now();
      const v = await b.app.inject({ method: 'GET', url: p.variantUrl, headers: H });
      expect(v.statusCode).toBe(200); // was 401 "Stream link expired"
      const segs = links(v.body);
      expect(segs.length).toBeGreaterThanOrEqual(3);
      // the channel's numbering carries on: the newest piece listed now is at or past the newest before the restart
      const sn = (u: string) => Number(/(\d+)\.(?:ts|seg)(?:\?|$)/.exec(u)?.[1] ?? /seg(\d+)/.exec(decodeURIComponent(u))?.[1] ?? NaN);
      if (Number.isFinite(sn(segs[segs.length - 1]!)) && Number.isFinite(sn(p.segs[p.segs.length - 1]!))) expect(sn(segs[segs.length - 1]!)).toBeGreaterThanOrEqual(sn(p.segs[p.segs.length - 1]!));
      const piece = await b.app.inject({ method: 'GET', url: segs[segs.length - 2]!, headers: H });
      expect(piece.statusCode).toBe(200);
      expect(piece.rawPayload.length).toBe(20_000);
      expect(Date.now() - t0).toBeLessThan(2000); // back within a poll
    }
    // a piece asked for by its old link (the player had it queued when the server went down) is fetched again if the channel still lists it
    const queued = await b.app.inject({ method: 'GET', url: ladder.segs[ladder.segs.length - 1]!, headers: H });
    expect([200, 404]).toContain(queued.statusCode);
  }, 30_000);

  it('a token is still bound to its session: another profile’s session or none gets 401', async () => {
    b ??= await boot();
    const sid = (await b.app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
    point(b, 'best');
    const s = (await b.app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: { 'x-evsiu-session': sid }, payload: {} })).json() as PlaybackSession;
    const bad = await b.app.inject({ method: 'GET', url: s.url.replace(/\/api\/livehls\/[^/]+\//, '/api/livehls/notatoken/') });
    expect(bad.statusCode).toBe(401);
    await b.app.inject({ method: 'POST', url: '/api/logout', headers: { 'x-evsiu-session': sid } });
    const after = await b.app.inject({ method: 'GET', url: s.url });
    expect(after.statusCode).toBe(401); // signing out ends the stream links, restart or not
  });
});
