import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addRange, resumeFrom, Warmer } from '../../server/src/playback/warm';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1_000_000;

describe('warm ranges', () => {
  it('addRange merges overlapping and touching ranges and keeps them sorted', () => {
    let r: [number, number][] = [];
    r = addRange(r, 0, 10);
    r = addRange(r, 30, 40);
    r = addRange(r, 10, 20);
    expect(r).toEqual([[0, 20], [30, 40]]);
    r = addRange(r, 15, 35);
    expect(r).toEqual([[0, 40]]);
  });
  it('resumeFrom continues after the covered stretch holding the playhead, else at the playhead (aligned)', () => {
    const r: [number, number][] = [[0, 100], [500, 700]];
    expect(resumeFrom(r, 50, 8)).toBe(100);
    expect(resumeFrom(r, 600, 8)).toBe(700);
    expect(resumeFrom(r, 300, 8)).toBe(296);
  });
});

describe('Warmer follows a seek', () => {
  const mk = () => {
    const root = mkdtempSync(join(tmpdir(), 'warm-'));
    writeFileSync(join(root, 'a.mkv'), 'x');
    const reads: [number, number][] = [];
    const w = new Warmer(
      { roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: MB, cacheMaxBytes: 4 * MB, ffprobe: null, binSec: 2 },
      { read: async (_p, off, len) => (reads.push([off, len]), await sleep(3), len) },
    );
    return { w, reads };
  };
  const input = { path: '/media/a.mkv', sizeBytes: 1000 * MB, durationSec: 1000, startSec: 100, avgMbps: 8 };

  it('a jump far ahead moves the read-ahead there (nothing keeps reading at the old spot)', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    await sleep(80);
    const before = reads.length;
    w.position('p', 700); // seek to 70 % of the file
    await sleep(120);
    const after = reads.slice(before);
    expect(after.some(([off]) => off >= 690 * MB && off <= 720 * MB)).toBe(true);
    expect(after.filter(([off]) => off < 400 * MB).length).toBeLessThanOrEqual(1); // at most the chunk that was already in flight
    w.stop('p');
  });
  it('a jump back before the start is read too', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    await sleep(60);
    const before = reads.length;
    w.position('p', 20);
    await sleep(120);
    expect(reads.slice(before).some(([off]) => off >= 15 * MB && off <= 45 * MB)).toBe(true);
    w.stop('p');
  });
  it('a seek into a stretch that was already read skips it and continues after it', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    await sleep(60);
    const covered = Math.max(...reads.map(([o, l]) => o + l));
    w.position('p', 100 + ((covered - 100 * MB) / MB / 2) * 1); // inside the stretch, within a few seconds of the start
    await sleep(60);
    // nothing is read twice
    const seen = new Set<number>();
    for (const [off] of reads) {
      expect(seen.has(off)).toBe(false);
      seen.add(off);
    }
    w.stop('p');
  });
  it('the chunk follows the measured rate but stays within half and four times the configured size', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    await sleep(80);
    for (const [, len] of reads) {
      expect(len).toBeGreaterThanOrEqual(MB / 2);
      expect(len).toBeLessThanOrEqual(4 * MB);
    }
    w.stop('p');
  });
});
