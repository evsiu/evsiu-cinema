// Deleted scenes and other extras through the whole server: a show's season videos, and the ones beside the library's own copy.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession, TitleDetail, TitleVideo } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS, meridian } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const SHOW = 'tmdb-tv-970000';
const FILM = 'tmdb-movie-900001';
const SCENE = 'aaaaaaaabbbbccccddddeeeeeeee8001';
const SONG = 'aaaaaaaabbbbccccddddeeeeeeee8002';
const yt = (key: string, type: string, name: string) => ({ key, type, name, site: 'YouTube' });
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
const sid: Record<string, string> = {};
const get = (url: string, who = 'edison') => app.inject({ url, headers: { 'x-evsiu-session': sid[who]! } });
const play = (id: string, body: object, who = 'edison') => app.inject({ method: 'POST', url: `/api/play/${id}`, headers: { 'x-evsiu-session': sid[who]! }, payload: body });

beforeAll(async () => {
  fakes = await startFakes({
    seasonVideos: { '970000:1': [yt('SeasonOneD1', 'Clip', 'Deleted Scene: The Pier')], '970000:2': [yt('SeasonTwoB1', 'Featurette', 'Gag Reel')] },
    specialFeatures: { [IDS.meridian]: [
      { ...meridian, Id: SCENE, Name: 'The Harbour', ExtraType: 'DeletedScene', RunTimeTicks: 3 * 60 * 10_000_000, UserData: undefined },
      { ...meridian, Id: SONG, Name: 'Theme', ExtraType: 'ThemeSong', UserData: undefined },
    ] },
  });
  app = (await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, TMDB_READ_TOKEN: 'tmdb-test-token', TMDB_API_BASE: `${fakes.seerrUrl}/3`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-extras-')), WEB_DIR: '/nonexistent' }))).app;
  await app.ready();
  sid.edison = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  sid.kids = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('deleted scenes and extras', () => {
  it("a show's page never waits for its seasons' videos; the list that follows has them, and the next page too", async () => {
    const first = (await get(`/api/title/show/${SHOW}`)).json() as TitleDetail;
    expect(first.videosPending).toBe(true);
    const list = (await get(`/api/title/show/${SHOW}/videos`)).json() as TitleVideo[];
    expect(list).toEqual([
      { key: 'SeasonOneD1', name: 'Deleted Scene: The Pier', type: 'Deleted Scene', season: 1 },
      { key: 'SeasonTwoB1', name: 'Gag Reel', type: 'Bloopers', season: 2 },
    ]);
    const again = (await get(`/api/title/show/${SHOW}`)).json() as TitleDetail;
    expect(again.videosPending).toBeUndefined();
    expect(again.videos).toEqual(list);
  });
  it("a kids profile gets no list for a show it may not see", async () => {
    expect((await get(`/api/title/show/${SHOW}/videos`, 'kids')).statusCode).toBe(403);
  });
  it("the library copy's own deleted scene is listed and plays, without touching the film's place", async () => {
    const t = (await get(`/api/title/movie/${FILM}`)).json() as TitleDetail;
    expect(t.extras).toEqual([expect.objectContaining({ title: 'The Harbour', kind: 'Deleted scene', runtimeMin: 3, play: `feature-${SCENE}` })]);
    const p = await play(FILM, { extra: `feature-${SCENE}` });
    expect(p.statusCode).toBe(200);
    const s = p.json() as PlaybackSession;
    expect(s).toMatchObject({ itemId: SCENE, subtitle: 'The Harbour', ephemeral: true });
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: { 'x-evsiu-session': sid.edison! }, payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: 170, event: 'stop' } });
    const after = (await get(`/api/title/movie/${FILM}`)).json() as TitleDetail;
    expect([after.user?.positionSec, after.user?.played]).toEqual([t.user?.positionSec, t.user?.played]);
  });
  it('only a video that belongs to the title plays as its extra', async () => {
    expect((await play(FILM, { extra: `feature-${IDS.ashfall}` })).statusCode).toBe(404);
  });
});
