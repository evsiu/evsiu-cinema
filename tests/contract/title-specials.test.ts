// A show's specials through the whole server: only those in the library or found by a search, and Play fetches the right one although TMDB and Sonarr
// number them differently (server/src/pipeline/specials.ts).
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TitleDetail, TitleSpecials } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { Specials } from '../../server/src/pipeline/specials';
import { episodes, IDS } from '../fixtures/jellyfin';
import { seerrFixture, startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const SHOW = 'tmdb-tv-900101';
const TVDB = 990101;
const MINE = 'aaaaaaaabbbbccccddddeeeeeeee9001';
// TMDB: 1 Deleted Scenes, 2 Making Of, 3 Christmas Special (nobody has it), 4 Gag Reel (in the library), 5 and 6 two parts of one webisode series
const TMDB = ['Deleted Scenes', 'Making Of', 'Christmas Special', 'Gag Reel', 'Blackmail: Oscar', 'Blackmail: Andy'];
// Sonarr: 1 Making Of, 2 Christmas Special, 3 Gag Reel, 5 Deleted Scenes, 6 the whole series
const SONARR: [number, string][] = [[1, 'Making Of'], [2, 'Christmas Special'], [3, 'Gag Reel'], [5, 'Deleted Scenes'], [6, 'Webisodes: Blackmail']];
const rows = SONARR.map(([n, title]) => ({ id: 8000 + n, seriesId: 41, seasonNumber: 0, episodeNumber: n, title, monitored: n === 2, hasFile: n === 3, airDateUtc: '2024-01-01T00:00:00Z' }));
const asked: { path: string; body: { episodeIds?: number[] } }[] = [];
let fakes: Awaited<ReturnType<typeof startFakes>>;
let arr: FastifyInstance;
let app: FastifyInstance;
let catalog: LiveCatalog;
let searches = 0;
const sid: Record<string, string> = {};
const req = (url: string, o: object = {}, who = 'edison') => app.inject({ url, headers: { 'x-evsiu-session': sid[who]! }, ...o });
const list = (r: TitleSpecials) => r.season?.episodes.map((e) => [e.id, e.number, e.title, e.availability.state]);

beforeAll(async () => {
  arr = Fastify();
  arr.get<{ Querystring: { tvdbId?: string } }>('/api/v3/series', async () => [{ id: 41, title: 'Low Tide', tvdbId: TVDB, tmdbId: 900101, monitored: true, seasons: [], statistics: { episodeCount: 4, episodeFileCount: 4, totalEpisodeCount: 7 } }]);
  arr.get<{ Querystring: { seasonNumber?: string } }>('/api/v3/episode', async () => rows);
  arr.get('/api/v3/queue', async () => ({ records: [], totalRecords: 0 }));
  arr.get('/api/v3/history/series', async () => []);
  arr.put('/api/v3/episode/monitor', async (r) => (asked.push({ path: 'monitor', body: r.body as object }), {}));
  arr.post('/api/v3/command', async (r) => (asked.push({ path: 'command', body: r.body as object }), { id: 1 }));
  await arr.listen({ port: 0, host: '127.0.0.1' });
  const show = seerrFixture('tv-lowtide') as { seasons?: object[] };
  fakes = await startFakes({
    extraJellyfinItems: [{ ...episodes[0]!, Id: MINE, Name: 'Gag Reel', SeasonId: 'specials', ParentIndexNumber: 0, IndexNumber: 3, UserData: undefined }],
    seerrOverrides: {
      '/api/v1/tv/900101': { ...show, externalIds: { tvdbId: TVDB }, seasons: [{ id: 7000, seasonNumber: 0, episodeCount: TMDB.length, name: 'Specials' }, ...(show.seasons ?? [])] },
      '/api/v1/tv/900101/season/0': { id: 7000, seasonNumber: 0, name: 'Specials', episodes: TMDB.map((name, i) => ({ id: 70000 + i, seasonNumber: 0, episodeNumber: i + 1, name, overview: '', airDate: null, stillPath: null })) },
    },
  });
  const b = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-specials-')), WEB_DIR: '/nonexistent', SONARR_URL: `http://127.0.0.1:${(arr.server.address() as AddressInfo).port}`, SONARR_API_KEY: 'k' }));
  app = b.app;
  catalog = b.catalog!;
  await app.ready();
  sid.edison = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  sid.kids = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
  const kept = new Map<string, string>();
  catalog.specials = new Specials({
    store: { all: () => [], put: (k, v) => void kept.set(k, v), remove: () => undefined },
    hedge: { search: async (q) => {
      searches++;
      expect(q).toMatchObject({ kind: 'tv', tvdbId: TVDB, season: 0 });
      return { hits: ['Low.Tide.S00E05.1080p.WEB-A', 'Low.Tide.S00E01.Making.Of.720p.WEB-B', 'Low.Tide.S00E06.Webisodes.Blackmail.1080p.WEB-D', 'Low.Tide.S00E06.Webisodes.Blackmail.Part2.Andy.WEBRip-E', 'Other.Show.S00E02.1080p.WEB-C'].map((title, i) => ({ guid: `${i}`, title })), complete: true, perIndexer: [{ id: 1, name: 'x', ms: 1, status: 'ok', count: 3 }], ms: 1, late: Promise.resolve([]) } as never;
    } },
  });
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
  await arr?.close();
});

describe('specials', () => {
  it('the page says there are some and keeps them out of its seasons', async () => {
    const t = (await req(`/api/title/show/${SHOW}`)).json() as TitleDetail;
    expect(t.specialsPending).toBe(true);
    expect(t.seasons!.map((x) => x.number)).not.toContain(0);
    expect(searches).toBe(0);
  });
  it('the ones in the library come first; the search adds only what it found, each under its own TMDB number', async () => {
    const first = (await req(`/api/title/show/${SHOW}/specials`)).json() as TitleSpecials;
    expect(first.pending).toBe(true);
    expect(list(first)).toEqual([[`jfep-${MINE}`, 4, 'Gag Reel', 'ready']]);
    const all = (await req(`/api/title/show/${SHOW}/specials?find=1`)).json() as TitleSpecials;
    // "Christmas Special" is wanted in Sonarr, but nobody has a copy: not listed
    expect(list(all)).toEqual([['tmdbep-900101-0-1', 1, 'Deleted Scenes', 'ondemand'], ['tmdbep-900101-0-2', 2, 'Making Of', 'ondemand'], [`jfep-${MINE}`, 4, 'Gag Reel', 'ready'], ['tmdbep-900101-0-5', 5, 'Blackmail', 'ondemand']]);
    expect(all.season).toMatchObject({ number: 0, name: 'Specials', availability: { state: 'partial' } });
    const again = (await req(`/api/title/show/${SHOW}/specials`)).json() as TitleSpecials;
    expect([again.pending, list(again), searches]).toEqual([undefined, list(all), 1]);
  });
  it("Play fetches that special by Sonarr's number, not the one that shares TMDB's", async () => {
    await catalog.getEpisode((catalog as unknown as { sessions: Map<string, never> }).sessions.get(sid.edison!)!, SHOW, 'tmdbep-900101-0-1');
    expect(asked.find((x) => x.path === 'monitor')!.body.episodeIds).toEqual([8005]);
    expect(asked.find((x) => x.path === 'command')!.body.episodeIds).toEqual([8005]);
  });
  it('Play on a series TMDB lists part by part fetches the one special the library has for it', async () => {
    await catalog.getEpisode((catalog as unknown as { sessions: Map<string, never> }).sessions.get(sid.edison!)!, SHOW, 'tmdbep-900101-0-5');
    expect(asked.filter((x) => x.path === 'monitor').at(-1)!.body.episodeIds).toEqual([8006]);
  });
  it('a kids profile gets none for a show it may not see', async () => {
    expect((await req(`/api/title/show/${SHOW}/specials`, {}, 'kids')).statusCode).toBe(403);
  });
});
