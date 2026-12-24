// Genres TMDB has no id for (Noir; Horror and Thriller series ...) are found by TMDB's keyword of that name: Browse > Noir opened an
// empty page on the live server (24 Dec 2026), and "Horror + TV Shows" in Browse was an empty list.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENRES } from '../../shared/genres';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const KEYWORDS: Record<string, number> = { 'film noir': 1, 'neo-noir': 2, sports: 3, horror: 4, romance: 5, thriller: 6 }; // (no "music")
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const asked: { kind: string; keywords?: string }[] = [];
const get = async (url: string) => {
  asked.length = 0;
  const r = await app.inject({ method: 'GET', url, headers: { 'x-evsiu-session': sid } });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
  return r.json();
};

beforeAll(async () => {
  fakes = await startFakes({
    seerrKeywords: KEYWORDS,
    seerrDiscover: (kind: string, q: Record<string, string>) => {
      asked.push({ kind, keywords: q.keywords });
      return {
        page: Number(q.page ?? 1), totalPages: 1, totalResults: 1,
        results: Number(q.page ?? 1) > 1 ? [] : [kind === 'movie'
          ? { id: 996, mediaType: 'movie', title: 'Double Indemnity', releaseDate: '1944-07-06', genreIds: [80, 53], originalLanguage: 'en', popularity: 20, voteAverage: 8.1, voteCount: 1900 }
          : { id: 997, mediaType: 'tv', name: 'Perry Mason', firstAirDate: '2020-06-21', genreIds: [80, 18], originalLanguage: 'en', popularity: 20, voteAverage: 7.6, voteCount: 400 }],
      };
    },
  } as Parameters<typeof startFakes>[0]);
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'genre-kw-')) } as NodeJS.ProcessEnv);
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app.close();
  await fakes.close();
});

describe('a genre TMDB has no id for', () => {
  it('Noir has a film row and a series row', async () => {
    const r = await get('/api/genre/noir');
    expect(r.rows.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['g-movies', 'g-shows']));
    expect(asked.map((a) => a.keywords)).toEqual(['1|2', '1|2']);
  });
  it('its "See all" lists them too, though TMDB calls them Crime', async () => {
    const r = await get('/api/browse?genre=noir');
    expect(r.items.map((t: { title: string }) => t.title).sort()).toEqual(['Double Indemnity', 'Perry Mason']);
  });
  it('Horror series come by keyword; horror films by the genre', async () => {
    expect((await get('/api/browse?genre=horror&kind=show')).items).toHaveLength(1);
    await get('/api/browse?genre=horror&kind=movie');
    expect(asked.every((a) => !a.keywords)).toBe(true);
  });
  it('no such keyword: an empty list, never every series there is', async () => {
    expect((await get('/api/browse?genre=music&kind=show')).items).toEqual([]);
    expect(asked).toEqual([]);
  });
  it('no genre page is empty', async () => {
    for (const g of GENRES) expect((await get(`/api/genre/${g.id}`)).rows.length, g.name).toBeGreaterThan(0);
  });
});
