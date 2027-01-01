// A film nobody has subtitles for (30 Dec 2026): the play offers what is heard, in the film's language and translated into the viewer's.
// The listener is a stand-in; everything around it is the real server.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { SpeechSubs } from '../../server/src/playback/speechsubs';
import { harborId, IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

// the fixture's film is only a path: this server can read it
vi.mock('../../server/src/playback/mountio', async (orig) => ({ ...(await orig<typeof import('../../server/src/playback/mountio')>()), readableSoon: async () => true }));

process.env.NODE_ENV = 'test';
process.env.SUB_TRANSLATE = 'echo';
const dir = mkdtempSync(join(tmpdir(), 'evsiu-speech-'));
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';

beforeAll(async () => {
  fakes = await startFakes({});
  const built = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, WEB_DIR: '/nonexistent' }));
  app = built.app;
  built.catalog!.speech = new SpeechSubs({ dir, bin: '/none', model: { file: 'm', url: '', sha256: '', bytes: 1 }, read: async (_f, _s, _from, len) => Buffer.alloc(len * 32_000), hear: async () => [{ start: 3, end: 5, text: 'Who are you?' }, { start: 6, end: 8, text: 'A friend.' }] });
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  delete process.env.SUB_TRANSLATE;
  await app?.close();
  await fakes?.close();
});
const play = async (payload: object = {}) => (await app.inject({ method: 'POST', url: `/api/play/jf-${harborId(1)}`, headers: { 'x-evsiu-session': sid }, payload })).json() as PlaybackSession;
const get = (url: string) => app.inject({ method: 'GET', url });

it('offers what is heard, says once that it is made from the sound, and translates it', async () => {
  const p = await play({ subtitleLang: 'fr' });
  const en = p.subtitleTracks.find((x) => x.sound)!;
  expect(en).toMatchObject({ language: 'en', label: 'English · Automatic', format: 'vtt' });
  const a = await get(`${en.cues}/0.vtt`);
  expect(a.statusCode).toBe(200);
  expect(a.body).toContain('Who are you?\n(made from the sound, may be wrong)');
  const b = await get(`${en.cues}/1.vtt`);
  expect(b.body).toContain('A friend.');
  expect(b.body).not.toContain('made from the sound');
  const fr = p.subtitleTracks.find((x) => x.translated && x.language === 'fr')!;
  expect(fr.url).toBeUndefined();
  expect((await get(`${fr.cues}/0.vtt`)).body).toContain('[fr] A friend.');
});
