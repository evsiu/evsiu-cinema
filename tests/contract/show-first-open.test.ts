// The first open of a show page asks its services side by side (24 Dec 2026: 0.3 to 1.1 s of waiting in line on the live server):
//  · the logo and background lookup leaves with the page's own request, not after everything else is in
//  · a long show's seasons keep six requests going; one slow season does not hold up the next six
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const SHOW = 970118;
const SEASONS = 14;
const season = (n: number) => ({ id: 9000 + n, seasonNumber: n, name: `Season ${n}`, airDate: '2020-01-01', episodes: [{ id: 90000 + n, seasonNumber: n, episodeNumber: 1, name: `Opener ${n}`, overview: '', airDate: '2020-01-01', stillPath: null }] });
const show = {
  id: SHOW, name: 'Long Runner', originalName: 'Long Runner', overview: '', posterPath: '/lr.jpg', backdropPath: '/lrb.jpg', genres: [{ id: 18, name: 'Drama' }],
  voteAverage: 7, popularity: 10, originalLanguage: 'en', firstAirDate: '2008-09-01', episodeRunTime: [45], numberOfSeasons: SEASONS, status: 'Returning Series',
  seasons: Array.from({ length: SEASONS }, (_, i) => ({ id: 9001 + i, airDate: '2020-01-01', episodeCount: 1, name: `Season ${i + 1}`, overview: '', posterPath: null, seasonNumber: i + 1 })),
  contentRatings: { results: [] }, credits: { cast: [], crew: [] }, relatedVideos: [],
};

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const real = globalThis.fetch;
/** what was asked and answered for this show, in order */
const log: string[] = [];
let running = 0;
let most = 0;

beforeAll(async () => {
  fakes = await startFakes({ seerrOverrides: { [`/api/v1/tv/${SHOW}`]: show, ...Object.fromEntries(show.seasons.map((x) => [`/api/v1/tv/${SHOW}/season/${x.seasonNumber}`, season(x.seasonNumber)])) } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const what = url.includes(`/tv/${SHOW}/images`) ? 'art' : /\/tv\/970118\/season\/(\d+)/.exec(url)?.[1] ?? (new RegExp(`/api/v1/tv/${SHOW}(\\?|$)`).test(url) ? 'detail' : '');
    if (!what) return url.includes('themoviedb.org') ? new Response('{}', { status: 404 }) : real(input, init);
    log.push(`ask ${what}`);
    if (what === 'art') return Response.json({ logos: [{ file_path: '/lrl.png', iso_639_1: 'en', vote_average: 5, vote_count: 1 }], backdrops: [{ file_path: '/lrw.jpg', iso_639_1: null, width: 3840, height: 2160, vote_average: 5, vote_count: 3 }] });
    const isSeason = what !== 'detail';
    if (isSeason) most = Math.max(most, ++running);
    // season 2 is the slow one
    await new Promise((r) => setTimeout(r, what === '2' ? 400 : 40));
    const res = await real(input, init);
    if (isSeason) running--;
    log.push(`got ${what}`);
    return res;
  }) as typeof fetch;
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_READ_TOKEN: 'test-token', CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-first-')) } as NodeJS.ProcessEnv);
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  globalThis.fetch = real;
  await app?.close();
  await fakes?.close();
});

it('asks for the art at once and keeps the seasons flowing, in order on the page', async () => {
  const r = await app.inject({ method: 'GET', url: `/api/title/show/tmdb-tv-${SHOW}`, headers: { 'x-evsiu-session': sid } });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
  expect((r.json() as TitleDetail).seasons?.map((x) => [x.number, x.episodes[0]?.title])).toEqual(Array.from({ length: SEASONS }, (_, i) => [i + 1, `Opener ${i + 1}`]));
  expect(log).toContain('ask art');
  expect(log.indexOf('ask art')).toBeLessThan(log.indexOf('got detail'));
  // every other season is asked for before the slow one answers
  expect(log.indexOf(`ask ${SEASONS}`)).toBeLessThan(log.indexOf('got 2'));
  expect(most).toBeLessThanOrEqual(6);
  expect(log.filter((x) => x === 'ask art')).toHaveLength(1);
});
