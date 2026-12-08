// Round 3 BFF contracts (review fixes): lanes resolved per item (4K server = its own Jellyfin item), server-side
// warming through the rclone cache with measured ingest, subtitles never burned in by default, pre-warm scope /
// budget / persistence / tags, library scan after import, session + login hardening, tunnel rules, image proxy
// signing / SVG / LRU, client-link samples from aborted ranges.
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession, WarmInfo } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { loadSecret, Signer } from '../../server/src/security/security';
import { Warmer } from '../../server/src/playback/warm';
import { IDS } from '../fixtures/jellyfin';
import { startFakes, type Call } from './fakes';
import { validateRequestBody } from './seerr-spec';

process.env.NODE_ENV = 'test';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const find = (calls: Call[], server: Call['server'], method: string, path: string) => calls.filter((c) => c.server === server && c.method === method && c.path === path);

// a "remote" file on the warm root, read through a reader throttled to 40 Mbps (stands in for Usenet → NzbDav → rclone)
const warmRoot = mkdtempSync(join(tmpdir(), 'evsiu-remote-'));
const warmFile = join(warmRoot, 'The Long Meridian.mkv');
writeFileSync(warmFile, Buffer.alloc(1)); // the reader below never touches the bytes; the size is what Jellyfin reports
const FILE_SIZE = 18_000_000 / 8 * 8040; // 18 Mbps × 134 min
let reads = 0;
const warmer = new Warmer(
  { roots: [warmRoot], pathMap: [], maxJobs: 2, chunkBytes: 1_000_000, cacheMaxBytes: 50e9, ffprobe: null, binSec: 2 },
  {
    read: async (_p, _off, len, signal) => {
      reads++;
      await sleep((len * 8) / 40e6 * 1000); // 1 MB at 40 Mbps = 200 ms
      return signal.aborted ? 0 : len;
    },
  },
);

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: import('../../server/src/catalog/catalog').LiveCatalog | null = null;
let cacheDir: string;
let signer: Signer;
let sid = '';
const H = (extra: Record<string, string> = {}) => ({ 'x-evsiu-session': sid, ...extra });
const since = (n: number) => fakes.calls.slice(n);

const env = (extra: Record<string, string> = {}) =>
  loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', PREWARM_TAG_RADARR: '7', PREWARM_TAG_SONARR: '8', PREWARM_DAILY_BUDGET: '4',
    ...extra,
  });

beforeAll(async () => {
  fakes = await startFakes({ warmFile: { path: warmFile, size: FILE_SIZE }, media: { body: Buffer.alloc(8 * 1024 * 1024, 3), type: 'video/mp4' }, mediaRateMbps: 200 });
  cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-r3-'));
  signer = new Signer(loadSecret(cacheDir));
  ({ app, catalog } = await buildApp(env(), { warmer }));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('H1 · one TMDB id, two Jellyfin items (Seerr 4K server)', () => {
  it('Play now plays jellyfinMediaId, Best quality plays jellyfinMediaId4k — chosen by lane, not by size', async () => {
    let n = fakes.calls.length;
    const now = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now' } })).json() as PlaybackSession;
    expect(find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`)).toHaveLength(1);
    expect(now.itemId).toBe(IDS.meridian);
    n = fakes.calls.length;
    const best = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'best' } })).json() as PlaybackSession;
    expect(find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian4k}/PlaybackInfo`)).toHaveLength(1);
    expect(find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`)).toHaveLength(0);
    expect(best).toMatchObject({ itemId: IDS.meridian4k, lane: 'best', mediaSourceId: 'ms4k' });
    expect(best.url).toContain(`/Videos/${IDS.meridian4k}/stream`);
  });
  it('the 4K item’s PGS track is rendered by the player (pgssub External), not burned in', async () => {
    const best = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'best' } })).json() as PlaybackSession;
    const pgs = best.subtitleTracks.find((t) => t.format === 'pgs')!;
    expect(pgs.url).toMatch(new RegExp(`/Videos/${IDS.meridian4k}/ms4k/Subtitles/2/0/Stream\\.pgssub$`));
  });
});

describe('H1 · without Seerr’s 4K pointer: library roots decide; no 4K item = no Best lane', () => {
  it('LIBRARY_4K_PATHS picks the 4K-library item; a missing 4K copy is a 409, never the Play-now file', async () => {
    const f2 = await startFakes({ no4kItem: true });
    const c2 = mkdtempSync(join(tmpdir(), 'evsiu-r3b-'));
    const { app: a2 } = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: f2.jfUrl, JELLYFIN_API_KEY: 'k', SEERR_URL: f2.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: c2, WEB_DIR: '/x', LIBRARY_4K_PATHS: '/mnt/media/movies-4k' }), { warmer });
    const s2 = (await a2.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
    const r = await a2.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { 'x-evsiu-session': s2 }, payload: { lane: 'best' } });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Best-quality version is not on the NAS/);
    await a2.close();
    await f2.close();
  });
});

describe('H2/H3 · server-side warming drives smart start', () => {
  it('play starts warming the remote file; status reports bytes cached, the measured ingest rate and a plan', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now', startSec: 0, rClientMbps: 400 } })).json() as PlaybackSession;
    expect(play.warm).toEqual({ id: play.playSessionId, local: false });
    const first = (await app.inject({ method: 'GET', url: `/api/warm/${play.playSessionId}`, headers: H() })).json() as WarmInfo;
    expect(first.state).toBe('warming');
    await sleep(900);
    const st = (await app.inject({ method: 'GET', url: `/api/warm/${play.playSessionId}`, headers: H() })).json() as WarmInfo;
    expect(st.warmedBytes).toBeGreaterThanOrEqual(2_000_000);
    expect(st.ingestMbps).toBeGreaterThan(30);
    expect(st.ingestMbps).toBeLessThan(45);
    // 18 Mbps average (unprobed → ×1.1 = 19.8) from a 40 Mbps ingest: no head start needed
    expect(st.plan).toMatchObject({ mode: 'now', bottleneck: 'ingest' });
    expect(st.ready).toBe(true);
    // another user can't read it
    const k = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
    expect((await app.inject({ method: 'GET', url: `/api/warm/${play.playSessionId}`, headers: { 'x-evsiu-session': k } })).statusCode).toBe(404);
    // stop cancels the reads
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: play.itemId, mediaSourceId: play.mediaSourceId, playSessionId: play.playSessionId, positionSec: 10, event: 'stop' } });
    const r0 = reads;
    await sleep(500);
    expect(reads - r0).toBeLessThanOrEqual(2);
    expect((await app.inject({ method: 'GET', url: `/api/warm/${play.playSessionId}`, headers: H() })).statusCode).toBe(404);
  });
  it('a slower client link becomes the bottleneck (R = min(ingest, client))', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now', rClientMbps: 12 } })).json() as PlaybackSession;
    await sleep(700);
    const st = (await app.inject({ method: 'GET', url: `/api/warm/${play.playSessionId}?rClient=12`, headers: H() })).json() as WarmInfo;
    expect(st.plan).toMatchObject({ bottleneck: 'client', R: 12 });
    expect(st.plan!.mode).not.toBe('now');
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: play.itemId, mediaSourceId: play.mediaSourceId, playSessionId: play.playSessionId, positionSec: 0, event: 'stop' } });
  });
  it('files outside the warm roots are local: no reads, plan from the client link only', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'best' } })).json() as PlaybackSession;
    expect(play.warm).toEqual({ id: play.playSessionId, local: true });
    const st = (await app.inject({ method: 'GET', url: `/api/warm/${play.playSessionId}`, headers: H() })).json() as WarmInfo;
    expect(st).toMatchObject({ state: 'local', ingestMbps: null, ready: true });
  });
});

describe('H5 · subtitles', () => {
  it('no subtitle unless picked (-1); burning in is an explicit choice and every format is then Encode', async () => {
    catalog!.pbCache.invalidate(''); // round 5 caches direct-play PlaybackInfo; this test reads the request bodies
    let n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: {} });
    let body = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`)[0].body as { SubtitleStreamIndex: number; DeviceProfile: { SubtitleProfiles: { Format: string; Method: string }[] } };
    expect(body.SubtitleStreamIndex).toBe(-1);
    expect(body.DeviceProfile.SubtitleProfiles).toContainEqual({ Format: 'pgssub', Method: 'External' });
    n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { subtitleIndex: 3, burnInSubtitles: true } });
    body = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`)[0].body as typeof body;
    expect(body.SubtitleStreamIndex).toBe(3);
    expect(body.DeviceProfile.SubtitleProfiles.every((p) => p.Method === 'Encode')).toBe(true);
  });
});

describe('H6 · pre-warm scope, budget, persistence, tags', () => {
  it('round 9: opening a show requests nothing (title-open is refused; a show is never pre-warmed by season)', async () => {
    const n = fakes.calls.length;
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900777', reason: 'title-open' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900777', reason: 'continue-watching' } })).json().result).toBe('skipped');
    await sleep(80);
    expect(find(since(n), 'seerr', 'POST', '/api/v1/request')).toEqual([]);
    expect(validateRequestBody('POST', '/request', { mediaType: 'movie', mediaId: 1, is4k: false, tags: [7] })).toEqual([]);
  });
  it('a show already on the NAS with no season asked for is skipped; a film gets the Radarr tag', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-tv-900101', reason: 'continue-watching' } })).json().result).toBe('skipped');
    const n = fakes.calls.length;
    expect((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: 'tmdb-movie-900555', reason: 'continue-watching' } })).json().result).toBe('sent');
    await sleep(80);
    expect(find(since(n), 'seerr', 'POST', '/api/v1/request')[0].body).toEqual({ mediaType: 'movie', mediaId: 900555, is4k: false, tags: [7] });
  });
  it('the global daily budget caps pre-warms; dedupe survives a restart (persisted in the cache dir)', async () => {
    // budget 4: one used above (round 9: shows no longer pre-warm), three more fit
    const r = [];
    for (const id of [900561, 900562, 900563, 900564]) r.push((await app.inject({ method: 'POST', url: '/api/prewarm', headers: H(), payload: { titleId: `tmdb-movie-${id}`, reason: 'continue-watching' } })).json().result);
    await sleep(100);
    expect(r).toEqual(['sent', 'sent', 'sent', 'over-budget']);
    const { app: again } = await buildApp(env({ PREWARM_DAILY_BUDGET: '100' }), { warmer });
    const s2 = (await again.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
    expect((await again.inject({ method: 'POST', url: '/api/prewarm', headers: { 'x-evsiu-session': s2 }, payload: { titleId: 'tmdb-movie-900555', reason: 'continue-watching' } })).json().result).toBe('duplicate');
    await again.close();
  });
});

describe('M14 · library scan after import', () => {
  it('when Radarr’s download entry disappears but Jellyfin has no item yet, the movie libraries are scanned (once per 30 s)', async () => {
    fakes.state.requested = true;
    fakes.state.ashfallPolls = ['movie-ashfall-downloading', 'movie-ashfall-processing'];
    const n = fakes.calls.length;
    for (let i = 0; i < 3; i++) await app.inject({ method: 'GET', url: '/api/status/tmdb-movie-900002', headers: H() });
    await sleep(50);
    const refresh = since(n).filter((c) => c.server === 'jellyfin' && c.method === 'POST' && /^\/Items\/lib-movies(-4k)?\/Refresh$/.test(c.path));
    expect(refresh.map((c) => c.path).sort()).toEqual(['/Items/lib-movies-4k/Refresh', '/Items/lib-movies/Refresh']);
    expect(refresh[0].query).toMatchObject({ metadataRefreshMode: 'Default' });
  });
});

describe('M13 · sessions, sign-in, tunnel', () => {
  it('wrong PINs lock the profile (429 + Retry-After), even for the right PIN', async () => {
    const { app: a } = await buildApp(env(), { warmer });
    for (let i = 0; i < 5; i++) expect((await a.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '0000' }, remoteAddress: `10.0.0.${i}` })).statusCode).toBe(401);
    const r = await a.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' }, remoteAddress: '10.0.0.9' });
    expect(r.statusCode).toBe(429);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(800);
    await a.close();
  });
  it('one client IP gets 10 sign-in attempts a minute', async () => {
    const { app: a } = await buildApp(env(), { warmer });
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await a.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids }, remoteAddress: '10.9.9.9' })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
    await a.close();
  });
  it('sessions expire when idle', async () => {
    const { app: a } = await buildApp(env({ SESSION_IDLE_DAYS: String(0.15 / 86400) }), { warmer });
    const s = (await a.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
    expect((await a.inject({ method: 'GET', url: '/api/genres', headers: { 'x-evsiu-session': s } })).statusCode).toBe(200);
    await sleep(250);
    const r = await a.inject({ method: 'GET', url: '/api/genres', headers: { 'x-evsiu-session': s } });
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('Session expired');
    await a.close();
  });
  it('the session id is never accepted from a URL (EventSource gets a single-use token)', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/home?session=${sid}` })).statusCode).toBe(401);
    const t = (await app.inject({ method: 'POST', url: '/api/together/token', headers: H() })).json().token as string;
    expect(t).not.toBe(sid);
    expect((await app.inject({ method: 'GET', url: `/api/together/events?t=bogus` })).statusCode).toBe(401);
  });
  it('through the Cloudflare tunnel: profiles/sign-in only behind Cloudflare Access, and no video', async () => {
    const cf = { 'cf-ray': '8abc-LAX', 'cf-connecting-ip': '203.0.113.9' };
    expect((await app.inject({ method: 'GET', url: '/api/profiles', headers: cf })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/profiles', headers: { ...cf, 'cf-access-authenticated-user-email': 'edison@example.com' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/config', headers: cf })).json()).toMatchObject({ via: 'tunnel', streaming: false });
    expect((await app.inject({ method: 'GET', url: '/api/config' })).json()).toMatchObject({ via: 'lan', streaming: true });
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { ...H(), ...cf }, payload: {} });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/Cloudflare tunnel/);
  });
});

describe('M12 · image proxy', () => {
  it('SVG is rasterised (never passed through) with nosniff + sandbox CSP', async () => {
    const src = 'tmdb:w500:/logo.svg';
    const r = await app.inject({ method: 'GET', url: `/api/img?src=${encodeURIComponent(src)}&sig=${signer.sign(src)}` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/webp');
    expect(r.rawPayload.includes(Buffer.from('<script'))).toBe(false);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toMatch(/sandbox/);
  });
  it('the disk cache is an LRU with a size cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-lru-'));
    const f3 = await startFakes({ realisticImages: true });
    const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: f3.jfUrl, JELLYFIN_API_KEY: 'k', SEERR_URL: f3.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${f3.seerrUrl}/t/p`, CACHE_DIR: dir, WEB_DIR: '/x', IMAGE_CACHE_MAX_MB: '0.15' });
    const sg = new Signer(loadSecret(dir));
    const { app: a } = await buildApp(cfg, { warmer });
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const src = `tmdb:w500:/${name}poster.jpg`;
      expect((await a.inject({ method: 'GET', url: `/api/img?src=${encodeURIComponent(src)}&sig=${sg.sign(src)}&w=480`, headers: { accept: 'image/webp' } })).statusCode).toBe(200);
    }
    const files = readdirSync(dir).filter((x) => /^[0-9a-f]{40}$/.test(x));
    const total = files.reduce((s, x) => s + statSync(join(dir, x)).size, 0);
    expect(total).toBeLessThanOrEqual(0.15 * 1024 * 1024);
    expect(files.length).toBeGreaterThan(0);
    expect(files.length).toBeLessThan(6);
    await a.close();
    await f3.close();
  });
});

describe('H3 · client-link samples from aborted ranges', () => {
  it('a range request the player abandons half-way (seek) still counts as a throughput sample', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const before = (await app.inject({ method: 'GET', url: '/api/throughput', headers: H() })).json() as { samples: number };
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { lane: 'now' } })).json() as PlaybackSession;
    await new Promise<void>((resolve) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: play.url, headers: { range: 'bytes=0-' } }, (res) => {
        let got = 0;
        res.on('data', (c: Buffer) => {
          got += c.length;
          if (got > 1024 * 1024) {
            req.destroy();
            resolve();
          }
        });
        res.on('end', () => resolve());
      });
      req.end();
    });
    await sleep(150);
    const after = (await app.inject({ method: 'GET', url: '/api/throughput', headers: H() })).json() as { samples: number };
    expect(after.samples).toBe(before.samples + 1);
  });
});
