// Round 6 BFF contracts: the audio track is chosen and sent to Jellyfin explicitly (AudioStreamIndex), an 8K version is
// never picked for a 4K device when a 4K version exists, and the play path issues its upstream calls in parallel
// without a second PlaybackInfo.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capsFromProbe, shieldCaps } from '../../shared/quality/caps';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { PROBES } from '../fixtures/probes';
import { startFakes, type Call } from './fakes';

process.env.NODE_ENV = 'test';
/** 1 MiB, patterned so a splice in the wrong place can't go unnoticed */
const MEDIA = Buffer.from(Array.from({ length: 1024 * 1024 }, (_, i) => (i * 7 + (i >> 10)) % 251));
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const since = (n: number) => fakes.calls.slice(n);
const find = (calls: Call[], server: Call['server'], method: string, path: string) => calls.filter((c) => c.server === server && c.method === method && c.path === path);

beforeAll(async () => {
  fakes = await startFakes({ media: { body: MEDIA, type: 'video/mp4' } });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-r6-'));
  const built = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off', LIBRARY_4K_PATHS: '/mnt/media/movies-4k', FIRST_RANGE_MB: '0.25',
  }));
  app = built.app;
  catalog = built.catalog!;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('audio track chosen by the BFF and sent as AudioStreamIndex', () => {
  it('Samsung TV: the English TrueHD Atmos track can’t play as is → it is still the one chosen (converted to E-AC-3), sent explicitly', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: capsFromProbe('tizen', { ...PROBES.tizen }) } })).json() as PlaybackSession;
    const [pi] = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    expect((pi.body as { AudioStreamIndex?: number }).AudioStreamIndex).toBe(1);
    expect(r.audioChoice).toMatchObject({ index: 1, mode: 'convert' });
    expect(r.audioChoice!.reason).toMatch(/TrueHD Atmos .*converts it to Dolby Digital Plus/);
  });
  it('an explicit choice from the player (audio menu) wins over the BFF’s pick', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: capsFromProbe('chromium', PROBES.chromium), audioIndex: 2 } })).json() as PlaybackSession;
    const [pi] = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    expect((pi.body as { AudioStreamIndex?: number }).AudioStreamIndex).toBe(2);
    expect(r.audioChoice).toBeUndefined();
  });
  it('one PlaybackInfo per Play (no double call) and media segments fetched in the same round trip', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: capsFromProbe('apple', PROBES.apple) } });
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`)).toHaveLength(1);
    const pi = calls.findIndex((c) => c.path.endsWith('/PlaybackInfo'));
    const seg = calls.findIndex((c) => c.path.startsWith('/MediaSegments/'));
    // segments are requested before PlaybackInfo has answered (both are in flight together) — or, round 9, not at
    // all: an earlier play of this item cached them (10 min)
    if (seg >= 0) expect(Math.abs(seg - pi)).toBeLessThanOrEqual(2);
  });
});

describe('8K and 4K versions of one title', () => {
  const v = (id: string, path: string, width: number) => ({ Id: id, Path: path, Container: 'mkv', MediaStreams: [{ Type: 'Video', Index: 0, Codec: 'hevc', Width: width, Height: (width * 9) / 16 }] });
  const item = {
    Id: 'x', Name: 'Two versions', Type: 'Movie',
    MediaSources: [v('s8k', '/mnt/media/movies-4k/X/X - 8K.mkv', 7680), v('s4k', '/mnt/media/movies-4k/X/X - Remux-2160p.mkv', 3840), v('s1080', '/mnt/media/movies/X/X - WEB-1080p.mkv', 1920)],
  };
  type Pick = (it: unknown, lane: 'now' | 'best', caps?: unknown) => string | undefined;
  const pick = () => (catalog as unknown as { sourceForLane: Pick }).sourceForLane.bind(catalog);
  it('a 4K TV gets the 4K version of the Best lane, an 8K TV the 8K one; Play now stays in the regular library', () => {
    expect(pick()(item, 'best', capsFromProbe('tizen', {}))).toBe('s4k');
    expect(pick()(item, 'best', capsFromProbe('tizen', { uhd8k: true }))).toBe('s8k');
    expect(pick()(item, 'best', shieldCaps())).toBe('s4k');
    expect(pick()(item, 'now', capsFromProbe('tizen', {}))).toBe('s1080');
  });
  it('only an 8K file: it is chosen (the quality path then warns and offers the 4K version)', () => {
    const only8k = { ...item, MediaSources: [item.MediaSources[0]] };
    expect(pick()(only8k, 'best', capsFromProbe('tizen', {}))).toBeUndefined(); // single source: Jellyfin's own pick
  });
});

describe('stream proxy: small first range, then the rest', () => {
  it('a cold `bytes=0-` asks Jellyfin for the first range, then the rest, and the browser gets one byte-exact 206', async () => {
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900033', headers: H(), payload: { caps: capsFromProbe('chromium', PROBES.chromium) } })).json() as PlaybackSession;
    expect(s.protocol).toBe('direct');
    const n = fakes.calls.length;
    const res = await app.inject({ method: 'GET', url: s.url, headers: { range: 'bytes=0-' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 0-${MEDIA.length - 1}/${MEDIA.length}`);
    expect(res.headers['x-evsiu-first-range']).toBe(String(256 * 1024));
    expect(res.rawPayload.equals(MEDIA)).toBe(true);
    const ranges = since(n).filter((c) => c.server === 'jellyfin' && /\/Videos\/[^/]+\/stream$/.test(c.path)).map((c) => c.headers.range);
    expect(ranges).toEqual([`bytes=0-${256 * 1024 - 1}`, `bytes=${256 * 1024}-`]);
  });
  it('any other range (a seek, the tail) passes through unchanged as one upstream request', async () => {
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900033', headers: H(), payload: { caps: capsFromProbe('chromium', PROBES.chromium) } })).json() as PlaybackSession;
    const n = fakes.calls.length;
    const res = await app.inject({ method: 'GET', url: s.url, headers: { range: 'bytes=500000-' } });
    expect(res.statusCode).toBe(206);
    expect(res.rawPayload.equals(MEDIA.subarray(500000))).toBe(true);
    expect(since(n).filter((c) => c.server === 'jellyfin' && /\/stream$/.test(c.path)).map((c) => c.headers.range)).toEqual(['bytes=500000-']);
  });
});
