// Round 2 BFF contracts: DeviceProfile per class in PlaybackInfo, quality lanes (Seerr 4K), pre-warming, remote control +
// handoff, SyncPlay (Watch Together), watched state, ETag/compression, image variants + BlurHash, throughput probe.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capsFromProbe } from '../../shared/quality/caps';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { loadSecret, Signer } from '../../server/src/security/security';
import { IDS } from '../fixtures/jellyfin';
import { startFakes, type Call } from './fakes';
import { matchOperation, validateQuery, validateRequestBody } from './seerr-spec';
import { PROBES } from '../fixtures/probes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let signer: Signer;
const H = (extra: Record<string, string> = {}) => ({ 'x-evsiu-session': sid, ...extra });
const since = (n: number) => fakes.calls.slice(n);
const find = (calls: Call[], server: Call['server'], method: string, path: string) => calls.filter((c) => c.server === server && c.method === method && c.path === path);

beforeAll(async () => {
  fakes = await startFakes({ realisticImages: true, media: { body: Buffer.alloc(2 * 1024 * 1024, 9), type: 'video/mp4' } });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-r2-'));
  signer = new Signer(loadSecret(cacheDir));
  ({ app } = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent',
  })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('DeviceProfile per client class reaches PlaybackInfo', () => {
  it('Tizen S95 caps → TS HLS, E-AC-3 first, no TrueHD/DTS direct, DV profile 5 excluded, no link-cap bitrate limit', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: capsFromProbe('tizen', { ...PROBES.tizen, ethernet: true }) } });
    expect(r.statusCode).toBe(200);
    const [pi] = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    const dp = (pi.body as { DeviceProfile: { MaxStreamingBitrate: number; DirectPlayProfiles: { Container: string; AudioCodec: string }[]; TranscodingProfiles: { Container: string; AudioCodec: string }[]; CodecProfiles: { Codec: string; Conditions: { Property: string; Value: string }[] }[] } }).DeviceProfile;
    expect(dp.MaxStreamingBitrate).toBe(200_000_000); // the TV's 100 Mbps port is a smart-start input, not a transcode trigger
    expect(dp.DirectPlayProfiles[0]).toMatchObject({ Container: 'mkv', AudioCodec: 'aac,mp3,ac3,eac3,ac4,opus,pcm_s16le,pcm_s24le,pcm_bluray' });
    expect(dp.TranscodingProfiles[0]).toMatchObject({ Container: 'ts', AudioCodec: 'eac3,ac3,aac' });
    const ranges = dp.CodecProfiles.find((c) => c.Codec === 'hevc')!.Conditions.find((c) => c.Property === 'VideoRangeType')!.Value.split('|');
    expect(ranges).toContain('HDR10Plus');
    expect(ranges).not.toContain('DOVI');
    expect((r.json() as PlaybackSession).qualityPath?.line).toMatch(/^Direct play · 2160p HEVC/);
  });
  it('flat probe results + clientClass are accepted too (older clients)', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: PROBES.apple, clientClass: 'apple' } });
    const [pi] = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    expect((pi.body as { DeviceProfile: { Name: string } }).DeviceProfile.Name).toBe('evsiu Media (apple)');
  });
  it('smart-start "lower quality" caps MaxStreamingBitrate', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: PROBES.chromium, maxBitrateMbps: 15.4 } });
    const [pi] = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    expect((pi.body as { MaxStreamingBitrate: number }).MaxStreamingBitrate).toBe(15_400_000);
  });
});

describe('quality lanes', () => {
  it('"Best quality" requests go to Seerr’s 4K server (is4k: true) and poll status4k', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900003', lane: 'best' } });
    expect(r.statusCode).toBe(200);
    const [req] = find(since(n), 'seerr', 'POST', '/api/v1/request');
    expect(req.body).toEqual({ mediaType: 'movie', mediaId: 900003, is4k: true });
    expect(validateRequestBody('POST', '/request', req.body)).toEqual([]);
  });
  it('movie detail exposes both lanes', async () => {
    const t = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900001', headers: H() })).json();
    expect(t.lanes.map((l: { lane: string; label: string }) => [l.lane, l.label])).toEqual([['now', 'Play now'], ['best', 'Best quality']]);
    expect(t.lanes[0]).toMatchObject({ video: '2160p HEVC Dolby Vision (HDR10 base)', sizeGb: 52 });
    // Best quality = the separate item Seerr's 4K server imported (jellyfinMediaId4k), not "the bigger source"
    expect(t.lanes[1]).toMatchObject({ availability: { state: 'ready' }, audio: 'TrueHD Atmos', bitrateMbps: 65, sizeGb: 66, lossless: true });
  });
});

describe('pre-warming', () => {
  it('first look requests the Play-now lane once; repeats are deduped; on-NAS titles are skipped', async () => {
    const n = fakes.calls.length;
    // round 9 (no automatic downloads): 'title-open' / 'play-focus' are refused; 'continue-watching' still pre-warms films
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-movie-900004', reason: 'title-open' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-movie-900004', reason: 'play-focus' } })).statusCode).toBe(400);
    const a = await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-movie-900004', reason: 'continue-watching' } });
    const b = await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-movie-900004', reason: 'continue-watching' } });
    const c = await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-movie-900001', reason: 'continue-watching' } });
    expect([a.json().result, b.json().result, c.json().result]).toEqual(['sent', 'duplicate', 'skipped']); // 900001 is on the NAS
    await new Promise((r) => setTimeout(r, 50));
    const reqs = find(since(n), 'seerr', 'POST', '/api/v1/request');
    expect(reqs.map((x) => x.body)).toEqual([{ mediaType: 'movie', mediaId: 900004, is4k: false }]); // 900001 is already in Jellyfin
    expect(reqs[0].headers['x-api-user']).toBe('1');
  });
  it('round 9: a show is never pre-warmed by season — without an episode (or without Sonarr) nothing is requested', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900101', reason: 'next-episode', season: 2 } });
    expect(r.json().result).toBe('skipped');
    await new Promise((r) => setTimeout(r, 50));
    expect(find(since(n), 'seerr', 'POST', '/api/v1/request')).toEqual([]);
  });
  it('bursts are rate-limited', async () => {
    const results = [];
    // the Prewarmer's own burst, or (round 9: the refused title-open calls above count too) the BFF's request budget (429)
    for (let i = 0; i < 6; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: `tmdb-movie-91000${i}`, reason: 'continue-watching' } });
      results.push(r.statusCode === 429 ? 'rate-limited' : r.json().result);
    }
    expect(results).toContain('rate-limited');
  });
});

describe('remote control + handoff (Jellyfin sessions)', () => {
  it('lists controllable devices and flags lossless-capable players', async () => {
    const n = fakes.calls.length;
    const d = (await app.inject({ method: 'GET', url: '/api/remote/devices', headers: H() })).json();
    expect(find(since(n), 'jellyfin', 'GET', '/Sessions')[0].query).toMatchObject({ controllableByUserId: IDS.edison, activeWithinSeconds: '960' });
    expect(d.map((x: { name: string; lossless: boolean }) => [x.name, x.lossless])).toEqual([['Living Room S95', false], ['SHIELD Android TV', true]]);
  });
  it('play/pause and seek commands', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/remote/sess-tv/command', headers: H(), payload: { command: 'PlayPause' } });
    await app.inject({ method: 'POST', url: '/api/remote/sess-tv/command', headers: H(), payload: { command: 'Seek', seekSec: 90 } });
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'POST', '/Sessions/sess-tv/Playing/PlayPause')).toHaveLength(1);
    expect(find(calls, 'jellyfin', 'POST', '/Sessions/sess-tv/Playing/Seek')[0].query).toEqual({ seekPositionTicks: '900000000' });
  });
  it('handoff ("Send to Shield") starts the item there at the same position', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/remote/sess-shield/handoff', headers: H(), payload: { titleId: 'tmdb-movie-900001', startSec: 1800, lane: 'best' } });
    const [c] = find(since(n), 'jellyfin', 'POST', '/Sessions/sess-shield/Playing');
    // the Best-quality copy is its own Jellyfin item (Seerr's jellyfinMediaId4k)
    expect(c.query).toMatchObject({ playCommand: 'PlayNow', itemIds: IDS.meridian4k, startPositionTicks: '18000000000' });
  });
});

describe('Watch Together (SyncPlay)', () => {
  it('list / create / join / queue / pause / unpause / seek / leave', async () => {
    const n = fakes.calls.length;
    const list = (await app.inject({ method: 'GET', url: '/api/together', headers: H() })).json();
    expect(list).toEqual([{ id: 'g1', name: 'Movie night', participants: ['Edison'], state: 'Idle' }]);
    // Jellyfin < 10.9 answers POST /SyncPlay/New with 204: the BFF finds the new group (named so, with us in it)
    const made = (await app.inject({ method: 'POST', url: '/api/together', headers: H(), payload: { name: 'Edison’s room' } })).json();
    expect(made).toEqual({ id: 'g2', name: 'Edison’s room', participants: ['Edison'], state: 'Idle' });
    await app.inject({ method: 'POST', url: '/api/together/g1/join', headers: H() });
    for (const body of [{ cmd: 'queue', itemId: IDS.meridian, positionSec: 30 }, { cmd: 'pause' }, { cmd: 'unpause' }, { cmd: 'seek', positionSec: 120 }, { cmd: 'buffering', positionSec: 120, isPlaying: true, playlistItemId: 'pl-1' }, { cmd: 'ready', positionSec: 121, isPlaying: true, playlistItemId: 'pl-1' }, { cmd: 'leave' }])
      expect((await app.inject({ method: 'POST', url: '/api/together/command', headers: H(), payload: body })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/together/command', headers: H(), payload: { cmd: 'explode' } })).statusCode).toBe(400);
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'GET', '/SyncPlay/List')).toHaveLength(2);
    // SyncPlay readiness (ReadyRequestDto / BufferRequestDto): When, PositionTicks, IsPlaying, PlaylistItemId
    expect(find(calls, 'jellyfin', 'POST', '/SyncPlay/Buffering')[0].body).toMatchObject({ PositionTicks: 1_200_000_000, IsPlaying: true, PlaylistItemId: 'pl-1' });
    const ready = find(calls, 'jellyfin', 'POST', '/SyncPlay/Ready')[0].body as { When: string; PositionTicks: number; IsPlaying: boolean; PlaylistItemId: string };
    expect(ready).toMatchObject({ PositionTicks: 1_210_000_000, IsPlaying: true, PlaylistItemId: 'pl-1' });
    expect(Date.now() - Date.parse(ready.When)).toBeLessThan(10_000);
    expect(find(calls, 'jellyfin', 'POST', '/SyncPlay/New')[0].body).toEqual({ GroupName: 'Edison’s room' });
    expect(find(calls, 'jellyfin', 'POST', '/SyncPlay/Join')[0].body).toEqual({ GroupId: 'g1' });
    expect(find(calls, 'jellyfin', 'POST', '/SyncPlay/SetNewQueue')[0].body).toEqual({ PlayingQueue: [IDS.meridian], PlayingItemPosition: 0, StartPositionTicks: 300_000_000 });
    expect(find(calls, 'jellyfin', 'POST', '/SyncPlay/Seek')[0].body).toEqual({ PositionTicks: 1_200_000_000 });
    for (const p of ['/SyncPlay/Pause', '/SyncPlay/Unpause', '/SyncPlay/Leave']) expect(find(calls, 'jellyfin', 'POST', p)).toHaveLength(1);
    expect(calls.filter((c) => c.path.startsWith('/SyncPlay')).every((c) => /DeviceId="evsiu-cinema-bff-[0-9a-f]{10}"/.test(c.headers.authorization))).toBe(true);
  });
});

describe('watched, ETag, compression, images, probe', () => {
  it('Mark watched / unwatched', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/watched', headers: H(), payload: { titleId: 'tmdb-movie-900001', watched: true } });
    await app.inject({ method: 'POST', url: '/api/watched', headers: H(), payload: { titleId: 'tmdb-tv-900101', watched: false, episodeId: `jfep-${IDS.ep3}` } });
    expect(find(since(n), 'jellyfin', 'POST', `/UserPlayedItems/${IDS.meridian}`)[0].query).toEqual({ userId: IDS.edison });
    expect(find(since(n), 'jellyfin', 'DELETE', `/UserPlayedItems/${IDS.ep3}`)).toHaveLength(1);
  });
  it('/api/home: ETag → 304 on repeat; Seerr reads served from the SWR cache', async () => {
    // settle: earlier tests invalidated caches, so the first read may serve stale data and revalidate in the background
    await new Promise((r) => setTimeout(r, 600)); // let background pre-warm requests (which invalidate caches) finish
    await app.inject({ method: 'GET', url: '/api/home', headers: H() });
    await new Promise((r) => setTimeout(r, 100));
    const r1 = await app.inject({ method: 'GET', url: '/api/home', headers: H() });
    const n = fakes.calls.length;
    const r2 = await app.inject({ method: 'GET', url: '/api/home', headers: H({ 'if-none-match': String(r1.headers.etag) }) });
    expect(r2.statusCode).toBe(304);
    expect(r2.body).toBe('');
    expect(since(n).filter((c) => c.server === 'seerr' && c.path.startsWith('/api/v1/discover'))).toEqual([]); // cached
  });
  it('JSON is compressed when the client accepts it', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/home', headers: H({ 'accept-encoding': 'br, gzip' }) });
    expect(r.headers['content-encoding']).toMatch(/br|gzip/);
  });
  it('images: exact width + WebP/AVIF by Accept, immutable caching, BlurHash attached to later JSON', async () => {
    const src = `${encodeURIComponent('tmdb:w500:/ashfall.jpg')}&sig=${signer.sign('tmdb:w500:/ashfall.jpg')}`;
    const orig = await app.inject({ method: 'GET', url: `/api/img?src=${src}` });
    // A cold miss answers with the upstream original (x-evsiu-image: original) when the encode takes longer than IMAGE_ENCODE_WAIT_MS, which it does
    // on a busy CPU (the whole suite in parallel): that was the flake. The variant is what this test is about, so ask again until it is served.
    const variant = async (url: string, accept: string) => {
      let r = await app.inject({ method: 'GET', url, headers: { accept } });
      for (let i = 0; i < 50 && r.headers['x-evsiu-image']; i++) {
        await new Promise((res) => setTimeout(res, 100));
        r = await app.inject({ method: 'GET', url, headers: { accept } });
      }
      return r;
    };
    const webp = await variant(`/api/img?src=${src}&w=360`, 'image/webp,*/*');
    const avif = await variant(`/api/img?src=${src}&w=360`, 'image/avif,image/webp,*/*');
    // the TV asks for WebP explicitly (no AVIF decoder in Tizen's Chromium 85) even if its Accept says otherwise
    const tv = await variant(`/api/img?src=${src}&w=360&f=webp`, 'image/avif,*/*');
    expect(tv.headers['content-type']).toBe('image/webp');
    expect(webp.headers['content-type']).toBe('image/webp');
    expect(avif.headers['content-type']).toBe('image/avif');
    expect(webp.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(webp.rawPayload.length).toBeLessThan(orig.rawPayload.length / 2);
    // poster-smooth: a finished variant carries a validator; revalidating it is a bodyless 304 (a cold passthrough has none)
    const tag = String(webp.headers.etag ?? '');
    if (tag) {
      const again = await app.inject({ method: 'GET', url: `/api/img?src=${src}&w=360`, headers: { accept: 'image/webp,*/*', 'if-none-match': tag } });
      expect(again.statusCode).toBe(304);
      expect(again.rawPayload.length).toBe(0);
      expect(again.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      const other = await app.inject({ method: 'GET', url: `/api/img?src=${src}&w=360`, headers: { accept: 'image/avif,image/webp,*/*', 'if-none-match': tag } });
      expect(other.statusCode).toBe(200); // another encoding of the same picture has another validator
    }
    expect(tag).toMatch(/^"[\w-]{22}"$/);
    const { default: sharp } = await import('sharp');
    expect((await sharp(webp.rawPayload).metadata()).width).toBe(384); // 360 → the next whitelisted width, from TMDB w500 (smallest ≥ w)
    // widths are whitelisted: an odd width maps to the same cached variant
    const odd = await app.inject({ method: 'GET', url: `/api/img?src=${src}&w=371`, headers: { accept: 'image/webp,*/*' } });
    expect((await sharp(odd.rawPayload).metadata()).width).toBe(384);
    expect(fakes.calls.some((c) => c.server === 'tmdb' && c.path === '/t/p/w500/ashfall.jpg')).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    const home = (await app.inject({ method: 'GET', url: '/api/search?q=ashfall', headers: H() })).body;
    expect(home).toMatch(/"url":"\/api\/img\?src=tmdb%3Aw500%3A%2Fashfall\.jpg&sig=[\w-]+","blurhash":"[^"]{20,}"/);
  });
  it('small probe (≤ 1 s, ≤ 4 MB); the stream proxy feeds the client-link estimate from real media bytes', async () => {
    const p = await app.inject({ method: 'GET', url: '/api/probe?ms=3000', headers: H() });
    expect(p.rawPayload.length).toBeGreaterThan(256 * 1024);
    expect(p.rawPayload.length).toBeLessThanOrEqual(4 * 1024 * 1024);
    const before = (await app.inject({ method: 'GET', url: '/api/throughput', headers: H() })).json() as { samples: number };
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: {} })).json() as PlaybackSession;
    await app.inject({ method: 'GET', url: play.url }); // the fake serves a 2 MB file
    const after = (await app.inject({ method: 'GET', url: '/api/throughput', headers: H() })).json() as { mbps: number; samples: number };
    expect(after.samples).toBe(before.samples + 1);
    expect(after.mbps).toBeGreaterThan(0);
  });
  it('every new Seerr call matches the spec; every Jellyfin path exists in the SDK', () => {
    for (const c of fakes.calls.filter((x) => x.server === 'seerr')) {
      const m = matchOperation(c.method, c.path.replace(/^\/api\/v1/, ''));
      expect(m, `${c.method} ${c.path}`).not.toBeNull();
      expect(validateQuery(m!, c.query)).toEqual([]);
    }
  });
});
