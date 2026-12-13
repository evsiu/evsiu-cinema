// Continue Watching is for films and shows only (Edison, 12 Dec 2026): a sports replay, a live TV recording or a channel Jellyfin lists
// as resumable or "next up" keeps its place on the Sports / Live pages and never reaches Home's personal rows.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { HomeData } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const ud = { Key: 'k', ItemId: 'i', PlaybackPositionTicks: 12_000_000_000, PlayedPercentage: 30, Played: false, LastPlayedDate: new Date().toISOString() };
const sportsReplay = { Id: 'sp-ep-resume', Name: 'Harbour City vs Lakeshore', Type: 'Episode', SeriesId: 'sp-series', SeriesName: 'Coastal Football League', IndexNumber: 3, ParentIndexNumber: 2026, Path: '/mnt/media/sports/Coastal Football League/Season 2026/match3.mkv', ProviderIds: { Tvdb: '999001' }, ImageTags: {}, UserData: ud } as BaseItemDto;
const recording = { Id: 'rec-1', Name: 'Evening News', Type: 'Episode', SeriesName: 'Evening News', IndexNumber: 1, ParentIndexNumber: 1, Path: '/config/data/livetv/recordings/Evening News/rec1.ts', ProviderIds: { Tmdb: '424242' }, ImageTags: {}, UserData: ud } as BaseItemDto;
const channel = { Id: 'ch-1', Name: 'News 24', Type: 'TvChannel', ImageTags: {}, UserData: ud } as BaseItemDto;
const nextSports = { ...sportsReplay, Id: 'sp-ep-next', IndexNumber: 4, UserData: { Played: false } } as BaseItemDto;

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let home: HomeData;
beforeAll(async () => {
  fakes = await startFakes({ extraResume: [sportsReplay, recording, channel], extraNextUp: [nextSports] });
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-cwcat-')), WEB_DIR: '/nonexistent' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
  for (let i = 0; i < 20; i++) {
    const r = await app.inject({ method: 'GET', url: '/api/home', headers: { 'x-evsiu-session': sid } });
    home = r.json() as HomeData;
    if (r.headers['x-evsiu-partial'] !== '1') break;
    await new Promise((res) => setTimeout(res, 100));
  }
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('Continue Watching: films and shows only', () => {
  it('the catalogue items Jellyfin lists stay (the fixture film and episode)', () => {
    const cw = home.rows.find((r) => r.id === 'upnext');
    expect(cw?.items.length).toBeGreaterThan(0);
  });
  it('no sports replay, recording or channel in any personal row', () => {
    const names = home.rows.filter((r) => /^(upnext|ready|mylist|byw-|picked|preparing)/.test(r.id)).flatMap((r) => r.items.map((i) => `${i.title.title}|${i.episode?.title ?? ''}`));
    for (const bad of ['Coastal Football League', 'Harbour City vs Lakeshore', 'Evening News', 'News 24']) expect(names.join('\n')).not.toContain(bad);
  });
});
