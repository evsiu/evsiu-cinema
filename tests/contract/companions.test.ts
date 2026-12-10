// Extra audio languages (server/src/pipeline/companions.ts): a ready second-copy language is listed in a play's audio menu, and picking it
// plays through HLS with the sidecar reading the other copy (never direct play, which can't carry another file's audio).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { COMPANION_BASE, Companions, type CompanionRecord } from '../../server/src/pipeline/companions';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog | null;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });

beforeAll(async () => {
  fakes = await startFakes({});
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-comp-'));
  ({ app, catalog } = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent' })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('extra audio languages', () => {
  it('a ready second copy is in the audio menu, and picking it plays through HLS', async () => {
    const first = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now' } })).json() as PlaybackSession & { itemId?: string };
    expect(first.audioTracks.some((a) => a.index >= COMPANION_BASE)).toBe(false);
    const itemId = IDS.meridian;
    const rec: CompanionRecord = { itemId, lang: 'fr', status: 'ready', path: '/mnt/x/complete/evsiu-companion-fr/film.mkv', stream: 'a:0', k: 1, c: 0.925, tries: 1, at: Date.now() };
    catalog!.companions = new Companions({ enabled: true, mount: '/mnt/x', maxTries: 3, perDay: 20 }, { fetchImpl: fetch, kvAll: () => [{ key: `${itemId}|fr`, value: JSON.stringify(rec) }], kvPut: () => undefined });
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now' } })).json() as PlaybackSession;
    const fr = s.audioTracks.find((a) => a.index === COMPANION_BASE);
    expect(fr?.language).toBe('fr');
    const n = fakes.calls.length;
    const picked = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now', audioIndex: COMPANION_BASE } });
    expect(picked.statusCode).toBe(200);
    const pi = fakes.calls.slice(n).find((c) => c.method === 'POST' && c.path === `/Items/${itemId}/PlaybackInfo`);
    expect(pi?.body, 'Jellyfin is asked without direct play: another file\'s audio only rides the HLS sidecar').toMatchObject({ EnableDirectPlay: false });
  });
});
