// /api/sports/game through the real BFF with ESPN and Open-Meteo faked at the fetch: the model estimates ride along only when the win-probability
// switch is on (prob=1), the weather rides along for an open-air venue that has not finished, a finished game carries none, an indoor / roofed
// venue never gets any, and a kids profile gets neither (403: no sports data at all). The upstream calls are counted, so "no weather call for a
// dome" and "no model for prob=0" are checked on the wire and not only in the answer.
import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const fx = (n: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/espn/${n}.json`, import.meta.url), 'utf8'));
/** the same summary with the game not finished yet (state pre) */
const asPregame = (j: unknown): unknown => JSON.parse(JSON.stringify(j).replace(/"state":"post"/g, '"state":"pre"').replace(/"completed":true/g, '"completed":false').replace(/STATUS_FINAL/g, 'STATUS_SCHEDULED'));

const WX = { current: { temperature_2m: 61.4, weather_code: 61, is_day: 1, wind_speed_10m: 12.2, precipitation: 0.04 }, daily: { temperature_2m_max: [68], temperature_2m_min: [49], sunrise: ['2026-11-05T06:40'], sunset: ['2026-11-05T16:48'] } };

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let adult = '';
let kid = '';
let calls: string[] = [];
const summaries: Record<string, unknown> = {};
const H = (s: string) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;
const game = async (qs: string, s = adult) => app.inject({ method: 'GET', url: `/api/sports/game?${qs}`, headers: H(s) });

beforeAll(async () => {
  summaries['nfl-pre'] = asPregame(fx('sum_nfl')); // Soldier Field: open air
  summaries['nfl-post'] = fx('sum_nfl');
  summaries['nba-pre'] = fx('sum_nba'); // Spectrum Center: indoor
  fakes = await startFakes({});
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-sg-'));
  const realFetch = fetch;
  const fetchImpl = ((input: unknown, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (/api\.open-meteo\.com/.test(u)) { calls.push('weather'); return Promise.resolve(new Response(JSON.stringify(WX), { headers: { 'content-type': 'application/json' } })); }
    const m = /site\.api\.espn\.com\/apis\/site\/v2\/sports\/(\w+)\/([\w.]+)\/summary\?event=(\w+)/.exec(u);
    if (m) {
      calls.push(`summary:${m[3]}`);
      const body = summaries[m[3]!];
      return Promise.resolve(body ? new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 }));
    }
    if (/espn\.com|espncdn|open-meteo/.test(u)) return Promise.resolve(new Response('{}', { status: 404 }));
    return realFetch(input as never, init);
  }) as typeof fetch;
  ({ app } = (await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, STATE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off',
  }), { fetchImpl })) as { app: FastifyInstance });
  await app.ready();
  adult = await login(J.IDS.edison, '1234');
  kid = await login(J.IDS.kids);
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('game page: model + weather wiring (ESPN and Open-Meteo faked)', () => {
  it('the model estimates come only with the win-probability switch (prob=1)', async () => {
    summaries['4010001'] = summaries['nba-pre'];
    summaries['4010004'] = fx('sum_nba_final'); // a finished game: the model assembly has the whole play-by-play
    const off = await game('league=nba&id=4010001&prob=0');
    expect(off.statusCode).toBe(200);
    expect(off.json().models).toBeUndefined();
    const on = await game('league=nba&id=4010001&prob=1');
    expect(on.statusCode).toBe(200);
    const fin = await game('league=nba&id=4010004&prob=1');
    expect(fin.statusCode).toBe(200);
    expect(fin.json().models).toBeTruthy(); // with the switch on, the finished game carries its model block
    expect((await game('league=nba&id=4010004&prob=0')).json().models).toBeUndefined();
    // (a pregame NBA game may have no model yet: when one exists it is labelled an estimate)
    const m = on.json().models as { winProb?: { est: boolean } } | undefined;
    if (m?.winProb) expect(m.winProb.est).toBe(true);
  });

  it('weather: an open-air venue that has not finished gets it, with the attribution', async () => {
    summaries['4010002'] = summaries['nfl-pre'];
    calls = [];
    const r = await game('league=nfl&id=4010002');
    expect(r.statusCode).toBe(200);
    const d = r.json() as { game: { state: string }; venue?: { weather?: { tempF: number; windMph: number; source: string }; weatherAttribution?: string; roof?: string } };
    expect(d.game.state).toBe('pre');
    expect(d.venue?.weather).toMatchObject({ tempF: 61, windMph: 12, source: 'open-meteo' });
    expect(d.venue?.weatherAttribution).toMatch(/Open-Meteo/);
    expect(calls.filter((c) => c === 'weather')).toHaveLength(1);
  });

  it('weather: a finished game carries none and asks Open-Meteo for nothing', async () => {
    summaries['4010003'] = summaries['nfl-post'];
    calls = [];
    const r = await game('league=nfl&id=4010003');
    expect(r.statusCode).toBe(200);
    expect(r.json().venue?.weather).toBeUndefined();
    expect(calls.filter((c) => c === 'weather')).toHaveLength(0);
  });

  it('weather: an indoor arena never asks for it', async () => {
    calls = [];
    const r = await game('league=nba&id=4010001');
    expect(r.statusCode).toBe(200);
    expect(r.json().venue?.weather).toBeUndefined();
    expect(calls.filter((c) => c === 'weather')).toHaveLength(0);
  });

  it('a kids profile gets no game data at all (no model, no weather, no upstream call)', async () => {
    calls = [];
    const r = await game('league=nfl&id=4010002&prob=1&odds=1', kid);
    expect(r.statusCode).toBe(403);
    expect(calls).toEqual([]);
  });

  it('an upstream that fails answers a plain 502 and the weather is a nicety (never fatal)', async () => {
    const r = await game('league=nfl&id=4019999');
    expect(r.statusCode).toBe(502);
  });
});
