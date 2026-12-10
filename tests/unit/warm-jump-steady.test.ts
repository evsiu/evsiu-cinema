// With the keyframe index the playhead's byte no longer follows the average bitrate. requestAt worked the time back from that byte with
// the average, so on Project Hail Mary (10 Dec: 5447 s sits at 55.1 % of the file, not 58 %) every normal buffering request looked like
// a jump and the whole-title fill stayed paused for the whole play.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Warmer } from '../../server/src/playback/warm';

const size = 22.5e9;
const dur = 9392;
/** measured: time (s) -> share of the file */
const spots: [number, number][] = [[0, 0], [3381, 0.335], [5447, 0.551], [7936, 0.839], [dur, 1]];

/** a number as 8 bytes, big-endian */
const u64 = (n: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(Math.floor(n / 2 ** 32), 0);
  b.writeUInt32BE(Math.floor(n) % 2 ** 32, 4);
  return b;
};
/** an EBML element: id bytes, 8-byte size, body */
const el = (id: number[], body: Buffer): Buffer => {
  const len = u64(body.length);
  len[0] = 0x01;
  return Buffer.concat([Buffer.from(id), len, body]);
};
const CUES = [0x1c, 0x53, 0xbb, 0x6b];
const points: Buffer[] = [];
for (let s = 0; s < dur; s += 4) {
  const i = spots.findIndex((p) => p[0] > s);
  const [a, b] = [spots[i - 1], spots[i]];
  const at = size * (a[1] + ((b[1] - a[1]) * (s - a[0])) / (b[0] - a[0]));
  points.push(el([0xbb], Buffer.concat([el([0xb3], u64(s * 1000)), el([0xb7], el([0xf1], u64(at)))])));
}
/** where the Cues sit, from the segment's data start */
const cuesAt = 4096;
const seek = el([0x11, 0x4d, 0x9b, 0x74], el([0x4d, 0xbb], Buffer.concat([el([0x53, 0xab], Buffer.from(CUES)), el([0x53, 0xac], u64(cuesAt))])));
const file = Buffer.concat([
  el([0x1a, 0x45, 0xdf, 0xa3], Buffer.alloc(0)),
  Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), // Segment, unknown size
  seek,
  Buffer.alloc(cuesAt - seek.length),
  el(CUES, Buffer.concat(points)),
]);

describe('normal play after a jump, in a file with an uneven bitrate', () => {
  it.each([3381, 5447, 7936])('buffering around %i s is never taken for a jump; a real one still is', async (at) => {
    const root = mkdtempSync(join(tmpdir(), 'steady-'));
    writeFileSync(join(root, 'a.mkv'), 'x');
    const w = new Warmer(
      { roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: 8e6, cacheMaxBytes: 4e8, ffprobe: null, binSec: 2 },
      { read: async (_p, _o, len) => (await new Promise((r) => setTimeout(r, 5)), len), readBytes: async (_p, off, len) => file.subarray(off, off + len) },
    );
    await w.start('p', { path: '/media/a.mkv', sizeBytes: size, durationSec: dur, startSec: 120, avgMbps: 19.16 });
    await new Promise((r) => setTimeout(r, 30)); // the index is read
    w.requestAt('p', at);
    const real = spots.find((p) => p[0] === at)![1] * size;
    expect(Math.abs(w.playheadByte('p')! - real)).toBeLessThan(20e6); // the index is in use, not the average
    const moved = vi.spyOn(w, 'position');
    for (let s = 0; s < 300; s += 10) {
      w.position('p', at + s);
      moved.mockClear();
      for (const ahead of [0, 4, 60, 100, 150]) w.requestAt('p', at + s + ahead);
      expect(moved).not.toHaveBeenCalled();
    }
    w.requestAt('p', 1000);
    expect(moved).toHaveBeenCalledTimes(1);
    w.stop('p');
  });
});
