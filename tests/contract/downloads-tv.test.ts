// The TV app's own saver (Fire TV, Zidoo, Shield): an Original copy is the file itself. (Its own app: downloads are rate limited per profile.)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DownloadView } from '../../shared/downloads';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const H = (s = sid) => ({ 'x-evsiu-session': s });
const post = (url: string, payload?: unknown, s = sid) => app.inject({ method: 'POST', url, headers: H(s), payload: payload as never });
const create = (o: Record<string, unknown> = {}, s = sid) => post('/api/downloads', { titleId: 'tmdb-movie-900001', deviceId: 'ipad-1', deviceName: 'iPad', quality: 'standard', ...o }, s);
type Created = { download: DownloadView; session: PlaybackSession; estimateBytes: number };

beforeAll(async () => {
  fakes = await startFakes({ media: { body: Buffer.alloc(1024 * 1024, 7), type: 'video/mp4' } });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-dltv-'));
  ({ app } = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off',
  })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('downloads · the TV app’s copy', () => {
  const asks = (n: number) => fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && c.method === 'POST' && /PlaybackInfo/i.test(c.path)).map((c) => c.body as { EnableDirectPlay?: boolean; MaxStreamingBitrate?: number });

  it('the TV app’s saver gets the file itself for Original when the device plays it, and pieces for every other size', async () => {
    const caps = { cls: 'androidtv', video: { h264: true, hevc: true, hevcMain10: true, av1: false, vp9: false, maxWidth: 3840, h264Level: 52, hevcLevel: 153 }, audio: { aac: true, ac3: true, eac3: true, maxChannels: 8 }, hdr: { hdr10: true, hdr10plus: false, hlg: true, dv: false, dvRequiresFallback: false }, containers: ['mp4', 'mkv'], passthrough: true, nativeHls: true };
    let n = fakes.calls.length;
    const whole = (await create({ deviceId: 'tv-1', quality: 'original', caps, wholeFile: true })).json() as Created;
    expect(asks(n).at(-1)!.EnableDirectPlay).not.toBe(false);
    expect(whole.session.protocol).toBe('direct');
    // the same on a resume
    expect(((await post(`/api/downloads/${whole.download.id}/session`, { caps, wholeFile: true })).json() as Created).session.protocol).toBe('direct');
    n = fakes.calls.length;
    await create({ deviceId: 'tv-2', quality: 'high', caps, wholeFile: true });
    expect(asks(n)[0]!.EnableDirectPlay).toBe(false);
    // a browser, which holds a file in memory while it saves it, still gets pieces
    n = fakes.calls.length;
    await create({ deviceId: 'web-1', quality: 'original', caps });
    expect(asks(n)[0]!.EnableDirectPlay).toBe(false);
  });
});
