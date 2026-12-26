// A jump's read-ahead must land where ffmpeg will read: the file's own keyframe index, not the average bitrate (Project Hail
// Mary, 10 Dec: the average put the warmer 130-630 MB past the spot ffmpeg read).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { byteAtSec, parseCuePoints, readCueIndex } from '../../server/src/playback/mkvcues';
import { Warmer } from '../../server/src/playback/warm';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const reader = (file: string) => async (off: number, len: number) => {
  const fh = await open(file, 'r');
  try {
    const b = Buffer.alloc(len);
    const { bytesRead } = await fh.read(b, 0, len, off);
    return b.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
};

describe('mkv cues', () => {
  it('not a Matroska file: no index', async () => {
    const buf = Buffer.from('not a matroska file at all, just text');
    expect(await readCueIndex(async (o, l) => buf.subarray(o, o + l), buf.length)).toBeNull();
  });
  it('byteAtSec takes the keyframe at or before the time', () => {
    const idx = { t: [0, 2, 4, 6], b: [100, 200, 300, 400] };
    expect(byteAtSec(idx, 0)).toBe(100);
    expect(byteAtSec(idx, 3.9)).toBe(200);
    expect(byteAtSec(idx, 4)).toBe(300);
    expect(byteAtSec(idx, 99)).toBe(400);
  });
});

describe.skipIf(!hasFfmpeg)('mkv cues on a real file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cues-'));
  const file = join(dir, 'f.mkv');
  // uneven bitrate: a still first half and a noisy second half, so the average-bitrate guess is far off
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:size=320x240:rate=24:duration=30', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=30', '-filter_complex', '[0][1]concat=n=2:v=1', '-c:v', 'libx264', '-g', '48', '-crf', '18', file]);
  const kf = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time,pkt_pos', '-of', 'csv=p=0', file]).toString().trim().split('\n').map((l) => l.split(',').map(Number) as [number, number]);
  const size = readFileSync(file).length;

  it('every keyframe is found within a few KB of where ffprobe reads it', async () => {
    const idx = (await readCueIndex(reader(file), size))!;
    expect(idx).not.toBeNull();
    expect(idx.t.length).toBeGreaterThan(10);
    for (const [t, pos] of kf.filter(([t]) => t > 0.5)) {
      const at = byteAtSec(idx, t + 0.5);
      expect(at).toBeLessThanOrEqual(pos);
      expect(pos - at).toBeLessThan(4096);
    }
  });

  it('the warmer places a jump with it (and the average would have been far off)', async () => {
    const reads: [number, number][] = [];
    writeFileSync(join(dir, 'x'), '');
    const w = new Warmer(
      { roots: [dir], pathMap: [['/media', dir]], maxJobs: 1, chunkBytes: 64 * 1024, cacheMaxBytes: 1e9, ffprobe: null, binSec: 2 },
      { read: async (_p, off, len) => (reads.push([off, len]), await new Promise((r) => setTimeout(r, 40)), len) },
    );
    await w.start('p', { path: '/media/f.mkv', sizeBytes: size, durationSec: 60, startSec: 0, avgMbps: (size * 8) / 60 / 1e6 });
    await new Promise((r) => setTimeout(r, 200)); // the index is read
    w.position('p', 40);
    const want = kf.filter(([t]) => t <= 40).pop()![1];
    const linear = Math.floor(size * (40 / 60));
    expect(Math.abs(linear - want)).toBeGreaterThan(100 * 1024); // the average-bitrate guess misses
    expect(Math.abs(w.playheadByte('p')! - want)).toBeLessThan(4096);
    w.stop('p');
  });
});

describe('a damaged index', () => {
  it('a number that claims a gigantic length is skipped, not counted up to', () => {
    // CuePoint { CueTime with a claimed length of 2^48 bytes }
    const time = Buffer.from([0xb3, 0x01, 0x01, 0, 0, 0, 0, 0, 0]);
    const point = Buffer.concat([Buffer.from([0xbb, 0x80 | time.length]), time]);
    const t0 = Date.now();
    expect(parseCuePoints(point, 0, 1_000_000)).toEqual({ t: [], b: [] });
    expect(Date.now() - t0).toBeLessThan(500);
  });
});
