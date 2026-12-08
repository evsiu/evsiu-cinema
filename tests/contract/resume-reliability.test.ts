// Resume reliability through the real BFF against the fake Jellyfin (which, like Jellyfin, stores any playback report as the user's
// position with a NEW LastPlayedDate): docs/notes/resume-reliability-2026-11-05.md.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import type { PositionInfo } from '../../shared/api';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const MERIDIAN = 'tmdb-movie-900001';
const KEY = 'movie:tmdb:900001';
const play = async (id = MERIDIAN, payload: Record<string, unknown> = {}) => (await app.inject({ method: 'POST', url: `/api/play/${id}`, headers: H(), payload })).json() as PlaybackSession;
const report = (s: PlaybackSession, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop', extra: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec, event, ...extra } });
const ledger = () => catalog.state.ledger.get(J.IDS.edison, KEY);
const jfPos = () => (fakes.state.userData.get(J.IDS.edison)?.get(J.IDS.meridian)?.PlaybackPositionTicks ?? 0) / 10_000_000;

beforeAll(async () => {
  fakes = await startFakes({});
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-rr-'));
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', LAN_CIDRS: '127.0.0.0/8' });
  ({ app, catalog } = (await buildApp(cfg)) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  sid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.edison, pin: '1234' } })).json() as { session: string }).session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('the saved spot survives bad reports', () => {
  it('watch to 30:00, then a player that never got going (0.3 s, then a stop at 1.5 s) leaves the saved spot, in the ledger AND in Jellyfin', async () => {
    const s1 = await play();
    await report(s1, 1800, 'progress');
    await report(s1, 1800, 'stop');
    expect(ledger()?.positionSec).toBe(1800);
    expect(jfPos()).toBe(1800);
    // the next play resumes 4 s before it
    const s2 = await play();
    expect(s2.startSec).toBe(1796);
    // hls.js reads 0.3 s until its seek lands; the app is closed before that (or a shell flushes a stale state)
    await report(s2, 0.3, 'progress');
    await report(s2, 1.5, 'stop');
    expect(ledger()?.positionSec).toBe(1800);
    expect(jfPos()).toBe(1800); // before the fix Jellyfin held 1.5 s with a newer date and the next Play adopted it
    const s3 = await play();
    expect(s3.startSec).toBe(1796);
    await report(s3, 1796, 'stop'); // leave at once: the rewound start is reported
    expect(ledger()?.positionSec).toBe(1800);
  });

  it('open and close three more times: the resume point does not creep back', async () => {
    for (let n = 0; n < 3; n++) {
      const s = await play();
      expect(s.startSec).toBe(1796);
      await report(s, 1797.2, 'stop');
    }
    expect(ledger()?.positionSec).toBe(1800);
    expect(jfPos()).toBe(1800);
  });

  it('a real continuation is saved as it is: watch on to 31:10, leave, resume at 31:06', async () => {
    const s = await play();
    await report(s, 1850, 'progress');
    await report(s, 1870, 'stop');
    expect(ledger()?.positionSec).toBe(1870);
    expect((await play()).startSec).toBe(1866);
  });
});

describe('two writers, clocks and late reports', () => {
  it('a TV whose clock is 10 minutes slow still wins over an older report from another client', async () => {
    const s = await play();
    const slow = Date.now() - 600_000;
    await report(s, 2400, 'progress', { at: slow, sentAt: slow });
    expect(ledger()?.positionSec).toBe(2400);
    expect(Math.abs((ledger()?.updatedAt ?? 0) - Date.now())).toBeLessThan(5000); // put on the server's clock
  });

  it('a report held on the device for an hour (queued) does not overwrite what the server has since', async () => {
    const s = await play();
    const now = Date.now();
    await report(s, 100, 'progress', { at: now - 3_600_000, sentAt: now, queued: true });
    expect(ledger()?.positionSec).toBe(2400);
    expect(jfPos()).toBe(2400);
  });

  it('a late report from a dead play session (the server restarted) still lands if it is newer', async () => {
    const now = Date.now();
    const r = await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: J.IDS.meridian, mediaSourceId: 'ms1', playSessionId: 'gone', positionSec: 2600, event: 'progress', at: now, sentAt: now, queued: true, durationSec: 134 * 60 } });
    expect(r.statusCode).toBe(200);
    expect(ledger()?.positionSec).toBe(2600);
  });
});

describe('what the app can show about it', () => {
  it('GET /api/playback/position/:itemId says what the ledger and Jellyfin hold', async () => {
    const p = (await app.inject({ method: 'GET', url: `/api/playback/position/${J.IDS.meridian}`, headers: H() })).json() as PositionInfo;
    expect(p.ledger).toMatchObject({ positionSec: 2600, played: false, source: 'report' });
    expect(p.jellyfin?.positionSec).toBe(2600);
    expect(p.title).toContain('The Long Meridian');
    expect(Math.abs(p.serverNow - Date.now())).toBeLessThan(5000);
  });
});

describe('a transcoded (HLS) session: the position is source time, the transcode starts at the resume point', () => {
  it('resumes Ashfall at 50:00 - 4 s, asks Jellyfin to start the transcode there, and a bad stop does not move it', async () => {
    fakes.state.ashfallInLibrary = true;
    catalog.invalidateIndex();
    await catalog.tmdbIndex();
    const caps = { h264: true, aac: true };
    const s1 = await play('tmdb-movie-900002', { caps });
    expect(s1.protocol).toBe('hls');
    await report(s1, 3000, 'progress');
    await report(s1, 3000, 'stop');
    const n = fakes.calls.length;
    const s2 = await play('tmdb-movie-900002', { caps });
    expect(s2.protocol).toBe('hls');
    expect(s2.startSec).toBe(2996);
    const pbi = fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && c.path.endsWith('/PlaybackInfo'));
    if (pbi.length) expect(JSON.stringify(pbi[0].body) + JSON.stringify(pbi[0].query)).toMatch(/29960000000/); // StartTimeTicks: the transcode begins at the resume point
    await report(s2, 0.4, 'progress'); // hls.js before its seek landed
    await report(s2, 2.1, 'stop');
    expect(catalog.state.ledger.get(J.IDS.edison, 'movie:tmdb:900002')?.positionSec).toBe(3000);
    expect((await play('tmdb-movie-900002', { caps })).startSec).toBe(2996);
  });
});
