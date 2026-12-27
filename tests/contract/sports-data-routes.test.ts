// Batch 1 routes at the BFF: every new sports route keeps the kids guard, validates its input, and the source-health / ratings routes answer for adults.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Profile } from '../../shared/types';
import { API } from '../../shared/api';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let adult = '';
let kid = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string; profile: Profile };

beforeAll(async () => {
  fakes = await startFakes({});
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-sd-'));
  ({ app } = (await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, STATE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off',
  }))) as { app: FastifyInstance });
  await app.ready();
  adult = (await login(J.IDS.edison, '1234')).session;
  kid = (await login(J.IDS.kids)).session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

const idRoutes = [API.sportsPlayerCareer, API.sportsPlayerSplits, API.sportsPlayerGameLog];
const teamRoutes = [API.sportsTeamDepth, API.sportsTeamInjuries];

describe('kids profiles get no sports data from any new route', () => {
  for (const url of idRoutes) it(`${url} -> 403`, async () => expect((await app.inject({ method: 'GET', url: `${url}?league=nba&id=3945274`, headers: H(kid) })).statusCode).toBe(403));
  for (const url of teamRoutes) it(`${url} -> 403`, async () => expect((await app.inject({ method: 'GET', url: `${url}?league=nba&id=13`, headers: H(kid) })).statusCode).toBe(403));
  it('team statistics and ratings answer empty', async () => {
    expect((await app.inject({ method: 'GET', url: `${API.sportsLeagueTeamStats}?league=nba`, headers: H(kid) })).json()).toMatchObject({ teams: [] });
    expect((await app.inject({ method: 'GET', url: `${API.sportsRatings}?league=nba`, headers: H(kid) })).json()).toMatchObject({ ratings: [] });
  });
  it('source health and open-data modules -> 403', async () => {
    expect((await app.inject({ method: 'GET', url: API.sportsSourceHealth, headers: H(kid) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `${API.sportsOpen}?kind=statcast`, headers: H(kid) })).statusCode).toBe(403);
  });
});

describe('input is validated before anything goes upstream', () => {
  it('unknown league -> 400, bad id -> 400', async () => {
    expect((await app.inject({ method: 'GET', url: `${API.sportsPlayerCareer}?league=nope&id=1`, headers: H(adult) })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `${API.sportsPlayerSplits}?league=nba&id=abc`, headers: H(adult) })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `${API.sportsTeamDepth}?league=nba&id=../x`, headers: H(adult) })).statusCode).toBe(400);
  });
});

describe('adult routes that need no network', () => {
  it('source health lists every source with a kill switch and a state', async () => {
    const r = (await app.inject({ method: 'GET', url: API.sportsSourceHealth, headers: H(adult) })).json() as { sources: { id: string; state: string; killSwitch: string }[] };
    const ids = r.sources.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['espn', 'espn-core', 'mlb', 'savant', 'nhl', 'moneypuck', 'nflverse', 'openf1', 'jolpica', 'cricsheet', 'statsbomb', 'open-meteo']));
    for (const s of r.sources) { expect(['ok', 'stale', 'hidden']).toContain(s.state); expect(s.killSwitch).toMatch(/^SRC_/); }
  });
  it('ratings: NBA and NFL are rank only, NHL is not shipped, soccer and MLB may give a pregame estimate', async () => {
    const get = async (league: string) => (await app.inject({ method: 'GET', url: `${API.sportsRatings}?league=${league}`, headers: H(adult) })).json() as { shipped: boolean; use: string; est: boolean; ratings: unknown[] };
    expect(await get('nba')).toMatchObject({ shipped: true, use: 'rank', est: true });
    expect(await get('nfl')).toMatchObject({ use: 'rank' });
    expect(await get('nhl')).toMatchObject({ shipped: false, use: 'none', ratings: [] });
    expect(await get('mlb')).toMatchObject({ use: 'pregame' });
    // one league's clubs only (the soccer file holds five leagues; Dec 2026 audit: the Premier League table listed 158 clubs from all five)
    expect((await get('eng.1')).ratings.length).toBe(20);
  });
});

describe('the sports source is down', () => {
  it('headlines say so instead of answering "none" (the News tab read "No headlines right now.")', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-sn-'));
    let up = false;
    const fetchImpl = (async (u: string | URL | Request, init?: RequestInit) => {
      if (!/espn\.com/.test(String(u))) return fetch(u, init);
      if (!up) throw new TypeError('fetch failed');
      return Response.json({ articles: [] });
    }) as typeof fetch;
    const two = ((await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: '/nonexistent', HEADSTORE: 'off' }), { fetchImpl })) as { app: FastifyInstance }).app;
    try {
      await two.ready();
      const s = ((await two.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.edison, pin: '1234' } })).json() as { session: string }).session;
      const ask = () => two.inject({ method: 'GET', url: `${API.sportsNews}?league=nba`, headers: H(s) });
      expect((await ask()).statusCode).toBe(502);
      up = true;
      expect((await ask()).statusCode).toBe(200);
    } finally {
      await two.close();
    }
  });
});
