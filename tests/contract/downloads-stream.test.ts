// The stream a device download is cut from (its size, when it ends) and the resume point a copy shares with normal watching.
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
const DAY = 86_400_000;
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const H = (s = sid) => ({ 'x-evsiu-session': s });
const post = (url: string, payload?: unknown, s = sid) => app.inject({ method: 'POST', url, headers: H(s), payload: payload as never });
const create = (o: Record<string, unknown> = {}, s = sid) => post('/api/downloads', { titleId: 'tmdb-movie-900001', deviceId: 'ipad-1', deviceName: 'iPad', quality: 'standard', ...o }, s);
type Created = { download: DownloadView; session: PlaybackSession; estimateBytes: number };

beforeAll(async () => {
  fakes = await startFakes({ media: { body: Buffer.alloc(1024 * 1024, 7), type: 'video/mp4' } });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-dl-'));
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

describe('downloads · the stream behind a copy', () => {
  const live = async (dev: string) => ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads.filter((x) => x.deviceId === dev && (x.state === 'issued' || x.state === 'ready'));
  const clear = async () => { for (const d of ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads) await app.inject({ method: 'DELETE', url: `/api/downloads/${d.id}`, headers: H() }); };
  const stops = (ps: string) => fakes.calls.filter((c) => c.server === 'jellyfin' && c.method === 'DELETE' && /ActiveEncodings/i.test(c.path) && JSON.stringify(c.query).includes(ps));
  const asks = (n: number) => fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && c.method === 'POST' && /PlaybackInfo/i.test(c.path)).map((c) => c.body as { EnableDirectPlay?: boolean; MaxStreamingBitrate?: number });

  it('is always cut into pieces, never one multi-GB file; Original has no bitrate cap, the others do', async () => {
    await clear();
    let n = fakes.calls.length;
    expect((await create({ deviceId: 'q-1', quality: 'high' })).statusCode).toBe(200);
    expect(asks(n)[0]).toMatchObject({ EnableDirectPlay: false, MaxStreamingBitrate: 6_000_000 });
    n = fakes.calls.length;
    const o = (await create({ deviceId: 'q-2', quality: 'original', caps: { h264: true, aac: true } })).json() as Created;
    expect(o.download.quality).toBe('original');
    const cap = asks(n)[0]!;
    expect(cap.EnableDirectPlay).toBe(false);
    expect(cap.MaxStreamingBitrate ?? Infinity).toBeGreaterThan(50_000_000);
  });
  it('pausing, finishing and deleting each stop it on the server', async () => {
    await clear();
    const a = (await create({ deviceId: 's-1' })).json() as Created;
    expect((await post(`/api/downloads/${a.download.id}/stop`)).statusCode).toBe(204);
    await expect.poll(() => stops(a.session.playSessionId).length).toBeGreaterThan(0);
    const again = (await post(`/api/downloads/${a.download.id}/session`, {})).json() as Created;
    await post(`/api/downloads/${a.download.id}/complete`, { bytes: 5 });
    await expect.poll(() => stops(again.session.playSessionId).length).toBeGreaterThan(0);
    const b = (await create({ deviceId: 's-2' })).json() as Created;
    await app.inject({ method: 'DELETE', url: `/api/downloads/${b.download.id}`, headers: H() });
    await expect.poll(() => stops(b.session.playSessionId).length).toBeGreaterThan(0);
  });
  it('shares one resume point with normal watching, both ways, also for a spot watched offline days ago', async () => {
    await clear();
    const d = ((await create({ deviceId: 'r-1' })).json() as Created).download;
    const at = Date.now() + 1000;
    const r = await post(`/api/downloads/${d.id}/position`, { positionSec: 1500, durationSec: 7200, at, sentAt: at });
    expect(r.json()).toMatchObject({ accepted: true, download: { resume: { positionSec: 1500 } } });
    // an older spot arriving late never moves it back
    expect((await post(`/api/downloads/${d.id}/position`, { positionSec: 60, durationSec: 7200, at: at - 3 * DAY, sentAt: at })).json()).toMatchObject({ accepted: false, download: { resume: { positionSec: 1500 } } });
    // a copy made on another device starts there
    expect(((await create({ deviceId: 'r-2' })).json() as Created).download.resume).toMatchObject({ positionSec: 1500 });
    expect((await post(`/api/downloads/${d.id}/position`, { positionSec: 'x' })).statusCode).toBe(400);
    expect(await live('r-1')).toHaveLength(1);
  });
});
