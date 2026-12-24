// Round 11 · GET /api/preview/:kind/:id against the real BFF (MODE=live, fake Jellyfin + Seerr) with a fake yt-dlp whose
// "googlevideo" URLs serve the repo's test media (web/src/assets/media/reel.mp4, H.264 + AAC): the clip is really
// copy-muxed by ffmpeg into a playable fragmented MP4, the second request is answered from RAM (Range too), a client
// abort kills ffmpeg, an unresolved trailer answers 202 (the client falls back), LAN gets 1080 and remote 720, ≤ 3
// muxes at once, kids rules match /api/trailer, and a NAS-trailer preview through /api/play never counts as a screen.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import type { PreviewService, PreviewStatus } from '../../server/src/playback/previews';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';
const root = fileURLToPath(new URL('../../', import.meta.url));
const FAKE = join(root, 'tests/fixtures/fake-yt-dlp.mjs');
const MEDIA = readFileSync(join(root, 'web/src/assets/media/reel.mp4'));
const H = (s: string) => ({ 'x-evsiu-session': s });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** the "googlevideo" CDN: Range-capable; `slow` drips the file (abort / busy tests) */
function mediaServer(): Promise<{ url: string; slowUrl: string; hits: { n: number }; close: () => void }> {
  const hits = { n: 0 };
  const srv: Server = createServer((req, res) => {
    hits.n++;
    const slow = req.url?.startsWith('/slow');
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const s = m ? Number(m[1]) : 0;
    const e = m && m[2] ? Number(m[2]) : MEDIA.length - 1;
    res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': e - s + 1, ...(m ? { 'content-range': `bytes ${s}-${e}/${MEDIA.length}` } : {}) });
    const body = MEDIA.subarray(s, e + 1);
    if (!slow) return res.end(body);
    let at = 0;
    const k = setInterval(() => {
      if (res.destroyed) return clearInterval(k);
      res.write(body.subarray(at, (at += 4096)));
      if (at >= body.length) {
        clearInterval(k);
        res.end();
      }
    }, 100);
    req.on('close', () => clearInterval(k));
  });
  return new Promise((r) =>
    srv.listen(0, '127.0.0.1', () => {
      const p = (srv.address() as AddressInfo).port;
      r({ url: `http://127.0.0.1:${p}/reel.mp4`, slowUrl: `http://127.0.0.1:${p}/slow/reel.mp4`, hits, close: () => srv.close() });
    }),
  );
}

/** top-level ISO-BMFF boxes */
function boxes(b: Buffer): string[] {
  const out: string[] = [];
  for (let i = 0; i + 8 <= b.length; ) {
    const size = b.readUInt32BE(i);
    out.push(b.toString('latin1', i + 4, i + 8));
    if (size < 8) break;
    i += size;
  }
  return out;
}

// the default is 1080p for everyone; this file exercises the remote cap
process.env.PREVIEW_REMOTE_MAX_HEIGHT = '720';
process.env.PREVIEW_LOOK = '0'; // the test reel is a big centred timecode: it would read as burned-in subtitles (unit tests cover the look)

describe('GET /api/preview (server-direct trailer clips)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let catalog: LiveCatalog;
  let svc: PreviewService;
  let media: Awaited<ReturnType<typeof mediaServer>>;
  let fakes: Awaited<ReturnType<typeof startFakes>>;
  let sid = '';
  let base = '';
  const log = join(mkdtempSync(join(tmpdir(), 'evsiu-r11-')), 'yt.log');
  beforeAll(async () => {
    media = await mediaServer();
    process.env.FAKE_YTDLP_MEDIA = media.url;
    process.env.FAKE_YTDLP_LOG = log;
    process.env.YTDLP_BIN = FAKE;
    process.env.PREVIEW_YTDLP_AUTOUPDATE = '0';
    fakes = await startFakes({ localTrailers: [IDS.meridian4k] });
    const cfg = loadConfig({
      MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
      TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-r11c-')), WEB_DIR: '/nonexistent', NETFLIX_TOP10: 'off',
    });
    ({ app, catalog } = (await buildApp(cfg)) as { app: typeof app; catalog: LiveCatalog });
    svc = (app as unknown as { previews: PreviewService }).previews;
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  });
  afterAll(async () => {
    await app?.close();
    await fakes?.close();
    media?.close();
    for (const k of ['FAKE_YTDLP_MEDIA', 'FAKE_YTDLP_LOG', 'YTDLP_BIN', 'PREVIEW_YTDLP_AUTOUPDATE']) delete process.env[k];
  });

  // The Long Meridian (tmdb-movie-900001): YouTube trailer Official001 from Seerr; every unknown TMDB movie id maps to it
  const T = '/api/preview/movie/tmdb-movie-900001';

  it('unresolved: the clip answers 202 (the client falls back) and kicks the resolution; status then says ready', async () => {
    const r = await app.inject({ method: 'GET', url: T, headers: H(sid) });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ ready: false });
    let st: PreviewStatus = { ready: false, kind: 'none' };
    for (let i = 0; i < 50 && !st.ready; i++) {
      st = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json();
      if (!st.ready) await wait(100);
    }
    expect(st).toMatchObject({ ready: true, kind: 'youtube', height: 1080, startSec: 6, durationSec: 60 });
    expect(st.url).toMatch(/^\/api\/preview\/movie\/tmdb-movie-900001\?t=[\w.-]{20,}$/);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['tv_embedded Official001']);
    // no session, no token: 401; a token for another title: 401
    expect((await app.inject({ method: 'GET', url: T })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/preview/movie/tmdb-movie-900777?t=${st.url!.split('t=')[1]}` })).statusCode).toBe(401);
  });

  it('streams a playable fragmented MP4 (ffmpeg copy-mux, ftyp/moov/moof); the second request comes from RAM, Range too', async () => {
    const st: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json();
    const t0 = Date.now();
    const a = await app.inject({ method: 'GET', url: st.url! });
    const ms = Date.now() - t0;
    expect(a.statusCode).toBe(200);
    expect(a.headers['content-type']).toBe('video/mp4');
    expect(a.headers['cache-control']).toBe('private, max-age=300');
    expect(a.headers['x-evsiu-preview']).toBe('mux');
    expect(a.headers['x-evsiu-preview-height']).toBe('1080');
    const body = a.rawPayload;
    const b = boxes(body);
    expect(b.slice(0, 2)).toEqual(['ftyp', 'moov']);
    expect(b).toContain('moof');
    expect(b).toContain('mdat');
    // ffprobe reads it: H.264 + AAC, ≈ the reel minus the start offset (60 s − 6 s; the sound leads the keyframe by ~0.1 s)
    const f = join(mkdtempSync(join(tmpdir(), 'evsiu-clip-')), 'clip.mp4');
    writeFileSync(f, body);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', f]).toString());
    expect(probe.streams.map((s: { codec_name: string }) => s.codec_name).sort()).toEqual(['aac', 'h264']);
    expect(Number(probe.format.duration)).toBeGreaterThan(50);
    expect(Number(probe.format.duration)).toBeLessThan(56.5);
    console.log(`[r11] cold mux of the test reel: ${ms} ms, ${body.length} bytes`);
    // again: from RAM, with a length and byte ranges
    const t1 = Date.now();
    const c = await app.inject({ method: 'GET', url: st.url! });
    console.log(`[r11] RAM hit: ${Date.now() - t1} ms`);
    expect(c.headers['x-evsiu-preview']).toBe('ram');
    expect(c.headers['accept-ranges']).toBe('bytes');
    expect(Number(c.headers['content-length'])).toBe(body.length);
    expect(c.rawPayload.equals(body)).toBe(true);
    const r = await app.inject({ method: 'GET', url: st.url!, headers: { range: 'bytes=100-199' } });
    expect(r.statusCode).toBe(206);
    expect(r.headers['content-range']).toBe(`bytes 100-199/${body.length}`);
    expect(r.rawPayload.equals(body.subarray(100, 200))).toBe(true);
    expect((await app.inject({ method: 'GET', url: st.url!, headers: { range: `bytes=${body.length + 10}-` } })).statusCode).toBe(416);
    expect((await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json()).toMatchObject({ ready: true, cached: true });
    expect(svc.health().muxer).toMatchObject({ clips: 1, active: 0 });
    // finished, it has an address of its own as a plain MP4 (one request for a browser instead of a hop per block): the same frames at the same times
    const done: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json();
    expect(done.url).toBe(`${st.url}&i=1`);
    const whole = (await app.inject({ method: 'GET', url: done.url! })).rawPayload;
    expect(boxes(whole)).toEqual(['ftyp', 'moov', 'mdat']);
    const g = join(mkdtempSync(join(tmpdir(), 'evsiu-clip-')), 'plain.mp4');
    writeFileSync(g, whole);
    const md5 = (x: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', x, '-map', '0', '-f', 'framemd5', '-'], { maxBuffer: 1e8 }).toString();
    expect(md5(g)).toBe(md5(f));
    const from = whole.length - body.length + 1000; // over the seam between the new head and the clip's own bytes
    for (const [x, y] of [[0, 1], [10, from], [from, whole.length - 1], [3000, 3000]]) {
      const q = await app.inject({ method: 'GET', url: done.url!, headers: { range: `bytes=${x}-${y}` } });
      expect(q.headers['content-range']).toBe(`bytes ${x}-${y}/${whole.length}`);
      expect(q.rawPayload.equals(whole.subarray(x, y! + 1))).toBe(true);
    }
  });

  it('a device that cannot read a frame (Fire TV web view / native player) is told "pending" until the bars are measured, then gets them', async () => {
    const ua = 'Mozilla/5.0 (Linux; Android 11; AFTKRT Build/RS8101; wv) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
    svc.bars.delete('Official001');
    const first: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status?h=1080&v=0`, headers: { ...H(sid), 'user-agent': ua } })).json();
    expect(first).toMatchObject({ ready: false, kind: 'youtube', state: 'pending' });
    let st: PreviewStatus = first;
    for (let i = 0; i < 100 && !st.ready; i++) {
      await wait(100);
      st = (await app.inject({ method: 'GET', url: `${T}/status?h=1080&v=0`, headers: { ...H(sid), 'user-agent': ua } })).json();
    }
    expect(st.ready).toBe(true);
    expect(st.bars).toBeDefined(); // the fit travels with the first "ready": nothing to zoom later
    // a desktop browser is never held back (it fits from a frame of its own, unseen)
    svc.bars.delete('Official001');
    expect((await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json()).toMatchObject({ ready: true });
  });
  it('LAN gets 1080p, a remote client (Tailscale) 720p — status and clip', async () => {
    const remote = '100.90.1.2';
    const st: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid), remoteAddress: remote })).json();
    expect(st.height).toBe(720);
    const a = await app.inject({ method: 'GET', url: st.url!, remoteAddress: remote });
    expect(a.statusCode).toBe(200);
    expect(a.headers['x-evsiu-preview-height']).toBe('720');
    expect(boxes(a.rawPayload)).toContain('moof');
    // the remote clip was muxed from the 720p (itag 136) URL; the LAN clip is still the 1080p one
    expect((await app.inject({ method: 'GET', url: st.url! })).headers['x-evsiu-preview-height']).toBe('1080');
  });

  it('whole videos (Clips shelf, Trailer button): /api/yt/:key/status hands a token URL, the video starts at 0 and is the full length', async () => {
    const st = (await app.inject({ method: 'GET', url: '/api/yt/Official001/status', headers: H(sid) })).json();
    expect(st).toMatchObject({ ready: true, height: 1080, codec: 'avc1' });
    expect(st.url).toMatch(/^\/api\/yt\/Official001\?t=[\w.-]{20,}$/);
    const a = await app.inject({ method: 'GET', url: st.url });
    expect(a.statusCode).toBe(200);
    expect(a.headers['content-type']).toBe('video/mp4');
    expect(boxes(a.rawPayload)).toContain('moof');
    // no session: 401; a token for another video: 401; a clip token can't open a whole video
    expect((await app.inject({ method: 'GET', url: '/api/yt/Official001/status' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/yt/Official002?t=${st.url.split('t=')[1]}` })).statusCode).toBe(401);
    const clip: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json();
    expect((await app.inject({ method: 'GET', url: `/api/yt/Official001?t=${clip.url!.split('t=')[1]}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/yt/not-a-key!/status', headers: H(sid) })).json()).toMatchObject({ ready: false });
  });

  it('a client that goes away kills ffmpeg (nothing cached, nothing left running)', async () => {
    process.env.FAKE_YTDLP_MEDIA = media.slowUrl;
    svc.resolver.invalidate('Official001');
    svc.muxer.clips.delete('Official001:');
    await svc.resolver.resolve('Official001');
    const st: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json();
    const req = get(`${base}${st.url}`);
    req.on('error', () => undefined);
    for (let i = 0; i < 50 && svc.muxer.active === 0; i++) await wait(50);
    expect(svc.muxer.active).toBe(1);
    // ffmpeg starts once the keyframe probe answers
    for (let i = 0; i < 50 && !(svc.muxer.pids()[0] > 0); i++) await wait(50);
    const [pid] = svc.muxer.pids();
    expect(pid).toBeGreaterThan(0);
    await wait(300);
    req.destroy();
    for (let i = 0; i < 50 && svc.muxer.active > 0; i++) await wait(50);
    expect(svc.muxer.active).toBe(0);
    expect(() => process.kill(pid, 0)).toThrow(); // the process is gone
    expect(svc.muxer.clips.get('Official001:1080')).toBeUndefined();
    expect(svc.health().muxer.killed).toBeGreaterThanOrEqual(1);
  });

  it('at most 3 muxes at once: the 4th clip request is a 503 (the client falls back)', async () => {
    const r = svc.resolver.get('Official001')!;
    const v = r.variants[0];
    const opened = ['busy-a', 'busy-b', 'busy-c'].map((k) => svc.muxer.open(k, r, v));
    expect(opened.every(Boolean)).toBe(true);
    const st: PreviewStatus = (await app.inject({ method: 'GET', url: `${T}/status`, headers: H(sid) })).json();
    const busy = await app.inject({ method: 'GET', url: st.url! });
    expect(busy.statusCode).toBe(503);
    expect(busy.headers['retry-after']).toBe('2');
    for (const o of opened) o!.mux.kill();
    for (let i = 0; i < 50 && svc.muxer.active > 0; i++) await wait(50);
    expect(svc.muxer.active).toBe(0);
    process.env.FAKE_YTDLP_MEDIA = media.url;
  });

  it('kids rules: the same answer as /api/trailer (The Long Meridian is PG-13, the kids ceiling PG)', async () => {
    const kid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids, pin: '' } })).json().session;
    expect((await app.inject({ method: 'GET', url: '/api/trailer/movie/tmdb-movie-900001', headers: H(kid) })).json()).toEqual({ trailer: null });
    expect((await app.inject({ method: 'GET', url: `${T}/status`, headers: H(kid) })).json()).toEqual({ ready: false, kind: 'none' });
    expect((await app.inject({ method: 'GET', url: T, headers: H(kid) })).statusCode).toBe(404);
  });

  it('Home warms the URL resolution of its first titles (no media fetched); /healthz reports the preview state', async () => {
    const before = media.hits.n;
    svc.resolver.invalidate('Official001');
    svc.muxer.clips.delete('Official001:');
    await app.inject({ method: 'GET', url: '/api/home', headers: H(sid) });
    for (let i = 0; i < 60 && !svc.resolver.get('Official001'); i++) await wait(100);
    expect(svc.resolver.get('Official001')).toBeDefined();
    expect(svc.health().warm.queued).toBeGreaterThan(0);
    expect(media.hits.n).toBe(before); // resolution only: no clip was muxed
    const h = (await app.inject({ method: 'GET', url: '/healthz' })).json();
    expect(h.previews).toMatchObject({ enabled: true, ytdlp: { version: '2026.08.19', autoUpdate: false }, resolver: { perHour: 300 }, muxer: { max: 3 } });
    expect(JSON.stringify(h.previews)).not.toContain('googlevideo');
  });

  it('a trailer whose video URLs stopped working: a clean 502 (no half-sent 200), and the stale resolution is dropped', async () => {
    svc.resolver.clear();
    svc.muxer.stopAll();
    svc.muxer.clips.delete('Official001');
    const good = process.env.FAKE_YTDLP_MEDIA;
    process.env.FAKE_YTDLP_MEDIA = 'http://127.0.0.1:9/dead.mp4';
    try {
      await svc.resolver.resolve('Official001', 'high');
      expect(svc.resolver.get('Official001')).toBeTruthy();
      const r = await app.inject({ method: 'GET', url: T, headers: H(sid) });
      expect(r.statusCode).toBe(502);
      expect(r.json()).toMatchObject({ code: 'preview_failed' });
      expect(svc.resolver.get('Official001')).toBeUndefined();
    } finally {
      process.env.FAKE_YTDLP_MEDIA = good;
    }
  });

  it('a NAS-trailer preview through /api/play never counts as a screen', async () => {
    const s = catalog.sessions.get(sid)!;
    catalog.state.setMeta(s.userId, { maxStreams: 1 });
    // the 4K copy of The Long Meridian has a local trailer on the NAS
    const preview = () => app.inject({ method: 'POST', url: `/api/play/jf-${IDS.meridian4k}`, headers: H(sid), payload: { extra: 'trailer', preview: true } });
    expect((await preview()).statusCode).toBe(200);
    expect((await preview()).statusCode).toBe(200);
    const play = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(sid), payload: {} });
    expect(play.statusCode).toBe(200); // the previews didn't take the one screen
    expect((await preview()).statusCode).toBe(200); // and a preview isn't refused while a screen is in use
    expect((await app.inject({ method: 'POST', url: `/api/play/jf-${IDS.meridian4k}`, headers: H(sid), payload: { extra: 'trailer' } })).statusCode).toBe(200); // a full trailer (Trailer button) isn't a screen either
    catalog.state.setMeta(s.userId, { maxStreams: 0 });
  });
});
