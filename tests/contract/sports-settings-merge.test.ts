// R18/R19 (sports audit, Dec 2026): favourite teams and the per-profile sports switches are never lost when another device writes its settings.
// The BFF merges the keys a newer client says it changed into the stored copy; an older client's whole copy still replaces it (unchanged behaviour).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/settings', headers: H(), payload });
const get = async () => (await app.inject({ method: 'GET', url: '/api/settings', headers: H() })).json() as { settings: Record<string, unknown> | null };

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-setmerge-')), WEB_DIR: '/nonexistent',
  });
  ({ app } = (await buildApp(cfg)) as { app: FastifyInstance });
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('settings merge on the BFF', () => {
  it('a stale device that changes only its volume keeps the teams and switches another device set', async () => {
    // the phone follows two teams and turns odds on
    expect((await put({ settings: { theme: 'night', favoriteTeams: ['nba:14', 'nfl:6'], sportsOdds: true }, changed: ['favoriteTeams', 'sportsOdds'] })).statusCode).toBe(200);
    // the TV, opened before that, still holds no teams and odds off; it changes the volume only
    const r = await put({ settings: { theme: 'night', favoriteTeams: [], sportsOdds: false, playerVolume: 40 }, changed: ['playerVolume'] });
    expect(r.statusCode).toBe(200);
    expect(r.json().settings).toMatchObject({ favoriteTeams: ['nba:14', 'nfl:6'], sportsOdds: true, playerVolume: 40 });
    expect((await get()).settings).toMatchObject({ favoriteTeams: ['nba:14', 'nfl:6'], sportsOdds: true, playerVolume: 40, theme: 'night' });
  });
  it('a changed key that the copy no longer has is removed (unfollowing the last team)', async () => {
    await put({ settings: { theme: 'night' }, changed: ['favoriteTeams'] });
    const s = (await get()).settings ?? {};
    expect('favoriteTeams' in s).toBe(false);
    expect(s.sportsOdds).toBe(true);
  });
  it('an older client without `changed` still replaces the copy, and junk key lists are ignored', async () => {
    await put({ settings: { theme: 'day' } });
    expect((await get()).settings).toEqual({ theme: 'day' });
    const r = await put({ settings: { theme: 'night', polluted: 1 }, changed: ['__proto__'] });
    expect(r.statusCode).toBe(200);
    expect((await get()).settings).toEqual({ theme: 'night', polluted: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
