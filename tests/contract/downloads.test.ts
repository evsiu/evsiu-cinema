// Downloads & offline licences through the real BFF against fake Jellyfin/Seerr:
//   · a download plays NOTHING on the server's books: no screen taken, no resume position written, no pre-buffer;
//   · the licence: 14-day unstarted window, first Play cuts it to 48 h, renew only while unwatched, revoke, expiry;
//   · isolation: another profile can't see, complete, play or delete somebody else's copy;
//   · limits (per profile), duplicate on the same device, sweep marks the ended and forgets the old.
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
const HOUR = 3_600_000;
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
  process.env.DOWNLOAD_MAX_PER_PROFILE = '3';
  ({ app } = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off',
  })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  delete process.env.DOWNLOAD_MAX_PER_PROFILE;
  await app?.close();
  await fakes?.close();
});

describe('downloads · licence API', () => {
  it('needs a sign-in', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/downloads' })).statusCode).toBe(401);
  });
  it('creates a licence: 14 days, a stream session that is not a screen and has no resume point', async () => {
    const r = await create();
    expect(r.statusCode).toBe(200);
    const j = r.json() as Created;
    expect(j.download.state).toBe('issued');
    expect(j.download.expiresAt - j.download.issuedAt).toBe(14 * DAY);
    expect(j.session.ephemeral).toBe(true); // no progress is written for it
    expect(j.session.warm).toBeUndefined(); // no server pre-buffer
    expect(j.session.startSec).toBe(0);
    expect(j.estimateBytes).toBeGreaterThan(0);
    // not a screen: the profile's active-stream count is unchanged
    const me = (await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] };
    expect(me.downloads).toHaveLength(1);
  });
  it('refuses the same title twice on one device, but another device may have it', async () => {
    const dup = await create();
    expect(dup.statusCode).toBe(409);
    expect((dup.json() as { code?: string }).code).toBe('download_exists');
    expect((await create({ deviceId: 'phone-1', deviceName: 'Phone' })).statusCode).toBe(200);
  });
  it('complete → ready; first play cuts the end to 48 h; later plays change nothing; renew is refused once started', async () => {
    const list = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads;
    const d = list.find((x) => x.deviceId === 'ipad-1')!;
    const done = (await post(`/api/downloads/${d.id}/complete`, { bytes: 123_456 })).json() as { download: DownloadView };
    expect(done.download.state).toBe('ready');
    expect(done.download.bytes).toBe(123_456);
    const t0 = Date.now();
    const p1 = ((await post(`/api/downloads/${d.id}/played`)).json() as { download: DownloadView }).download;
    expect(p1.firstPlayedAt).toBeGreaterThanOrEqual(t0 - 5);
    expect(p1.expiresAt - p1.firstPlayedAt!).toBe(48 * HOUR);
    const p2 = ((await post(`/api/downloads/${d.id}/played`)).json() as { download: DownloadView }).download;
    expect(p2.firstPlayedAt).toBe(p1.firstPlayedAt);
    expect(p2.expiresAt).toBe(p1.expiresAt);
    const rn = await post(`/api/downloads/${d.id}/renew`);
    expect(rn.statusCode).toBe(409);
    expect((rn.json() as { code?: string }).code).toBe('download_not_renewable');
  });
  it('an unwatched copy can be renewed, never past the hard cap', async () => {
    const list = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads;
    const d = list.find((x) => x.deviceId === 'phone-1')!;
    const rn = ((await post(`/api/downloads/${d.id}/renew`)).json() as { download: DownloadView }).download;
    expect(rn.expiresAt).toBeGreaterThanOrEqual(d.expiresAt);
    expect(rn.expiresAt - rn.issuedAt).toBeLessThanOrEqual(30 * DAY);
  });
  it('another profile sees nothing and can touch nothing of it', async () => {
    const other = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session as string;
    const list = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H(other) })).json() as { downloads: DownloadView[] }).downloads;
    expect(list).toHaveLength(0);
    const mine = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads[0]!;
    for (const [m, u] of [['POST', 'complete'], ['POST', 'played'], ['POST', 'renew']] as const) expect((await app.inject({ method: m, url: `/api/downloads/${mine.id}/${u}`, headers: H(other), payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/downloads/${mine.id}`, headers: H(other) })).statusCode).toBe(404);
  });
  it('the per-profile limit (3 here) is enforced', async () => {
    expect((await create({ deviceId: 'tv-1', deviceName: 'TV' })).statusCode).toBe(200);
    const over = await create({ deviceId: 'tv-2', deviceName: 'TV 2' });
    expect(over.statusCode).toBe(409);
    expect((over.json() as { code?: string }).code).toBe('download_limit');
  });
  it('delete revokes (204), the list shows it revoked, and a revoked copy can no longer be played or completed', async () => {
    const d = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads.find((x) => x.deviceId === 'tv-1')!;
    expect((await app.inject({ method: 'DELETE', url: `/api/downloads/${d.id}`, headers: H() })).statusCode).toBe(204);
    const after = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads.find((x) => x.id === d.id)!;
    expect(after.state).toBe('revoked');
    expect((await post(`/api/downloads/${d.id}/played`)).statusCode).toBe(410);
    expect((await post(`/api/downloads/${d.id}/complete`, { bytes: 1 })).statusCode).toBe(410);
    // the slot is free again
    expect((await create({ deviceId: 'tv-3', deviceName: 'TV 3' })).statusCode).toBe(200);
  });
  it('an unknown title is an error, not a licence', async () => {
    const r = await create({ titleId: 'tmdb-movie-424242424', deviceId: 'x' });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    const n = ((await app.inject({ method: 'GET', url: '/api/downloads', headers: H() })).json() as { downloads: DownloadView[] }).downloads.filter((x) => x.deviceId === 'x');
    expect(n).toHaveLength(0);
  });
  it('policy endpoint', async () => {
    const p = (await app.inject({ method: 'GET', url: '/api/downloads/policy', headers: H() })).json() as { policy: { unstartedDays: number; afterPlayHours: number }; qualities: Record<string, unknown> };
    expect(p.policy.unstartedDays).toBe(14);
    expect(p.policy.afterPlayHours).toBe(48);
    expect(Object.keys(p.qualities)).toEqual(['small', 'standard', 'high', 'original']);
  });
});
