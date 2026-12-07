// Accuracy of what the pages list, through the live BFF against the fakes (checks first run on the NAS on 6 Dec 2026):
//  · a show's page lists only seasons that have episodes: TMDB's announced-but-empty season (Severance S3, Bluey S4 on the NAS) is no tile
//  · Live TV recordings (Jellyfin's DVR library) are not films or shows: not in Browse "On your NAS", Ready to play or search
//  · the Anime / International / Reality rows have a "See all" (there is no /genre page for them)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowseResult, HomeData, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const get = async <T>(url: string): Promise<T> => {
  const r = await app.inject({ method: 'GET', url, headers: { 'x-evsiu-session': sid } });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
  return r.json() as T;
};

// a series with two seasons of four episodes and a third TMDB announces with no episodes yet
const SHOW = 970117;
const announced = {
  id: SHOW, name: 'Announced Third', originalName: 'Announced Third', overview: '', posterPath: '/a3.jpg', backdropPath: '/a3b.jpg', genres: [{ id: 18, name: 'Drama' }],
  voteAverage: 7.1, popularity: 300, originalLanguage: 'en', firstAirDate: '2023-09-01', episodeRunTime: [45], numberOfSeasons: 3, status: 'Returning Series',
  seasons: [
    ...[1, 2].map((sn) => ({ id: 8000 + sn, airDate: '2024-01-01', episodeCount: 4, name: `Season ${sn}`, overview: '', posterPath: null, seasonNumber: sn })),
    { id: 8003, airDate: null, episodeCount: 0, name: 'Season 3', overview: '', posterPath: null, seasonNumber: 3 },
  ],
  contentRatings: { results: [{ iso_3166_1: 'US', rating: 'TV-14' }] }, credits: { cast: [], crew: [] }, relatedVideos: [],
};
const recording = (id: string, name: string, type: 'Movie' | 'Series', year?: number) => ({
  Id: id, Name: name, SortName: name, Type: type, ProductionYear: year, DateCreated: '2026-11-04T23:05:00Z', ProviderIds: {}, Genres: [], ImageTags: {}, LocationType: 'FileSystem',
  Path: `/config/data/livetv/recordings/${name.replace(':', ' ')}${type === 'Movie' ? `/${name.replace(':', ' ')} 2026_11_04_23_05_00.ts` : ''}`,
});

beforeAll(async () => {
  fakes = await startFakes({
    seerrOverrides: { [`/api/v1/tv/${SHOW}`]: announced, [`/api/v1/tv/${SHOW}/season/3`]: { id: 8003, seasonNumber: 3, name: 'Season 3', airDate: null, episodes: [] } },
    extraJellyfinItems: [recording('0000000000000000000000000000aa01', 'Live: SportsCenter', 'Movie', 1979), recording('0000000000000000000000000000aa02', 'Live: Countdown to Election Night', 'Series')] as never,
  });
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-accuracy-')), WEB_DIR: '/nonexistent', NETFLIX_TOP10: 'off' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('season tiles', () => {
  it('an announced season with no episodes is not a tile; the aired seasons keep every episode', async () => {
    const t = await get<TitleDetail>(`/api/title/show/tmdb-tv-${SHOW}`);
    expect(t.seasons?.map((s) => [s.number, s.episodes.length])).toEqual([[1, 4], [2, 4]]);
    expect(t.seasons!.flatMap((s) => s.episodes).every((e) => e.title.length > 0)).toBe(true);
  });
});

describe('Live TV recordings are not films or shows', () => {
  it('Browse "On your NAS" lists the library without them', async () => {
    const b = await get<BrowseResult>('/api/browse?where=nas&sort=added');
    const names = b.items.map((t) => t.title);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => n.startsWith('Live:'))).toEqual([]);
  });
  it('nor does search', async () => {
    const r = await get<{ items?: { title: string }[]; results?: { title: string }[] }>('/api/search/page?q=sportscenter');
    expect(JSON.stringify(r)).not.toContain('Live: SportsCenter');
  });
});

describe('every category row links to all of it', () => {
  it('Anime, International and Reality rows carry a See all to the page that lists them', async () => {
    const h = await get<HomeData>('/api/home/show');
    const want: Record<string, string> = { 'cat-anime': '/collections/anime', 'cat-international': '/theme/foreign-language', 'cat-reality': '/theme/reality' };
    for (const r of h.rows) if (want[r.id]) expect(r.seeAll, r.id).toBe(want[r.id]);
    for (const r of h.rows) if (r.id.startsWith('cat-')) expect(r.seeAll, r.id).toBeTruthy();
  });
});
