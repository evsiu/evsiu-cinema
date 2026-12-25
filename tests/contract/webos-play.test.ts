// What an LG (webOS) gets from POST /api/play: a film's own file where the TV plays it, the repackaged stream when it asks for that or
// for another sound track, and the away-from-home limit with and without a measured line (shared/quality/away.ts).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capsFromProbe, webOsCaps } from '../../shared/quality/caps';
import type { ConfigResponse } from '../../shared/api';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { playedOf } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { PROBES } from '../fixtures/probes';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
process.env.PBINFO_CACHE = 'off';   // every play asks Jellyfin, so what it was asked can be read
const LG = webOsCaps(capsFromProbe('chromium', { ...PROBES.chromium, hevc: true, hevcMain10: true }), { supported4k: true, hevcMain10: true, eac3: true, ac3: true });
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
const sids = new Map<string, string>();

beforeAll(async () => {
  fakes = await startFakes({ media: { body: Buffer.alloc(1024 * 1024, 9), type: 'video/mp4' } });
  ({ app } = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-lg-')), WEB_DIR: '/nonexistent', LAN_CIDRS: '127.0.0.0/8,192.168.1.0/24',
  })));
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

/** play as this LG from this address; the answer and what Jellyfin was asked */
async function play(from: string, payload: Record<string, unknown> = {}) {
  if (!sids.has(from)) sids.set(from, (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' }, remoteAddress: from })).json().session);
  const headers = { 'x-evsiu-session': sids.get(from)! };
  const n = fakes.calls.length;
  const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers, payload: { caps: LG, ...payload }, remoteAddress: from });
  expect(r.statusCode).toBe(200);
  const s = r.json() as PlaybackSession;
  await app.inject({ method: 'POST', url: '/api/playback/report', headers, remoteAddress: from, payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: 0, event: 'stop' } });
  const asks = fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && c.method === 'POST' && /\/PlaybackInfo$/.test(c.path)).map((c) => c.body as { EnableDirectPlay?: boolean; MaxStreamingBitrate?: number; DeviceProfile: { DirectPlayProfiles: { Container: string; VideoCodec: string; AudioCodec: string }[] } });
  return { s, ask: asks[asks.length - 1], asks: asks.length };
}
const HOME = '192.168.1.40';
const OTHER_NET = '100.90.1.2';   // a second network of the same house, in the range the installer takes for Tailscale

describe('files as they are', () => {
  it('an LG is offered MKV with what its own player takes from one, and never DTS or TrueHD', async () => {
    const { ask, s } = await play(HOME);
    const mkv = ask.DeviceProfile.DirectPlayProfiles.find((p) => p.Container === 'mkv')!;
    expect(mkv.VideoCodec).toBe('h264,hevc');
    expect(mkv.AudioCodec).toBe('aac,mp3,ac3,eac3');
    expect(s.protocol).toBe('direct');
  });
  it('after its player refused a file, the next session asks for the repackaged stream', async () => {
    const { ask } = await play(HOME, { noDirect: true });
    expect(ask.EnableDirectPlay).toBe(false);
  });
  it('a file counts as played with the right sound only where first and default track are the same one', () => {
    const auds = [{ Index: 1 }, { Index: 2, IsDefault: true }];
    expect(playedOf(auds, {})).toBe(2);
    expect(playedOf(auds, { tvEngine: true })).toBeUndefined();
    expect(playedOf([{ Index: 1, IsDefault: true }, { Index: 2 }], { tvEngine: true })).toBe(1);
    expect(playedOf([{ Index: 1 }, { Index: 2 }], { tvEngine: true })).toBe(1);
  });
});

describe('the away-from-home limit', () => {
  const config = async (from: string) => (await app.inject({ method: 'GET', url: '/api/config', remoteAddress: from })).json() as ConfigResponse;
  it('the app is told when its network does not count as home', async () => {
    expect((await config(HOME)).away).toBeUndefined();
    expect((await config(OTHER_NET)).away).toBe(true);
  });
  it('applies by default, and is lifted by a measured fast line only', async () => {
    const top = (await play(HOME)).ask.MaxStreamingBitrate;
    expect((await play(OTHER_NET)).ask.MaxStreamingBitrate).toBe(8_000_000);
    expect((await play(OTHER_NET, { rClientMbps: 900 })).ask.MaxStreamingBitrate).toBe(8_000_000);
    expect((await play(OTHER_NET, { lineMbps: 20 })).ask.MaxStreamingBitrate).toBe(8_000_000);
    expect((await play(OTHER_NET, { lineMbps: 60 })).ask.MaxStreamingBitrate).toBe(42_000_000);
    expect((await play(OTHER_NET, { lineMbps: 400 })).ask.MaxStreamingBitrate).toBe(top);
  });
  it('a limit set on the profile stays, however fast the line', async () => {
    const admin = { 'x-evsiu-session': sids.get(HOME)! };
    const p = await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: admin, remoteAddress: HOME, payload: { name: 'Ana', limits: { remoteMbps: 8 } } });
    expect(p.statusCode).toBeLessThan(300);
    const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: p.json().id }, remoteAddress: OTHER_NET })).json().session;
    const n = fakes.calls.length;
    expect((await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { 'x-evsiu-session': sid }, remoteAddress: OTHER_NET, payload: { caps: LG, lineMbps: 400 } })).statusCode).toBe(200);
    const ask = fakes.calls.slice(n).find((c) => c.server === 'jellyfin' && /\/PlaybackInfo$/.test(c.path))!.body as { MaxStreamingBitrate: number };
    expect(ask.MaxStreamingBitrate).toBe(8_000_000);
  });
});
