// Browse language filter through the live BFF (fake Seerr): the chosen original language goes to Seerr's discover (it becomes TMDB's
// with_original_language) and only that language comes back; English is the default; "any" lifts it; genre and sort combine with it.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowseResult } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const get = async (url: string): Promise<BrowseResult> => {
  const r = await app.inject({ method: 'GET', url, headers: { 'x-evsiu-session': sid } });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
  return r.json() as BrowseResult;
};
const discover = (from: number, kind: 'movies' | 'tv') => fakes.calls.slice(from).filter((c) => c.path === `/api/v1/discover/${kind}`);

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-browselang-')), WEB_DIR: '/nonexistent', NETFLIX_TOP10: 'off' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app.close();
  await fakes.close();
});

describe('Browse: language filter', () => {
  it('Korean: Seerr is asked for language=ko on every page and only Korean titles come back (movies and shows)', async () => {
    for (const kind of ['movie', 'show'] as const) {
      const n = fakes.calls.length;
      const r = await get(`/api/browse?kind=${kind}&language=ko`);
      const calls = discover(n, kind === 'movie' ? 'movies' : 'tv');
      expect(calls.length).toBe(3);
      expect(calls.every((c) => c.query.language === 'ko')).toBe(true);
      expect(r.items.length).toBeGreaterThan(0);
      expect(r.items.every((t) => t.kind === kind && t.language === 'ko')).toBe(true);
    }
  });
  it('default is English; "any" sends no language; the all-types view asks both media types', async () => {
    let n = fakes.calls.length;
    const en = await get('/api/browse?kind=movie');
    expect(discover(n, 'movies').every((c) => c.query.language === 'en')).toBe(true);
    expect(en.items.every((t) => t.language === 'en')).toBe(true);
    n = fakes.calls.length;
    const any = await get('/api/browse?kind=movie&language=any');
    expect(discover(n, 'movies').every((c) => c.query.language === undefined)).toBe(true);
    expect(new Set(any.items.map((t) => t.language))).toEqual(new Set(['en', 'ko', 'ja']));
    n = fakes.calls.length;
    const both = await get('/api/browse?language=ko&sort=newest');
    expect(discover(n, 'movies').length).toBe(3);
    expect(discover(n, 'tv').length).toBe(3);
    expect(new Set(both.items.map((t) => t.kind))).toEqual(new Set(['movie', 'show']));
  });
  it('combines with genre and sort: all three reach Seerr together', async () => {
    const n = fakes.calls.length;
    const r = await get('/api/browse?kind=movie&language=ko&genre=drama&sort=score');
    const calls = discover(n, 'movies');
    expect(calls.every((c) => c.query.language === 'ko' && c.query.genre === '18' && c.query.sortBy === 'vote_average.desc')).toBe(true);
    expect(r.items.every((t) => t.language === 'ko')).toBe(true);
  });
});
