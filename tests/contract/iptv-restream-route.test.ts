// Jellyfin never reads a re-stream from the home address: the playlist it registers points every re-stream at our own /iptv/rs route, which
// fetches it (and every rendition / segment under it) through the VPN egress and answers 503 while the VPN is down. Other streams stay as they are.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import type { IptvOrg } from '../../server/src/live/iptvorg';
import { startFakeHlsOrigin, type FakeOrigin } from '../helpers/fake-hls-origin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
// a bare public address = a re-stream (iptvorg.ts isRestream); 203.0.113.0/24 is a documentation range, mapped to the fake origin below
const RS = 'http://203.0.113.7/espn/master.m3u8';
const FREE = 'http://free.origin.test/free/master.m3u8';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let origin: FakeOrigin;
let app: FastifyInstance;
let vpn = true;
let key = '';
const saved = { ...process.env };

beforeAll(async () => {
  fakes = await startFakes();
  const L = { ladder: [800_000, 4_500_000], segDur: 4, windowSegs: 6, segBytes: 5_000 };
  origin = await startFakeHlsOrigin({ espn: L, free: L });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-rs-'));
  const dir = join(cacheDir, 'iptv');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'playlist.m3u'), `#EXTM3U\n#EXTINF:-1 tvg-id="ESPN.us" group-title="Sports",ESPN\n${RS}\n#EXTINF:-1 tvg-id="Free.us" group-title="News",Free News\n${FREE}\n`);
  // a sweep that "just ran": nothing is fetched from the internet at start
  writeFileSync(join(dir, 'refresh-state.json'), JSON.stringify({ refreshedAt: Date.now(), candidates: 2, alts: [] }));
  Object.assign(process.env, { IPTV_ORG: 'on', IPTV_EPG: 'off', IPTV_PLUTO: 'off', IPTV_FREETV: 'off', LIVE_CHECK: 'off', IPTV_PROBE: 'off' });
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent',
  });
  const realFetch = fetch;
  const fetchImpl = ((input: unknown, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const m = /^http:\/\/(203\.0\.113\.7|free\.origin\.test)(\/.*)?$/.exec(u);
    if (!m) return realFetch(input as never, init);
    return realFetch(`${origin.url}${m[2] ?? ''}`, init).then((r) => (Object.defineProperty(r, 'url', { value: u }), r));
  }) as typeof fetch;
  ({ app } = (await buildApp(cfg, { fetchImpl, vpnUp: () => vpn })) as { app: FastifyInstance });
  key = (app as unknown as { iptvOrg: IptvOrg }).iptvOrg.key();
});
afterAll(async () => {
  await app?.close();
  await origin?.close();
  await fakes?.close();
  process.env = saved;
});

const path = (abs: string) => abs.replace(/^https?:\/\/[^/]+/, '');

describe('Jellyfin reaches re-streams only through the VPN route', () => {
  it('the registered playlist wraps the re-stream and leaves the free stream alone', async () => {
    const r = await app.inject({ method: 'GET', url: `/iptv/playlist.m3u?k=${key}` });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(RS);
    expect(r.body).toContain(FREE);
    expect(r.body).toMatch(/\/iptv\/rs\/[A-Za-z0-9_-]+\.m3u8\?k=/);
  });

  it('plays the master, a rendition and a segment through the route while the VPN is up', async () => {
    vpn = true;
    const pl = (await app.inject({ method: 'GET', url: `/iptv/playlist.m3u?k=${key}` })).body;
    const entry = /^(http\S+\/iptv\/rs\/\S+)$/m.exec(pl)![1]!;
    const master = await app.inject({ method: 'GET', url: path(entry) });
    expect(master.statusCode).toBe(200);
    // every address inside comes back through the route, none points at the re-stream host
    expect(master.body).not.toContain('203.0.113.7');
    const rendition = /^(http\S+\/iptv\/rs\/\S+)$/m.exec(master.body)![1]!;
    const media = await app.inject({ method: 'GET', url: path(rendition) });
    expect(media.statusCode).toBe(200);
    expect(media.body).not.toContain('203.0.113.7');
    const seg = [...media.body.matchAll(/^(http\S+\/iptv\/rs\/\S+)$/gm)].map((m) => m[1]!)[0]!;
    const s = await app.inject({ method: 'GET', url: path(seg) });
    expect(s.statusCode).toBe(200);
    expect(s.rawPayload.length).toBeGreaterThan(0);
  });

  it('refuses (503) and fetches nothing while the VPN is down', async () => {
    const pl = (await app.inject({ method: 'GET', url: `/iptv/playlist.m3u?k=${key}` })).body;
    const entry = /^(http\S+\/iptv\/rs\/\S+)$/m.exec(pl)![1]!;
    vpn = false;
    const before = origin.hits.length;
    const r = await app.inject({ method: 'GET', url: path(entry) });
    vpn = true;
    expect(r.statusCode).toBe(503);
    expect(origin.hits.length).toBe(before);
  });

  it('needs the key, and refuses private addresses', async () => {
    const pl = (await app.inject({ method: 'GET', url: `/iptv/playlist.m3u?k=${key}` })).body;
    const entry = path(/^(http\S+\/iptv\/rs\/\S+)$/m.exec(pl)![1]!);
    expect((await app.inject({ method: 'GET', url: entry.replace(/\?k=.*$/, '?k=nope') })).statusCode).toBe(404);
    const priv = Buffer.from('http://192.168.1.1/x.m3u8').toString('base64url');
    expect((await app.inject({ method: 'GET', url: `/iptv/rs/${priv}.m3u8?k=${key}` })).statusCode).toBe(404);
  });
});
