// Translated subtitles end to end through the real BFF (fake Jellyfin): a play lists "Translated" tracks for the app languages the
// title lacks, and their windows / whole track come back translated (SUB_TRANSLATE=echo: '[fr] line', no network).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });

beforeAll(async () => {
  process.env.SUB_TRANSLATE = 'echo';
  fakes = await startFakes({});
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-tsub-'));
  ({ app } = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent' })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  delete process.env.SUB_TRANSLATE;
  await app?.close();
  await fakes?.close();
});

describe('translated subtitles', () => {
  it('a play lists a Translated track per missing app language, made from the English track', async () => {
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now' } })).json() as PlaybackSession;
    const tr = s.subtitleTracks.filter((t) => t.translated);
    expect(tr.map((t) => t.language)).toEqual(expect.arrayContaining(['fr', 'de', 'ja', 'zh-hans', 'zh-hant']));
    expect(tr.map((t) => t.language)).not.toContain('en');
    const fr = tr.find((t) => t.language === 'fr')!;
    expect(fr.label).toBe('French · Translated');
    expect(fr.translated!.from).toBe(3);

    // a window at the playback position (cues/<window>.vtt), with the file's own timestamps
    const w1 = await app.inject({ method: 'GET', url: `${fr.cues}/1.vtt`, headers: H() });
    expect(w1.statusCode).toBe(200);
    expect(w1.body).toContain('00:00:31.000 --> 00:00:33.000\n[fr] Come back!');
    expect(w1.body).not.toContain('Where are you going');
    // the whole track (native players)
    const all = await app.inject({ method: 'GET', url: fr.url!, headers: H() });
    expect(all.body).toContain('[fr] Where are you going?');
    expect(all.body).toContain('[fr] Come back!');
    // only this play's tracks
    expect((await app.inject({ method: 'GET', url: `${fr.cues!.replace(/\/\d+$/, '/123')}/0.vtt`, headers: H() })).statusCode).toBe(404);
  });
});
