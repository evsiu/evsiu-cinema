// Phase 2 item 4 · the arr webhook through the real BFF: token (header, constant time), the host check does not apply to it, body limit,
// events beyond Download, idempotence, and the long-poll on /api/status/:id (held until an event wakes it).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';
const TOKEN = 'hook-secret-123';
const post = (body: unknown, headers: Record<string, string> = { 'x-evsiu-hook': TOKEN }, url = '/api/hooks/arr') =>
  app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', host: 'sonarr-callback.internal:3000', ...headers }, payload: JSON.stringify(body) });

beforeAll(async () => {
  process.env.ARR_WEBHOOK_TOKEN = TOKEN;
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-hooks-')), WEB_DIR: '/nonexistent',
  });
  const built = await buildApp(cfg);
  app = built.app;
  catalog = built.catalog as LiveCatalog;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  delete process.env.ARR_WEBHOOK_TOKEN;
  await app?.close();
  await fakes?.close();
});

describe('POST /api/hooks/arr', () => {
  it('refuses a missing or wrong token (401), accepts the header, still accepts ?token=', async () => {
    expect((await post({ eventType: 'Grab' }, {})).statusCode).toBe(401);
    expect((await post({ eventType: 'Grab' }, { 'x-evsiu-hook': 'nope' })).statusCode).toBe(401);
    expect((await post({ eventType: 'Test' })).json()).toMatchObject({ ok: true, test: true });
    expect((await post({ eventType: 'Test' }, {}, `/api/hooks/arr?token=${TOKEN}`)).statusCode).toBe(200);
  });

  it('answers to an arr container host name (the 421 host check does not apply to this route), and still applies elsewhere', async () => {
    expect((await post({ eventType: 'Test' })).statusCode).toBe(200);
    const other = await app.inject({ method: 'GET', url: '/api/profiles', headers: { host: 'sonarr-callback.internal:3000' } });
    expect(other.statusCode).toBe(421);
  });

  it("lets AltMount's API and the app's own NZBs through by the container name too (friends' Radarr and Sonarr call evsiu-cinema:8080)", async () => {
    const from = { host: 'evsiu-cinema:8080' };
    const urls = ['/api/hooks/sab/api?mode=version', `/api/hooks/nzb/x.nzb?token=${TOKEN}`, `/api/hooks/nzb-fresh/x.nzb?token=${TOKEN}`, `/api/hooks/nzb-spot/x.nzb?token=${TOKEN}`];
    for (const url of urls) expect((await app.inject({ method: 'GET', url, headers: from })).statusCode, url).not.toBe(421);
    for (const url of ['/api/hooks/sab/other', '/api/hooks/nzb-spot/../profiles', '/api/hooks/sab/apiary'])
      expect((await app.inject({ method: 'GET', url, headers: from })).statusCode, url).toBe(421);
  });

  it('limits the body', async () => {
    const big = { eventType: 'Health', message: 'x'.repeat(200_000) };
    expect((await post(big)).statusCode).toBe(413);
  });

  it('ignores junk, handles Grab / Download / Delete / ManualInteractionRequired / Health, and a repeated event is a no-op', async () => {
    expect((await post({ eventType: 'Rename' })).json()).toMatchObject({ ignored: true });
    const before = { ...catalog.hookCounters };
    const grab = { eventType: 'Grab', movie: { tmdbId: 603 }, downloadId: 'D1' };
    expect((await post(grab)).json()).toMatchObject({ ok: true, handled: true });
    expect((await post(grab)).json()).toMatchObject({ ok: true, handled: false, duplicate: true });
    expect(catalog.stages.get('movie:603')).toBe('grabbed');
    await post({ eventType: 'ManualInteractionRequired', movie: { tmdbId: 603 }, downloadId: 'D1' });
    expect(catalog.stages.attention('movie:603')).toBe('ManualInteractionRequired');
    await post({ eventType: 'MovieFileDelete', movie: { tmdbId: 603 } });
    expect(catalog.stages.get('movie:603')).toBeUndefined();
    await post({ eventType: 'Health', level: 'warning', type: 'IndexerStatusCheck' });
    await post({ eventType: 'Download', movie: { tmdbId: 603, folderPath: '/etc' }, downloadId: 'D2' });
    expect(catalog.stages.get('movie:603')).toBe('importing');
    expect(catalog.hookCounters.received).toBeGreaterThan(before.received);
    expect(catalog.hookCounters.duplicates).toBe(before.duplicates + 1);
    expect(catalog.hookCounters.health).toBe(before.health + 1);
  });

  it('restart-guard: allowed when idle, refused for a bad token, refused after a playback report', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/hooks/restart-guard' })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'GET', url: '/api/hooks/restart-guard', headers: { 'x-evsiu-hook': TOKEN } });
    expect(ok.json()).toMatchObject({ allowed: true });
    (catalog as unknown as { lastPlaybackReport: number }).lastPlaybackReport = Date.now() - 60_000;
    const no = await app.inject({ method: 'GET', url: '/api/hooks/restart-guard', headers: { 'x-evsiu-hook': TOKEN } });
    expect(no.json()).toMatchObject({ allowed: false });
  });
});

describe('GET /api/status/:id long-poll', () => {
  it('is held until the item is notified, and a changed signature answers at once', async () => {
    const id = 'tmdb-movie-900002';
    await app.inject({ method: 'POST', url: '/api/request', headers: { 'x-evsiu-session': sid }, payload: { titleId: id } });
    const plain = await app.inject({ method: 'GET', url: `/api/status/${id}`, headers: { 'x-evsiu-session': sid } });
    expect(plain.statusCode).toBe(200);
    const ev = plain.json().event as { step: string; progress: number; message: string };
    expect(['ready', 'failed']).not.toContain(ev.step);
    const sig = `${ev.step}|${Math.round(ev.progress * 100)}|${ev.message}`;
    // changed signature → immediate
    let t = Date.now();
    await app.inject({ method: 'GET', url: `/api/status/${id}?wait=3&sig=other`, headers: { 'x-evsiu-session': sid } });
    expect(Date.now() - t).toBeLessThan(1500);
    // same signature → held until woken
    t = Date.now();
    const held = app.inject({ method: 'GET', url: `/api/status/${id}?wait=3&sig=${encodeURIComponent(sig)}`, headers: { 'x-evsiu-session': sid } });
    setTimeout(() => catalog.waiters.notify('movie:900002'), 300);
    const r = await held;
    expect(r.statusCode).toBe(200);
    const dt = Date.now() - t;
    expect(dt).toBeLessThan(2000);
    // the mock pipeline moves on by itself within ~250 ms (searching -> found -> ready), so a changed signature may legitimately answer at once;
    // only an unchanged one proves the hold (StatusWaiters' own wake / timeout are covered in tests/unit/arr-events.test.ts)
    const now = r.json().event as { step: string; progress: number; message: string };
    if (`${now.step}|${Math.round(now.progress * 100)}|${now.message}` === sig) expect(dt).toBeGreaterThanOrEqual(250);
  });
});
