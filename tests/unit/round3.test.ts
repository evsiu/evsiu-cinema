// Round 3 unit tests: TmdbIndex lane resolution, PGS parsing (cross-checked against ffmpeg's decoder), the warmer's
// bounds, bounded pre-warm memory, O(1) typeahead indexing, and the hot-path helpers.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Prewarmer } from '../../shared/prewarm';
import { LocalIndex } from '../../shared/search/local-index';
import { activeCue, decodeRle, encodePgs, parsePgs, ycbcrToRgb } from '../../shared/subs/pgs';
import { TmdbIndex } from '../../server/src/catalog/tmdbindex';
import { parsePacketCsv, Warmer } from '../../server/src/playback/warm';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('TmdbIndex: lanes by Seerr pointer / library root, never by size', () => {
  const idx = new TmdbIndex(new Map([['movie:1', [{ id: 'webdl', path: '/media/movies/A.mkv' }, { id: 'remux', path: '/media/movies-4k/A.mkv' }]]]), ['/media/movies-4k']);
  it('Seerr pointers win', () => {
    expect(idx.forLane('movie:1', 'best', { jellyfinMediaId: 'webdl', jellyfinMediaId4k: 'remux' })).toBe('remux');
    expect(idx.forLane('movie:1', 'now', { jellyfinMediaId: 'webdl', jellyfinMediaId4k: 'remux' })).toBe('webdl');
  });
  it('without pointers the 4K library root decides', () => {
    expect(idx.forLane('movie:1', 'best')).toBe('remux');
    expect(idx.forLane('movie:1', 'now')).toBe('webdl');
    expect(idx.get('movie:1')).toBe('webdl');
  });
  it('Best never falls back to the Play-now copy', () => {
    const one = new TmdbIndex(new Map([['movie:2', [{ id: 'only', path: '/media/movies/B.mkv' }]]]), ['/media/movies-4k']);
    expect(one.forLane('movie:2', 'best')).toBeUndefined();
    expect(one.forLane('movie:2', 'now')).toBe('only');
    // two items, no roots configured, Seerr knows the standard one → the other is the 4K copy
    const two = new TmdbIndex(new Map([['movie:3', [{ id: 'a' }, { id: 'b' }]]]));
    expect(two.forLane('movie:3', 'best', { jellyfinMediaId: 'a' })).toBe('b');
    expect(two.forLane('movie:3', 'best')).toBeUndefined();
  });
});

describe('PGS subtitles', () => {
  const W = 40;
  const H = 6;
  const idx = new Uint8Array(W * H).map((_, i) => (i % W < 3 ? 2 : 1));
  const sup = encodePgs([{ start: 1.5, end: 4, x: 100, y: 900, width: W, height: H, idx, palette: [[16, 128, 128, 0], [235, 128, 128, 255], [16, 128, 128, 255]] }]);
  it('round-trips: display set → cue with RGBA bitmap, cleared at the next display set', () => {
    const cues = parsePgs(sup);
    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({ start: 1.5, end: 4, screenWidth: 1920, screenHeight: 1080 });
    const o = cues[0].objects[0];
    expect([o.x, o.y, o.width, o.height]).toEqual([100, 900, W, H]);
    expect([...o.rgba.subarray(0, 4)]).toEqual([0, 0, 0, 255]); // black border (palette 2)
    expect([...o.rgba.subarray(10 * 4, 10 * 4 + 4)]).toEqual([255, 255, 255, 255]); // white (palette 1)
    expect(activeCue(cues, 2)).toBe(cues[0]);
    expect(activeCue(cues, 4.1)).toBeUndefined();
    expect(activeCue(cues, 1)).toBeUndefined();
  });
  it('RLE codes: literal, short/long transparent runs, short/long colour runs, end of line', () => {
    // 0x05 | 00 03 (3×0) | 00 85 07 (5×7) | 00 00 (eol) | 00 41 00 (256×0) …
    const data = Uint8Array.from([0x05, 0x00, 0x03, 0x00, 0x85, 0x07, 0x00, 0x00, 0x00, 0xc1, 0x00, 0x09, 0x00, 0x00]);
    const out = decodeRle(data, 300, 2);
    expect([...out.subarray(0, 9)]).toEqual([5, 0, 0, 0, 7, 7, 7, 7, 7]);
    expect(out[300]).toBe(9);
    expect(out[300 + 255]).toBe(9);
  });
  it('BT.709 colours', () => {
    expect(ycbcrToRgb(235, 128, 128)).toEqual([255, 255, 255]);
    expect(ycbcrToRgb(16, 128, 128)).toEqual([0, 0, 0]);
  });
  it.skipIf(!hasFfmpeg)('ffmpeg’s own PGS decoder renders our fixture the way our parser does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pgs-'));
    const file = join(dir, 'x.sup');
    writeFileSync(file, readFileSync('web/src/assets/media/reel.en.sup'));
    // overlay the subtitle on a known background and read back a pixel inside the white box and on its border
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=1920x1080:d=6', '-i', file, '-filter_complex', '[0][1:s]overlay', '-ss', '3', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 });
    const px = (x: number, y: number) => [...raw.subarray((y * 1920 + x) * 3, (y * 1920 + x) * 3 + 3)];
    const cue = activeCue(parsePgs(readFileSync(file)), 3)!;
    const o = cue.objects[0];
    // our RGBA composited over the same green background
    const ours = (x: number, y: number) => {
      const k = ((y - o.y) * o.width + (x - o.x)) * 4;
      const a = o.rgba[k + 3] / 255;
      return [0, 255, 0].map((bg, c) => Math.round(a * o.rgba[k + c] + (1 - a) * bg));
    };
    for (const [x, y] of [[o.x + 10, o.y + 10], [o.x + 1, o.y + 1], [o.x + 60, o.y + 30]]) {
      const a = px(x, y);
      const b = ours(x, y);
      for (let k = 0; k < 3; k++) expect(Math.abs(a[k] - b[k])).toBeLessThanOrEqual(6); // YCbCr rounding
    }
    expect(px(10, 10)[1]).toBeGreaterThan(250); // outside the subtitle: background untouched
    expect(px(10, 10)[0]).toBeLessThan(4);
  });
});

describe('Warmer', () => {
  it('reads from the play position, never further ahead of playback than the cache allows, and stops on stop()', async () => {
    const root = mkdtempSync(join(tmpdir(), 'warm-'));
    const f = join(root, 'a.mkv');
    writeFileSync(f, 'x');
    const offsets: number[] = [];
    const w = new Warmer(
      { roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: 1_000_000, cacheMaxBytes: 3_000_000, ffprobe: null, binSec: 2 },
      { read: async (_p, off, len) => (offsets.push(off), await sleep(5), len) },
    );
    const st = await w.start('p1', { path: '/media/a.mkv', sizeBytes: 100_000_000, durationSec: 1000, startSec: 500, avgMbps: 0.8 });
    expect(st.state).toBe('warming');
    expect(st.startByte).toBe(49_500_000); // 50 % minus 0.5 % so the keyframe before the start is cached too
    await sleep(150);
    // capped: at most cacheMax ahead of the (unchanged) play position
    expect(Math.max(...offsets)).toBeLessThanOrEqual(49_500_000 + 3_000_000);
    w.position('p1', 520); // playback moved on 20 s ≈ 2 MB → room for more
    await sleep(1300);
    expect(Math.max(...offsets)).toBeGreaterThan(49_500_000 + 3_000_000);
    w.stop('p1');
    const n = offsets.length;
    await sleep(100);
    expect(offsets.length - n).toBeLessThanOrEqual(1);
    expect(w.status('p1')).toBeUndefined();
  });
  it('queues beyond maxJobs; refuses paths outside the roots and traversal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'warm-'));
    writeFileSync(join(root, 'a.mkv'), 'x');
    writeFileSync(join(root, 'b.mkv'), 'x');
    const w = new Warmer({ roots: [root], pathMap: [], maxJobs: 1, chunkBytes: 1_000_000, cacheMaxBytes: 1e12, ffprobe: null, binSec: 2 }, { read: async (_p, _o, len) => (await sleep(20), len) });
    await w.start('a', { path: join(root, 'a.mkv'), sizeBytes: 1e9, durationSec: 100, startSec: 0, avgMbps: 80 });
    const b = await w.start('b', { path: join(root, 'b.mkv'), sizeBytes: 1e9, durationSec: 100, startSec: 0, avgMbps: 80 });
    expect(b.state).toBe('queued');
    expect(await w.localPath('/etc/passwd')).toBeNull();
    expect(await w.localPath(`${root}/../${root.split('/').pop()}/a.mkv`)).toBeNull();
    w.stopAll();
  });
  it('ffprobe CSV (pts_time,size) parsing ignores N/A rows', () => {
    expect(parsePacketCsv('1.000,1000\nN/A,5\n2.5,2000\n\n')).toEqual([{ t: 1, bytes: 1000 }, { t: 2.5, bytes: 2000 }]);
  });
  it.skipIf(!hasFfmpeg)('probes real packet sizes of the cached head (ffprobe -read_intervals) and plans on them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'warm-'));
    const f = join(root, 'reel.mp4');
    writeFileSync(f, readFileSync('web/src/assets/media/reel.mp4'));
    const size = readFileSync(f).length;
    const w = new Warmer({ roots: [root], pathMap: [], maxJobs: 1, chunkBytes: 64 * 1024, cacheMaxBytes: 1e12, ffprobe: 'ffprobe', binSec: 2 });
    await w.start('r', { path: f, sizeBytes: size, durationSec: 60, startSec: 0, avgMbps: (size * 8) / 1e6 / 60 });
    for (let i = 0; i < 40 && !(w.status('r')!.bins.length > 0); i++) await sleep(100);
    const st = w.status('r')!;
    expect(st.bins.length).toBeGreaterThanOrEqual(25); // 60 s in 2 s bins, from the real packets
    expect(st.bins.every((b) => b >= 0)).toBe(true);
    w.stopAll();
  });
});

describe('bounded memory (L20)', () => {
  it('Prewarmer keeps ≤ 200 log lines and drops expired dedupe keys', () => {
    let now = 0;
    const p = new Prewarmer(() => undefined, { burst: 1e9, perMinute: 1e9, ttlMs: 1000, now: () => now });
    for (let i = 0; i < 1500; i++) {
      now += 10;
      p.request(`t${i}`, 'title-open');
    }
    expect(p.log.length).toBeLessThanOrEqual(200);
    expect(p.seenCount).toBeLessThanOrEqual(600);
  });
});

describe('typeahead index (M14)', () => {
  it('adding a 5,000-title library is linear and queries stay < 50 ms', () => {
    const entries = Array.from({ length: 5000 }, (_, i) => ({ id: `t${i}`, label: `Silver harbor midnight ${i}`, kind: 'movie' as const }));
    const t0 = performance.now();
    const ix = new LocalIndex(entries);
    ix.add(entries); // duplicates are O(1) to skip
    const build = performance.now() - t0;
    expect(ix.size).toBe(5000);
    expect(build).toBeLessThan(400);
    const t1 = performance.now();
    for (const q of ['s', 'si', 'silver', 'harbor mid', 'midnite 42']) ix.query(q);
    expect((performance.now() - t1) / 5).toBeLessThan(50);
  });
});

describe('assets', () => {
  it('test subtitle fixtures exist (PGS + ASS for the mock reel)', () => {
    expect(existsSync('web/src/assets/media/reel.en.sup')).toBe(true);
    expect(readFileSync('web/src/assets/media/reel.en.ass', 'utf8')).toMatch(/\[Events\]/);
  });
});
