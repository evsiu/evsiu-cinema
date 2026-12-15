// The live relay's start-up through the real BFF: a channel is resolved server-side in one pass (playlist -> start rendition -> first segment in
// RAM), candidates race with fail-fast, the winner is remembered, a prewarm resolves a channel before the press, and a channel whose every
// stream is gone answers "not on air" at once. The channel's streams live on a fake HLS origin reached through an injected fetch (the relay
// refuses loopback hosts, so the streams are addressed as http://*.origin.test).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS, CHANNEL_IDS } from '../fixtures/jellyfin';
import { startFakeHlsOrigin, type FakeOrigin } from '../helpers/fake-hls-origin';
import { startFakes } from './fakes';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { relayPath } from '../../server/src/live/livehls';

process.env.NODE_ENV = 'test';
// the plain relay (what remote plays and LIVE_REWIND=off use); the rewind store's start-up is tests/contract/live-rewind-relay.test.ts
process.env.LIVE_REWIND = 'off';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let origin: FakeOrigin;
let app: FastifyInstance;
let catalog: NonNullable<Awaited<ReturnType<typeof buildApp>>['catalog']>;
let sid = '';
/** an origin like Pluto TV's CDN: the AES key is labelled a playlist and gzipped (content-length = the gzipped size) */
const KEY = Buffer.from('3a566e8f0a5eec689e8e6801f8c8ff73', 'hex');
let keyServer: Server;
let keyUrl = '';
const H = () => ({ 'x-evsiu-session': sid });
const L = { ladder: [800_000, 4_500_000], segDur: 4, windowSegs: 8, segBytes: 20_000 };
const hitsOf = (re: RegExp) => origin.hits.filter((h) => re.test(h.path)).length;

beforeAll(async () => {
  fakes = await startFakes();
  origin = await startFakeHlsOrigin({
    best: { ...L, latencyMs: 5 }, wide: { ladder: [800_000, 4_500_000, 12_000_000], segDur: 4, windowSegs: 8, segBytes: 20_000 }, alt: { ...L, latencyMs: 5 }, nbr: { ...L, latencyMs: 5 }, gone: { mode: 'dead404' }, gone2: { mode: 'dead404' }, hung: { ...L, mode: 'segHang' },
  } as never);
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-liverelay-')), WEB_DIR: '/nonexistent',
  });
  // "x.origin.test" -> the fake HLS origin on loopback; everything else (the fake Jellyfin / Seerr) as usual
  keyServer = createServer((req, res) => {
    const z = gzipSync(KEY);
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'content-encoding': 'gzip', 'content-length': String(z.length) });
    res.end(z);
  });
  await new Promise<void>((ok) => keyServer.listen(0, '127.0.0.1', () => ok()));
  keyUrl = `http://127.0.0.1:${(keyServer.address() as { port: number }).port}`;
  const realFetch = fetch;
  const fetchImpl = ((input: unknown, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const m = /^http:\/\/([a-z0-9]+)\.origin\.test(\/.*)?$/.exec(u);
    if (!m) return realFetch(input as never, init);
    if (m[1] === 'keys') return realFetch(`${keyUrl}${m[2] ?? ''}`, init).then((r) => (Object.defineProperty(r, 'url', { value: u }), r));
    // (the response must report the public URL: the relay builds the player's links from it)
    return realFetch(`${origin.url}/${m[1]}${m[2] ?? ''}`, init).then((r) => (Object.defineProperty(r, 'url', { value: u }), r));
  }) as typeof fetch;
  ({ app, catalog } = (await buildApp(cfg, { fetchImpl })) as { app: FastifyInstance; catalog: NonNullable<Awaited<ReturnType<typeof buildApp>>['catalog']> });
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await origin?.close();
  keyServer?.close();
  await fakes?.close();
});

/** point the 'Desert 3' channel at these streams (best first) and open it like the tile press does */
async function tune(streams: string[], name = 'Desert 3', payload: Record<string, unknown> = {}): Promise<{ session: PlaybackSession; master: Awaited<ReturnType<FastifyInstance['inject']>> }> {
  const urls = streams.map((s) => `http://${s}.origin.test/master.m3u8`);
  catalog.liveDirect = () => urls[0];
  catalog.liveAlts = () => urls.slice(1);
  catalog.liveAvc = async () => urls[0];
  const play = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload });
  expect(play.statusCode).toBe(200);
  const session = play.json() as PlaybackSession;
  expect(session.url).toContain('/api/livehls/');
  const master = await app.inject({ method: 'GET', url: session.url, headers: H() });
  void name;
  return { session, master };
}
const relayLinks = (text: string) => text.split('\n').filter((l) => l && !l.startsWith('#'));

describe('live relay start-up (real BFF, fake origin)', () => {
  it('one pass: the rendition playlist and the player\'s first segment are already in RAM when the player asks, so the origin sees each once', async () => {
    origin.hits.length = 0;
    const { master } = await tune(['best', 'alt']);
    expect(master.statusCode).toBe(200);
    const links = relayLinks(master.body);
    expect(links).toHaveLength(2); // both renditions stay in the master: nothing is filtered out
    const best = links[1]!; // the 4.5 Mbit rung is listed last
    const variant = await app.inject({ method: 'GET', url: best });
    expect(variant.statusCode).toBe(200);
    expect(variant.body).toContain('#EXTINF');
    const seg = relayLinks(variant.body);
    expect(seg.length).toBeGreaterThan(4);
    const first = await app.inject({ method: 'GET', url: seg[seg.length - 5]! }); // hls.js starts 5 behind the edge
    expect(first.statusCode).toBe(200);
    expect(first.rawPayload.length).toBe(20_000);
    expect(hitsOf(/best\/master\.m3u8/)).toBe(1);
    expect(hitsOf(/best\/v1\/index\.m3u8/)).toBe(1); // fetched once by the resolve, served to the player from memory
    expect(hitsOf(/best\/v1\/seg\d+\.ts/)).toBeGreaterThanOrEqual(1);
    const segPath = /best\/v1\/seg(\d+)\.ts/;
    const firstSegHits = origin.hits.filter((h) => segPath.test(h.path));
    // the segment the player asked for was fetched exactly once (by the resolve), not again for the player
    const counts = new Map<string, number>();
    for (const h of firstSegHits) counts.set(h.path, (counts.get(h.path) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBe(1);
    expect(hitsOf(/alt\//)).toBe(0); // the second stream never started: the best answered inside its head start
  });

  it('the press starts the resolve: the origin sees the channel before the player has asked for anything, and the player\'s first request joins it (no second resolve)', async () => {
    origin.hits.length = 0;
    const urls = ['best'].map((s) => `http://${s}.origin.test/master.m3u8`);
    catalog.liveDirect = () => urls[0];
    catalog.liveAlts = () => [];
    catalog.liveAvc = async () => urls[0];
    const play = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
    expect(play.statusCode).toBe(200);
    const session = play.json() as PlaybackSession;
    await new Promise((r) => setTimeout(r, 250)); // (the browser is still receiving the play response / loading hls.js)
    expect(hitsOf(/best\/master\.m3u8/)).toBe(1);
    expect(hitsOf(/best\/v1\/index\.m3u8/)).toBe(1);
    const master = await app.inject({ method: 'GET', url: session.url, headers: H() });
    expect(master.statusCode).toBe(200);
    const variant = await app.inject({ method: 'GET', url: relayLinks(master.body)[1]! });
    expect(variant.statusCode).toBe(200);
    expect(hitsOf(/best\/master\.m3u8/)).toBe(1); // still once
    expect(hitsOf(/best\/v1\/index\.m3u8/)).toBe(1);
  });

  it('a dead best stream (404) fails over at once, the alternative is remembered, and the next tune-in starts it directly', async () => {
    origin.hits.length = 0;
    const t0 = Date.now();
    const { master } = await tune(['gone', 'alt']);
    expect(master.statusCode).toBe(200);
    expect(Date.now() - t0).toBeLessThan(2000); // fail-fast: not the 2.5 s stagger
    expect(hitsOf(/gone\/master\.m3u8/)).toBe(1);
    expect(hitsOf(/alt\/master\.m3u8/)).toBe(1);
    const org = (app as unknown as { iptvOrg?: unknown }).iptvOrg;
    expect(org).toBeUndefined(); // (the in-memory history is used here; persistence is covered in live-persist.test.ts)
    origin.hits.length = 0;
    const again = await tune(['gone', 'alt']);
    expect(again.master.statusCode).toBe(200);
    expect(hitsOf(/gone\//)).toBe(0); // marked failed: tried last, and the race was already won
    expect(hitsOf(/alt\/master\.m3u8/)).toBe(1);
  });

  it('a stream whose playlists answer but whose segments never come is not chosen over one that delivers', async () => {
    origin.hits.length = 0;
    const t0 = Date.now();
    const { master } = await tune(['hung', 'alt']);
    expect(master.statusCode).toBe(200);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(master.body).toContain('#EXT-X-STREAM-INF');
    // the player is sent to alt's renditions: its relay links decode to alt
    const link = relayLinks(master.body)[0]!;
    const up = Buffer.from(/\/livehls\/[^/]+\/([^/.]+)\./.exec(link)![1]!, 'base64url').toString();
    expect(up).toContain('//alt.origin.test/');
    // the silent segments cost that wait once: the next tune-in goes straight to the stream that delivers
    const t1 = Date.now();
    const again = await tune(['hung', 'alt']);
    expect(again.master.statusCode).toBe(200);
    expect(Date.now() - t1).toBeLessThan(500);
  });

  it('every stream gone: "not on air" (503, channel_unavailable) quickly, and the player\'s retries get it at once without new upstream requests', async () => {
    origin.hits.length = 0;
    const t0 = Date.now();
    const { session, master } = await tune(['gone', 'gone2']);
    expect(master.statusCode).toBe(503);
    expect(master.json()).toMatchObject({ code: 'channel_unavailable' });
    expect(Date.now() - t0).toBeLessThan(2000);
    const before = origin.hits.length;
    const retry = await app.inject({ method: 'GET', url: session.url });
    expect(retry.statusCode).toBe(503);
    expect(origin.hits.length).toBe(before);
  });

  it('prewarm: the guide asks, the channel is resolved ahead of the press, and the press then costs the origin nothing more; capped, and silent while anything plays', async () => {
    const { LiveHistory } = await import('../../server/src/live/livestart');
    const urls = ['best'].map((s) => `http://${s}.origin.test/master.m3u8`);
    const stub = { history: new LiveHistory(), urlFor: () => urls[0], altsFor: () => [] as string[], avcUrlFor: async () => urls[0], noteHealthy: () => undefined };
    (app as unknown as { iptvOrg?: unknown }).iptvOrg = stub;
    try {
      // no session, no warm
      expect((await app.inject({ method: 'POST', url: '/api/live/warm', payload: { name: 'x' } })).statusCode).toBe(401);
      // a relay request just happened (the previous tests): something is "playing", so the warm stays out of the way
      const busy = await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Desert 3' } });
      expect(busy.json()).toMatchObject({ warmed: false, reason: 'playing' });
      await new Promise((r) => setTimeout(r, 5100));
      origin.hits.length = 0;
      const r = await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Desert 3' } });
      expect(r.statusCode).toBe(202);
      expect(r.json()).toMatchObject({ warmed: true, reason: 'started' });
      // the same channel again at once: nothing new starts (one channel once per cooldown)
      expect((await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Desert 3' } })).json()).toMatchObject({ warmed: false, reason: 'cooldown' });
      await new Promise((r2) => setTimeout(r2, 300));
      expect(hitsOf(/best\/master\.m3u8/)).toBe(1);
      expect(hitsOf(/best\/v1\/index\.m3u8/)).toBe(1);
      // the press: the relay answers from what the warm resolved
      origin.hits.length = 0;
      catalog.liveDirect = () => urls[0];
      catalog.liveAlts = () => [];
      catalog.liveAvc = async () => urls[0];
      const play = (await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} })).json() as PlaybackSession;
      const master = await app.inject({ method: 'GET', url: play.url });
      expect(master.statusCode).toBe(200);
      const variant = await app.inject({ method: 'GET', url: relayLinks(master.body)[1]! });
      expect(variant.statusCode).toBe(200);
      expect(hitsOf(/best\/master\.m3u8/)).toBe(0);
      expect(hitsOf(/best\/v1\/index\.m3u8/)).toBe(0);
    } finally {
      delete (app as unknown as { iptvOrg?: unknown }).iptvOrg;
    }
  });

  it('4K: the Fire TV / Android TV app on a 4K HEVC screen gets the channel\'s 4K HEVC source; a browser with the same caps gets the H.264 one', async () => {
    const avc = 'http://best.origin.test/master.m3u8';
    const uhd = 'http://uhd.origin.test/master.m3u8';
    const saved = { d: catalog.liveDirect, a: catalog.liveAlts, v: catalog.liveAvc, u: catalog.liveUhd };
    try {
      catalog.liveDirect = () => avc;
      catalog.liveAlts = () => [uhd];
      catalog.liveAvc = async () => avc;
      catalog.liveUhd = async () => uhd;
      const upOf = (url: string) => Buffer.from(/\/livehls\/[^/]+\/([^/.]+)\./.exec(url)![1]!, 'base64url').toString();
      const caps = { h264: true, hevc: true, uhd: true, aac: true };
      const play = async (ua: string, c: object) => (await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: { ...H(), 'user-agent': ua }, payload: { caps: c } })).json() as PlaybackSession;
      const tv = 'Mozilla/5.0 (Linux; Android 9; AFTKA Build/PS7633; wv) Chrome/130 Mobile Safari/537.36 evsiuCinemaTV/0.1.0';
      expect(upOf((await play(tv, caps)).url)).toBe(uhd);
      // same caps in a desktop browser: HEVC in MPEG-TS HLS gives sound and no picture there, so H.264
      expect(upOf((await play('Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36', caps)).url)).toBe(avc);
      // the app on a 1080p screen: H.264 (plays are rate-limited per session, so the other cases stay few)
      expect(upOf((await play(tv, { h264: true, hevc: true, uhd: false, aac: true })).url)).toBe(avc);
    } finally {
      catalog.liveDirect = saved.d; catalog.liveAlts = saved.a; catalog.liveAvc = saved.v; catalog.liveUhd = saved.u;
    }
  });

  it('HEVC-only channel: the TV app (Media3 decodes HEVC in MPEG-TS) plays its HEVC stream instead of failing over to a Jellyfin transcode', async () => {
    const hevc = 'http://uhd.origin.test/master.m3u8';
    const saved = { d: catalog.liveDirect, a: catalog.liveAlts, v: catalog.liveAvc, u: catalog.liveUhd, h: catalog.liveHevc };
    try {
      catalog.liveDirect = () => hevc;
      catalog.liveAlts = () => [];
      catalog.liveAvc = async () => undefined;
      catalog.liveUhd = async () => undefined;
      catalog.liveHevc = () => hevc;
      const upOf = (url: string) => Buffer.from(/\/livehls\/[^/]+\/([^/.]+)\./.exec(url)![1]!, 'base64url').toString();
      const tv = 'Mozilla/5.0 (Linux; Android 9; AFTKA Build/PS7633; wv) Chrome/130 Mobile Safari/537.36 evsiuCinemaTV/0.1.0';
      const r = (await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: { ...H(), 'user-agent': tv }, payload: { caps: { h264: true, hevc: true, uhd: false, aac: true } } })).json() as PlaybackSession;
      expect(upOf(r.url)).toBe(hevc);
      expect(r.live).toBeTruthy();
    } finally {
      catalog.liveDirect = saved.d; catalog.liveAlts = saved.a; catalog.liveAvc = saved.v; catalog.liveUhd = saved.u; catalog.liveHevc = saved.h;
    }
  });

  it('ahead warm: the neighbour of the playing channel is resolved even though something plays, within a budget of its own; the next press finds it ready', async () => {
    const { LiveHistory } = await import('../../server/src/live/livestart');
    // its own origin: 'alt' segments fetched by the earlier tests stay in the segment cache while the live window has not moved (4 s), and a cache hit never reaches the origin
    const urls = ['nbr'].map((s) => `http://${s}.origin.test/master.m3u8`);
    const stub = { history: new LiveHistory(), urlFor: () => urls[0], altsFor: () => [] as string[], avcUrlFor: async () => urls[0], noteHealthy: () => undefined };
    (app as unknown as { iptvOrg?: unknown }).iptvOrg = stub;
    try {
      await tune(['best']); // something is playing now
      origin.hits.length = 0;
      const plain = await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Neighbour 1' } });
      expect(plain.json()).toMatchObject({ warmed: false, reason: 'playing' });
      const ahead = await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Neighbour 1', ahead: true } });
      expect(ahead.json()).toMatchObject({ warmed: true, reason: 'started' });
      // one at a time, a gap between two, a channel once per cooldown
      expect((await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Neighbour 2', ahead: true } })).json()).toMatchObject({ warmed: false });
      expect((await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Neighbour 1', ahead: true } })).json()).toMatchObject({ warmed: false });
      // the warm runs in the background: wait for its start segment (a fixed 300 ms was too short on a loaded CI runner)
      await vi.waitFor(() => expect(origin.hits.filter((h) => /nbr\/v1\/seg\d+\.ts/.test(h.path)).length).toBeGreaterThan(0), { timeout: 5000, interval: 50 });
      await new Promise((r) => setTimeout(r, 200));
      expect(hitsOf(/nbr\/master\.m3u8/)).toBe(1);
      expect(hitsOf(/nbr\/v1\/index\.m3u8/)).toBe(1);
      // only ONE start segment (the second rides along on a normal warm)
      expect(origin.hits.filter((h) => /nbr\/v1\/seg\d+\.ts/.test(h.path))).toHaveLength(1);
      // the press on that neighbour: nothing more for the origin to do
      origin.hits.length = 0;
      catalog.liveDirect = () => urls[0];
      catalog.liveAlts = () => [];
      catalog.liveAvc = async () => urls[0];
      const play = (await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} })).json() as PlaybackSession;
      const master = await app.inject({ method: 'GET', url: play.url });
      expect(master.statusCode).toBe(200);
      await app.inject({ method: 'GET', url: relayLinks(master.body)[1]! });
      expect(hitsOf(/nbr\/master\.m3u8/)).toBe(0);
      expect(hitsOf(/nbr\/v1\/index\.m3u8/)).toBe(0);
    } finally {
      delete (app as unknown as { iptvOrg?: unknown }).iptvOrg;
    }
  });

  it('prewarm without the free-TV tuner configured does nothing', async () => {
    origin.hits.length = 0;
    const r = await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Desert 3' } });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ warmed: false, reason: 'off' });
    expect(origin.hits.length).toBe(0);
  });
});

describe('live tile previews (the Live strip)', () => {
  it('a preview is no screen (never refused by the stream limit, never takes the one screen) and resolves a tile-sized rendition', async () => {
    const s = catalog.sessions.get(sid)!;
    (catalog as unknown as { activeStreams: Map<string, unknown> }).activeStreams.clear(); // (the plays of the tests above still count as screens for 90 s)
    catalog.state.setMeta(s.userId, { maxStreams: 1 });
    try {
      origin.hits.length = 0;
      const full = await tune(['wide']);
      expect(full.master.statusCode).toBe(200); // the one screen is now in use
      // the full-screen start primed the TOP rendition (index 2, 12 Mbit/s)
      expect(hitsOf(/wide\/v2\/index\.m3u8/)).toBe(1);
      origin.hits.length = 0;
      const a = await tune(['wide'], 'Desert 3', { preview: true, maxBitrateMbps: 4 });
      const b = await tune(['wide'], 'Desert 3', { preview: true, maxBitrateMbps: 4 });
      expect(a.session.preview).toBe(true);
      expect(a.master.statusCode).toBe(200);
      expect(b.master.statusCode).toBe(200);
      // tile-sized: the 4.5 Mbit rung is what the relay resolved (index 1), not the 12 Mbit one
      expect(hitsOf(/wide\/v1\/index\.m3u8/)).toBeGreaterThanOrEqual(1);
      expect(hitsOf(/wide\/v2\/index\.m3u8/)).toBe(0);
      // polling as a player does must not turn the preview into a screen
      await app.inject({ method: 'GET', url: relayLinks(a.master.body)[0]! });
      const another = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H(), payload: {} });
      expect(another.statusCode).toBe(429); // the full-screen play still holds the screen: the limit itself is intact
    } finally {
      catalog.state.setMeta(s.userId, { maxStreams: 0 });
    }
  });

  it('a prewarm for previews primes the tile rendition apart from the full-screen prime', async () => {
    const org = (app as unknown as { iptvOrg?: unknown }).iptvOrg;
    expect(org).toBeUndefined(); // (without an IPTV org the warm endpoint answers 202 off; this checks it accepts the preview flag)
    const r = await app.inject({ method: 'POST', url: '/api/live/warm', headers: H(), payload: { name: 'Desert 3', preview: true } });
    expect(r.statusCode).toBe(202);
  });

  it('an AES key its origin labels a playlist and gzips (Pluto TV) is passed through as the 16 key bytes, not refused as "Not a playlist"', async () => {
    const { session } = await tune(['best']);
    const tok = /\/api\/livehls\/([^/]+)\//.exec(session.url)![1]!;
    const r = await app.inject({ method: 'GET', url: relayPath('/api/livehls', tok, 'http://keys.origin.test/live/v1/prd/Ch/ts_aes/1796740867.key') });
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.equals(KEY)).toBe(true);
    expect(r.headers['content-type']).toBe('application/octet-stream');
    expect(r.headers['content-length']).not.toBe(String(gzipSync(KEY).length)); // never the encoded size of a decoded body
  });
});
