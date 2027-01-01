// A film without any subtitles (30 Dec 2026, a friend's Louis Theroux): the play offers them, looks for them on the subtitle sites, and
// serves the found file window by window. Bazarr and Radarr are stand-ins; the file is a real .srt on disk.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { SubtitleRequests } from '../../server/src/pipeline/subrequests';
import { harborId, IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const dir = mkdtempSync(join(tmpdir(), 'evsiu-online-'));
const srt = join(dir, 'Quiet Harbor.en.srt');
writeFileSync(srt, '1\r\n00:00:02,000 --> 00:00:04,000\r\nHello there.\r\n\r\n2\r\n00:00:35,500 --> 00:00:37,000\r\nThe light is out.\r\n');
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let release: () => void = () => undefined;
let nobody = false;

beforeAll(async () => {
  fakes = await startFakes({});
  const built = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, WEB_DIR: '/nonexistent' }));
  app = built.app;
  const gate = new Promise<void>((r) => (release = r));
  let got = false;
  const fetchImpl = (async (u: string, init?: RequestInit) => {
    if (u.startsWith('http://rd/')) return Response.json([{ id: 7 }]);
    if (init?.method === 'PATCH') { if (!nobody) { await gate; got = true; } return new Response(null, { status: 204 }); }
    if (u.startsWith('http://bz/api/movies?')) return Response.json({ data: [{ profileId: 1, subtitles: got && !nobody ? [{ code2: 'en', path: srt }] : [] }] });
    if (u.includes('/api/providers/')) return Response.json({ data: [] });
    return Response.json([]);
  }) as unknown as typeof fetch;
  built.catalog!.subRequests = new SubtitleRequests({ bazarr: { url: 'http://bz', apiKey: 'b' }, radarr: { url: 'http://rd', apiKey: 'r' } }, { fetchImpl, sleep: async () => undefined });
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});
const play = async (payload: object = {}) => (await app.inject({ method: 'POST', url: `/api/play/jf-${harborId(1)}`, headers: { 'x-evsiu-session': sid }, payload })).json() as PlaybackSession;

it('the play offers English, the first lines wait for the search, then come from the found file', async () => {
  const p = await play();
  const t = p.subtitleTracks.find((x) => x.online)!;
  expect(t).toMatchObject({ language: 'en', label: 'English · Found online', format: 'vtt' });
  const first = app.inject({ method: 'GET', url: `${t.cues}/0.vtt` });
  setTimeout(release, 50);
  const r = await first;
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Hello there.');
  expect(r.body).not.toContain('The light is out.');
  expect((await app.inject({ method: 'GET', url: `${t.cues}/1.vtt` })).body).toContain('The light is out.');
});

it('a language nobody has: said once, and not offered on the next play', async () => {
  nobody = true;
  const t = (await play({ subtitleLang: 'sw' })).subtitleTracks.find((x) => x.online)!;
  expect(t.language).toBe('sw');
  const r = await app.inject({ method: 'GET', url: `${t.cues}/0.vtt` });
  expect(r.statusCode).toBe(404);
  expect(r.json()).toMatchObject({ code: 'subs_none' });
  expect((await play({ subtitleLang: 'sw' })).subtitleTracks.some((x) => x.online)).toBe(false);
});
