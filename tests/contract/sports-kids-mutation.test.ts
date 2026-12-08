// Sports audit (Dec 2026, plan 01b phase 3, mutation check): a kids profile gets no odds, no win probability, no prediction and no portrait from
// ANY sports route, present or future. Every /api/sports route in shared/api.ts is called as the kids profile with every parameter a route reads;
// each must refuse (403) or answer without any market, model or person-photo field. A new route added to API without the kids guard fails here.
// Checked by mutation on 7 Dec 2026: making sportsOk() return true for kids turns this file red (see docs/notes/audit-2026-12/sports-matrix.md).
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API } from '../../shared/api';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let kid = '';

beforeAll(async () => {
  fakes = await startFakes({});
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-kids-'));
  // ESPN answers with real recorded feeds that DO carry a win-probability line, leaders with headshots and a golf field with athlete ids, so a
  // route that forgot the guard would leak them (the mutation check below depends on this)
  const fx = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');
  const realFetch = fetch;
  const json = (b: string) => Promise.resolve(new Response(b, { headers: { 'content-type': 'application/json' } }));
  const fetchImpl = ((input: unknown, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (/\/summary\?event=/.test(u)) return json(fx('espn/sum_nfl.json'));
    if (/golf\/pga\/scoreboard/.test(u)) return json(fx('espn2/pga-scoreboard-2026-12-07.json'));
    if (/basketball\/nba\/scoreboard/.test(u)) return json(fx('espn/nba.json'));
    // anything else upstream answers an empty document (a 404 would trip the source's breaker and hide the routes above)
    if (/espn\.com|espncdn|open-meteo|wikipedia|jolpi|openf1|nhle|mlb\.com|savant|moneypuck|github/.test(u)) return json('{}');
    return realFetch(input as never, init);
  }) as typeof fetch;
  ({ app } = (await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, STATE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off',
  }), { fetchImpl })) as { app: FastifyInstance });
  await app.ready();
  kid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.kids } })).json() as { session: string }).session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

/** keys that carry odds, model output, or a person's photo */
const FORBIDDEN = /^(odds|lines?|spread|moneyline|overUnder|predictor|winProb|winProbSeries|winprobability|models|elo|pregame|fair|headshot|portrait|cutout|photo)$/i;
function forbiddenKeys(v: unknown, path = '$', out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x, i) => forbiddenKeys(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (FORBIDDEN.test(k) && x != null && x !== '' && !(Array.isArray(x) && !x.length)) out.push(`${path}.${k}`); forbiddenKeys(x, `${path}.${k}`, out); }
  else if (typeof v === 'string' && /\/api\/img\/portrait\//.test(v)) out.push(`${path} (portrait URL)`);
  return out;
}

const routes = Object.entries(API).filter(([, u]) => typeof u === 'string' && u.startsWith('/api/sports')) as [string, string][];
const queries = ['league=nfl&id=401873010&odds=1&prob=1', 'league=nba&id=401585000&odds=1&prob=1', 'league=pga', 'league=nba', 'league=eng.1&id=700000&odds=1&prob=1', 'league=pga&id=9478', 'league=nba&kind=mma-card&id=1&date=2026-12-12', 'kind=cricket-live', 'kind=nfl-games'];

describe('kids profile: no odds, win probability, predictions or portraits from any sports route', () => {
  it('the route list is not empty (the API table is read)', () => expect(routes.length).toBeGreaterThan(15));
  for (const [name, url] of routes) {
    it(`${name} ${url}`, async () => {
      for (const q of queries) {
        const r = await app.inject({ method: 'GET', url: `${url}?${q}`, headers: { 'x-evsiu-session': kid } });
        if ([400, 403, 404, 502].includes(r.statusCode)) continue; // refused, or no data upstream: nothing to leak
        let body: unknown;
        try { body = r.json(); } catch { body = r.body; }
        expect(forbiddenKeys(body), `${url}?${q}`).toEqual([]);
      }
    });
  }
});
