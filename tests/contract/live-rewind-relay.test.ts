// Live rewind through the real BFF (server/src/live/rewind.ts): a home play's master is cut to the kept rendition, the first rendition
// playlist is the channel's own window (no slower start, the origin sees nothing twice), and the kept playlist then reaches back past what
// the channel itself still serves, with every old segment still playable. Fake HLS origin as in live-relay-start.test.ts.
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
process.env.LIVE_REWIND = 'on';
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
const L = { ladder: [800_000, 4_500_000], segDur: 1, windowSegs: 4, segBytes: 20_000 };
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

describe('live rewind (real BFF, fake origin)', () => {
  it('the master carries only the kept rendition; the start costs the origin nothing extra and is not slower', async () => {
    origin.hits.length = 0;
    const t0 = Date.now();
    const { master } = await tune(['best', 'alt']);
    expect(master.statusCode).toBe(200);
    const links = relayLinks(master.body);
    expect(links).toHaveLength(1); // one rendition: a player can never switch to one whose past isn't kept
    expect(links[0]).toMatch(/\/rw\/[A-Za-z0-9_-]{16}\/index\.m3u8$/);
    expect(master.body).toContain('BANDWIDTH=4500000'); // the best rung (what a home play starts and stays on)
    const variant = await app.inject({ method: 'GET', url: links[0]!, headers: H() });
    expect(variant.statusCode).toBe(200);
    const seg = relayLinks(variant.body);
    expect(seg.length).toBeGreaterThanOrEqual(3);
    const first = await app.inject({ method: 'GET', url: seg[Math.max(0, seg.length - 3)]!, headers: H() });
    expect(first.statusCode).toBe(200);
    expect(first.rawPayload.length).toBe(20_000);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(hitsOf(/best\/master\.m3u8/)).toBe(1);
    expect(hitsOf(/best\/v1\/index\.m3u8/)).toBe(1); // the resolve's fetch seeded the keeping: not fetched again
    const counts = new Map<string, number>();
    for (const h of origin.hits.filter((x) => /best\/v1\/seg\d+\.ts/.test(x.path))) counts.set(h.path, (counts.get(h.path) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBe(1); // every segment once, shared by the keeping and the player
    expect(hitsOf(/best\/v0\//)).toBe(0); // the lower rung is never fetched
  });

  it('the kept playlist reaches back past the channel’s own window, and the oldest moment still plays', async () => {
    const { master } = await tune(['best', 'alt']);
    const url = relayLinks(master.body)[0]!;
    const before = relayLinks((await app.inject({ method: 'GET', url, headers: H() })).body);
    const oldest = before[0]!;
    await new Promise((r) => setTimeout(r, 7000)); // 7 segments of 1 s; the channel keeps 4
    const after = relayLinks((await app.inject({ method: 'GET', url, headers: H() })).body);
    expect(after[0]).toBe(oldest); // the start stays where the keeping began
    expect(after.length).toBeGreaterThanOrEqual(before.length + 5);
    const old = await app.inject({ method: 'GET', url: oldest, headers: H() });
    expect(old.statusCode).toBe(200); // the channel dropped it long ago; the server still has it
    expect(old.rawPayload.length).toBe(20_000);
  }, 20_000);

});
