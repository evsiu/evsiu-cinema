// A film asked for outside a Play (a Continue Watching pre-warm) gets the app's checked pick when the app owns film searches
// (MOVIE_SEARCH_OWNER=app: Seerr no longer makes Radarr search on add). 12 Dec 2026: a pre-warm asked Seerr for Spider-Man: Brand New Day
// at 21:14, Radarr added it as "wanted", nothing searched it, and Play 2.5 h later still had to fetch it from scratch.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakeArrs, startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let fakes: Awaited<ReturnType<typeof startFakes>>;
let arrs: Awaited<ReturnType<typeof startFakeArrs>>;
let app: FastifyInstance;
let sid = '';
const before = process.env.MOVIE_SEARCH_OWNER;

beforeAll(async () => {
  process.env.MOVIE_SEARCH_OWNER = 'app';
  fakes = await startFakes();
  arrs = await startFakeArrs();
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-pws-'));
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', PREWARM_TAG_RADARR: '7', PREWARM_DAILY_BUDGET: '4',
    RADARR_URL: arrs.radarrUrl, RADARR_API_KEY: 'rk', SONARR_URL: arrs.sonarrUrl, SONARR_API_KEY: 'sk', LAN_CIDRS: '127.0.0.0/8',
  });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  if (before === undefined) delete process.env.MOVIE_SEARCH_OWNER;
  else process.env.MOVIE_SEARCH_OWNER = before;
  await app?.close();
  await fakes?.close();
  await arrs?.close();
});

describe('a pre-warmed film is searched by the app', () => {
  it('after Seerr takes the pre-warm, the checked pick looks for the film in Radarr', async () => {
    const n = arrs.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/prewarm', headers: { 'x-evsiu-session': sid }, payload: { titleId: 'tmdb-movie-900555', reason: 'continue-watching' } });
    expect(r.json().result).toBe('sent');
    let looks = 0;
    for (let i = 0; i < 30 && !looks; i++) {
      await sleep(100);
      looks = arrs.calls.slice(n).filter((c) => c.app === 'radarr' && c.method === 'GET' && c.path === '/api/v3/movie' && c.query.tmdbId === '900555').length;
    }
    expect(looks).toBeGreaterThan(0);
  });
});
