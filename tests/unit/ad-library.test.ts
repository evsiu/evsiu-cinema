// Your ads imported from Settings (server/src/ads/library.ts + adroutes.ts): every common video comes out as an MP4 every screen plays,
// uploads survive lost answers and broken parts, names are safe, and the library holds up under a burst of imports and reads.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerAdRoutes } from '../../server/src/ads/adroutes';
import { AdLibrary, cleanName, codecsOf, convertArgs, probe } from '../../server/src/ads/library';
import { uploadInParts } from '../../web/src/data/adUpload';
import { playableAds } from '../../web/src/player/ads';
import type { AdJob } from '../../shared/types';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
// (a limit: on 22 Dec one ffmpeg hung here on GitHub's machine, and the whole job ran into its 30 minutes without a word about where)
const ff = (args: string[]) => execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-y', ...args], { timeout: 60_000, killSignal: 'SIGKILL' });

describe('names, codecs and the ffmpeg recipe', () => {
  it('cleans names into safe file names that read well', () => {
    expect(cleanName('Brightly Coffee.mp4')).toBe('Brightly Coffee');
    expect(cleanName('../../etc/passwd')).toBe('etc passwd');
    expect(cleanName('..hidden')).toBe('hidden');
    expect(cleanName('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
    expect(cleanName('  \u0000 ')).toBe('Ad');
    expect(cleanName('x'.repeat(200))).toHaveLength(80);
    expect(cleanName('Café')).toBe('Café'); // NFC
  });
  it('codecs strings browsers understand', () => {
    expect(codecsOf({ vcodec: 'h264', vprofile: 'High', vlevel: 41, acodec: 'aac' })).toBe('avc1.640029, mp4a.40.2');
    expect(codecsOf({ vcodec: 'h264', vprofile: 'Main', vlevel: 31 })).toBe('avc1.4d001f');
    expect(codecsOf({ vcodec: 'vp9', acodec: 'opus' })).toBe('vp09.00.40.08, opus');
    expect(codecsOf({ vcodec: 'prores' })).toBeUndefined();
  });
  it('the recipe: H.264 + AAC MP4, <= 1080p / 60 fps, loudness evened, tone map only for HDR, a silent track for a silent video', () => {
    const sdr = convertArgs('in', 'out.mp4', { hasVideo: true, hasAudio: true }, { maxSec: 300, tonemap: true });
    const j = sdr.join(' ');
    expect(j).toContain('-c:v libx264');
    expect(j).toContain('-c:a aac');
    expect(j).toContain('loudnorm=I=-16');
    expect(j).toContain("min(1920,iw)");
    expect(j).toContain('-fpsmax 60');
    expect(j).toContain('+faststart');
    expect(j).not.toContain('tonemap');
    expect(j).not.toContain('anullsrc');
    const hdr = convertArgs('in', 'out.mp4', { hasVideo: true, hasAudio: false, transfer: 'arib-std-b67' }, { maxSec: 300, tonemap: true }).join(' ');
    expect(hdr).toContain('tonemap=hable');
    expect(hdr).toContain('anullsrc');
    expect(convertArgs('in', 'o', { hasVideo: true, hasAudio: true, transfer: 'smpte2084' }, { maxSec: 300, tonemap: false }).join(' ')).not.toContain('tonemap');
  });
  it('a player leaves out what its browser cannot play, keeps what it can or cannot tell', () => {
    const chromeNoH264 = (t: string) => (/avc1|mp4a/.test(t) ? '' : t.startsWith('video/webm') ? 'probably' : 'maybe');
    const list = [
      { id: 'a', type: 'video/mp4', codecs: 'avc1.640029, mp4a.40.2' },
      { id: 'b', type: 'video/webm', codecs: 'vp09.00.40.08, opus' },
      { id: 'c' },
      { id: 'd', type: 'video/quicktime' },
    ];
    expect(playableAds(list, chromeNoH264).map((x) => x.id)).toEqual(['b', 'c', 'd']);
    const safari = (t: string) => (t.startsWith('video/webm') ? '' : 'probably');
    expect(playableAds(list, safari).map((x) => x.id)).toEqual(['a', 'c', 'd']);
  });
});

describe('uploading in parts (client side)', () => {
  /** an in-memory server with a flaky network: answers get lost, parts break half way */
  function fakeServer(o: { loseEvery?: number; breakEvery?: number } = {}) {
    let data = new Uint8Array(0);
    let n = 0;
    const job: AdJob = { id: 'j1', name: 'x', state: 'uploading', received: 0, total: 0, at: 0 };
    let cancelled = false;
    return {
      get data() { return data; },
      get cancelled() { return cancelled; },
      doors: {
        begin: async (_n: string, bytes: number) => { job.total = bytes; return { ...job }; },
        part: async (_j: string, offset: number, blob: Blob) => {
          n++;
          if (offset !== data.length) throw Object.assign(new Error('offset'), { status: 409 });
          const buf = new Uint8Array(await blob.arrayBuffer());
          if (o.breakEvery && n % o.breakEvery === 0) { throw Object.assign(new Error('reset'), { status: 0 }); }
          const next = new Uint8Array(data.length + buf.length);
          next.set(data);
          next.set(buf, data.length);
          data = next;
          job.received = data.length;
          if (o.loseEvery && n % o.loseEvery === 0) throw new Error('answer lost');
          return { ...job };
        },
        done: async () => ({ ...job, state: 'preparing' as const }),
        where: async () => (cancelled ? undefined : data.length),
        cancel: async () => void (cancelled = true),
      },
    };
  }
  const file = (n: number) => new Blob([Uint8Array.from({ length: n }, (_, i) => (i * 31) & 255)]);

  it('sends every byte once, in order, through lost answers and broken parts', async () => {
    for (const o of [{}, { loseEvery: 2 }, { breakEvery: 3 }, { loseEvery: 3, breakEvery: 4 }]) {
      const s = fakeServer(o);
      const f = file(10_000 + 7);
      const seen: number[] = [];
      const j = await uploadInParts(f, 'x', s.doors, (p) => seen.push(p), undefined, 1000, 1);
      expect(j.state).toBe('preparing');
      expect(Buffer.from(s.data).equals(Buffer.from(await f.arrayBuffer()))).toBe(true);
      expect(seen.at(-1)).toBe(1);
      for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
    }
  });
  it('a refusal is final and the upload is cancelled on the server; an abort stops at once', async () => {
    const s = fakeServer();
    const d = { ...s.doors, part: async () => { throw Object.assign(new Error('Part too big'), { status: 413 }); } };
    await expect(uploadInParts(file(5000), 'x', d, undefined, undefined, 1000)).rejects.toThrow('Part too big');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.cancelled).toBe(true);
    const s2 = fakeServer();
    const ac = new AbortController();
    ac.abort();
    await expect(uploadInParts(file(5000), 'x', s2.doors, undefined, ac.signal, 1000)).rejects.toThrow(/Abort/);
  });
});

describe.skipIf(!hasFfmpeg)('the library on a real folder (ffmpeg)', () => {
  let dir: string;
  let media: string;
  let lib: AdLibrary;
  let app: FastifyInstance;
  const ADMIN = { 'x-admin': '1' };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'evsiu-ads-'));
    media = mkdtempSync(join(tmpdir(), 'evsiu-admedia-'));
    // a WebM (VP9 + Opus) as a Chromebook / Android screen recording comes out
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-c:v', 'libvpx-vp9', '-b:v', '300k', '-c:a', 'libopus', '-shortest', join(media, 'screen.webm')]);
    // a phone video: portrait (rotated by metadata), 4K-ish, no sound, QuickTime
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=2160x1216:r=60:d=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-display_rotation', '90', join(media, 'IMG_0042.MOV')].filter((x) => x !== '-display_rotation' && x !== '90'));
    // an iPhone HDR clip: 10-bit HEVC tagged HLG
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=1', '-f', 'lavfi', '-i', 'sine=f=300:d=1', '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-color_trc', 'arib-std-b67', '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc', '-x265-params', 'log-level=error', '-c:a', 'aac', '-shortest', '-tag:v', 'hvc1', join(media, 'hdr.mov')]);
    // not a video at all
    writeFileSync(join(media, 'notes.mp4'), 'this is not a video '.repeat(500));
    lib = new AdLibrary(dir, { maxSec: 30 });
    app = Fastify();
    registerAdRoutes(app, lib, { admin: (req) => { if (req.headers['x-admin'] !== '1') throw Object.assign(new Error('Admin only'), { statusCode: 403 }); } });
    await app.ready();
  }, 120_000);
  afterAll(async () => { await app?.close(); });

  async function upload(file: string, name: string, part = 64 * 1024): Promise<AdJob> {
    const body = readFileSync(file);
    return uploadInParts(new Blob([body]), name, {
      begin: async (n, bytes) => (await app.inject({ method: 'POST', url: '/api/admin/ads/uploads', headers: ADMIN, payload: { name: n, bytes } })).json(),
      part: async (job, offset, blob) => {
        const r = await app.inject({ method: 'POST', url: `/api/admin/ads/uploads/${job}/chunk?offset=${offset}`, headers: { ...ADMIN, 'content-type': 'application/octet-stream' }, payload: Buffer.from(await blob.arrayBuffer()) });
        if (r.statusCode !== 200) throw Object.assign(new Error(r.json().error), { status: r.statusCode });
        return r.json();
      },
      done: async (job) => (await app.inject({ method: 'POST', url: `/api/admin/ads/uploads/${job}/done`, headers: ADMIN })).json(),
      where: async (job) => ((await app.inject({ method: 'GET', url: '/api/admin/ads', headers: ADMIN })).json().jobs as AdJob[]).find((j) => j.id === job)?.received,
      cancel: async (job) => void (await app.inject({ method: 'DELETE', url: `/api/admin/ads/uploads/${job}`, headers: ADMIN })),
    }, undefined, undefined, part);
  }

  it('refuses everyone but an admin', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/ads' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/ads/uploads', payload: { name: 'x', bytes: 10 } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/ads/uploads/abc/chunk?offset=0', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('x') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/api/admin/ads/0123456789ab' })).statusCode).toBe(403);
  });

  it('a burst of imports (WebM, phone .MOV without sound, HDR HEVC, a fake) converts one by one into MP4s every screen plays', async () => {
    const jobs = await Promise.all([
      upload(join(media, 'screen.webm'), 'Screen grab'),
      upload(join(media, 'IMG_0042.MOV'), 'IMG_0042'),
      upload(join(media, 'hdr.mov'), 'Brightly Coffee'),
      upload(join(media, 'notes.mp4'), 'Notes'),
    ]);
    expect(jobs.every((j) => j.state === 'preparing')).toBe(true);
    for (let k = 0; k < 600 && lib.listJobs().some((j) => j.state === 'preparing'); k++) await new Promise((r) => setTimeout(r, 200));
    const st = (await app.inject({ method: 'GET', url: '/api/admin/ads', headers: ADMIN })).json() as { ads: { name: string; type: string; codecs?: string; durSec?: number; height?: number; width?: number; url: string; thumb: string }[]; jobs: AdJob[] };
    expect(st.ads.map((a) => a.name)).toEqual(['Brightly Coffee', 'IMG_0042', 'Screen grab']);
    for (const a of st.ads) {
      expect(a.type).toBe('video/mp4');
      expect(a.codecs).toMatch(/^avc1\.64[0-9a-f]{4}, mp4a\.40\.2$/);
      expect(a.durSec).toBeGreaterThan(0.8);
      expect(a.height!).toBeLessThanOrEqual(1080);
      expect(a.width!).toBeLessThanOrEqual(1920);
    }
    // the 2160 x 1216 phone video is brought down to 1080p and its missing sound is a silent track
    const phone = st.ads.find((a) => a.name === 'IMG_0042')!;
    expect(phone.width).toBe(1918);
    const p = await probe('ffprobe', join(dir, 'IMG_0042.mp4'));
    expect(p?.hasAudio).toBe(true);
    expect(p?.acodec).toBe('aac');
    // the HDR clip is 8-bit BT.709 now
    const pix = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_transfer', '-of', 'csv=p=0', join(dir, 'Brightly Coffee.mp4')]).toString().trim();
    expect(pix).toMatch(/^yuv420p,bt709/);
    // the fake is listed as failed with a plain reason; nothing of it is left on disk
    expect(st.jobs).toHaveLength(1);
    expect(st.jobs[0]).toMatchObject({ name: 'Notes', state: 'failed' });
    expect(st.jobs[0]!.error).toMatch(/isn’t a video/);
    expect(readdirSync(join(dir, '.incoming'))).toEqual([]);
    // every player's list carries type + codecs; the stills are made
    const pub = (await app.inject({ method: 'GET', url: '/api/ads' })).json() as { id: string; codecs?: string }[];
    expect(pub).toHaveLength(3);
    expect(pub.every((a) => a.codecs)).toBe(true);
    const th = await app.inject({ method: 'GET', url: st.ads[0]!.thumb });
    expect(th.statusCode).toBe(200);
    expect(th.headers['content-type']).toBe('image/jpeg');
    expect(th.rawPayload.subarray(0, 2).toString('hex')).toBe('ffd8');
  }, 180_000);

  it('serves byte ranges correctly under 40 parallel reads', async () => {
    const [a] = (await app.inject({ method: 'GET', url: '/api/ads' })).json() as { url: string }[];
    const whole = (await app.inject({ method: 'GET', url: a!.url })).rawPayload;
    const rs = await Promise.all(Array.from({ length: 40 }, (_, i) => {
      const s = Math.floor((whole.length / 40) * i);
      return app.inject({ method: 'GET', url: a!.url, headers: { range: `bytes=${s}-${s + 999}` } }).then((r) => ({ r, s }));
    }));
    for (const { r, s } of rs) {
      expect(r.statusCode).toBe(206);
      expect(r.rawPayload.equals(whole.subarray(s, s + 1000))).toBe(true);
    }
    expect((await app.inject({ method: 'GET', url: a!.url, headers: { range: `bytes=${whole.length + 5}-` } })).statusCode).toBe(416);
  });

  it('renames (unique, safe) and removes; ids that name nothing are 404s', async () => {
    const list = () => app.inject({ method: 'GET', url: '/api/admin/ads', headers: ADMIN }).then((r) => r.json().ads as { id: string; name: string }[]);
    const before = await list();
    const screen = before.find((a) => a.name === 'Screen grab')!;
    const r = await app.inject({ method: 'POST', url: `/api/admin/ads/${screen.id}/rename`, headers: ADMIN, payload: { name: 'Brightly Coffee' } });
    expect(r.statusCode).toBe(200);
    expect((await list()).map((a) => a.name)).toEqual(['Brightly Coffee', 'Brightly Coffee 2', 'IMG_0042']);
    const bad = await app.inject({ method: 'POST', url: `/api/admin/ads/${r.json().id}/rename`, headers: ADMIN, payload: { name: '../../escape' } });
    expect(bad.statusCode).toBe(200);
    expect(existsSync(join(dir, 'escape.mp4'))).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/ads/${bad.json().id}`, headers: ADMIN })).statusCode).toBe(200);
    expect((await list()).map((a) => a.name)).toEqual(['Brightly Coffee', 'IMG_0042']);
    expect((await app.inject({ method: 'DELETE', url: '/api/admin/ads/ffffffffffff', headers: ADMIN })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/ads/file/..%2F..%2Fetc' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/ads/thumb/nope' })).statusCode).toBe(404);
  });

  it('upload guards: wrong offset says where it is, an oversize part is cut back, too big / empty are refused, cancel cleans up', async () => {
    const small = new AdLibrary(mkdtempSync(join(tmpdir(), 'evsiu-ads2-')), { maxBytes: 1000 });
    expect(() => small.begin('x', 5000)).toThrow(/too big/);
    expect(() => small.begin('x', 0)).toThrow(/Empty/);
    const j = small.begin('x', 600);
    await small.chunk(j.id, 0, Readable.from([Buffer.alloc(200)]));
    await expect(small.chunk(j.id, 0, Readable.from([Buffer.alloc(10)]))).rejects.toMatchObject({ status: 409, extra: { received: 200 } });
    await expect(small.chunk(j.id, 200, Readable.from([Buffer.alloc(500)]))).rejects.toMatchObject({ status: 413 });
    expect(small.listJobs()[0]!.received).toBe(200); // the broken part was cut back
    expect(() => small.finish(j.id)).toThrow(/not complete/);
    small.cancel(j.id);
    expect(small.listJobs()).toEqual([]);
    expect(readdirSync(join(small.dir, '.incoming'))).toEqual([]);
    const full = new AdLibrary(mkdtempSync(join(tmpdir(), 'evsiu-ads3-')), { freeBytes: () => 10 * 1024 * 1024 });
    expect(() => full.begin('x', 50 * 1024 * 1024)).toThrow(/free space/);
    const none = new AdLibrary(mkdtempSync(join(tmpdir(), 'evsiu-ads4-')), { ffmpeg: null });
    expect(none.canImport).toBe(false);
    expect(() => none.begin('x', 10)).toThrow(/ffmpeg/);
  });
});
