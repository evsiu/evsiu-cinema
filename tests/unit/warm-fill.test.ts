import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Warmer, type WarmConfig } from '../../server/src/playback/warm';

// Whole-title fill: a jump anywhere should land on bytes rclone already holds (Frankenweenie, 10 Dec: jumps into parts not yet
// read waited ~2 s for Usenet each, on top of the conversion restart).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1_000_000;
const covered = (reads: [number, number][], size: number) => {
  const r = [...reads].sort((a, b) => a[0] - b[0]);
  let at = 0;
  for (const [o, l] of r) {
    if (o > at) return at;
    at = Math.max(at, o + l);
  }
  return Math.min(at, size);
};

const mk = (cfg: Partial<WarmConfig> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'fill-'));
  writeFileSync(join(root, 'a.mkv'), 'x');
  const reads: [number, number][] = [];
  const w = new Warmer(
    { roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: MB, cacheMaxBytes: 10 * MB, ffprobe: null, binSec: 2, fillStreams: 2, fillAfterSec: 0, fillPauseMs: 300, ...cfg },
    { read: async (_p, off, len) => (reads.push([off, len]), await sleep(1), len) },
  );
  return { w, reads };
};
const input = { path: '/media/a.mkv', sizeBytes: 400 * MB, durationSec: 4000, startSec: 2000, avgMbps: 0.8 };

describe('whole-title fill', () => {
  it('reads every byte of a title that fits, ahead of the playhead first, then behind', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    for (let i = 0; i < 200 && covered(reads, input.sizeBytes) < input.sizeBytes; i++) await sleep(20);
    expect(covered(reads, input.sizeBytes)).toBe(input.sizeBytes);
    // ahead before behind: the end of the file was reached before the start of it
    const firstEnd = reads.findIndex(([o, l]) => o + l >= input.sizeBytes);
    const firstStart = reads.findIndex(([o]) => o < MB);
    expect(firstEnd).toBeLessThan(firstStart);
    // nothing read twice
    const total = reads.reduce((a, [, l]) => a + l, 0);
    expect(total).toBeLessThanOrEqual(input.sizeBytes + 8 * MB);
    w.stop('p');
  });

  it('a file larger than the budget gets a window around the playhead', async () => {
    const { w, reads } = mk({ fillMaxBytes: 100 * MB });
    await w.start('p', input);
    await sleep(800);
    expect(reads.every(([o, l]) => o >= 170 * MB && o + l <= 290 * MB)).toBe(true);
    expect(reads.reduce((a, [, l]) => a + l, 0)).toBeGreaterThan(90 * MB);
    w.stop('p');
  });

  it('waits until the read-ahead is far enough ahead, and pauses after a jump', async () => {
    const slow = mk({ fillAfterSec: 1e9 });
    await slow.w.start('p', input);
    await sleep(200);
    // only the read-ahead ran: everything read is contiguous from the start position
    const start = Math.min(...slow.reads.map(([o]) => o));
    expect(start).toBeGreaterThan(190 * MB);
    expect(slow.w.filledBytes('p')).toBe(0);
    slow.w.stop('p');

    const { w } = mk({ fillPauseMs: 400, fillHoldMaxMs: 400 });
    await w.start('p', { ...input, sizeBytes: 40_000 * MB }); // too big to finish during the test
    await sleep(100);
    w.position('p', 500);
    const at = w.filledBytes('p');
    await sleep(200);
    expect(w.filledBytes('p')).toBeLessThanOrEqual(at + 8 * MB); // at most reads already in flight
    await sleep(600);
    expect(w.filledBytes('p')).toBeGreaterThan(at + 8 * MB);
    w.stop('p');
  });

  it('a test play (noFill) gets only its read-ahead, never the whole title', async () => {
    const { w, reads } = mk();
    await w.start('p', { ...input, noFill: true });
    await sleep(400);
    expect(w.filledBytes('p')).toBe(0);
    expect(Math.min(...reads.map(([o]) => o))).toBeGreaterThan(190 * MB);
    w.position('p', 2010);
    await sleep(200);
    expect(w.filledBytes('p')).toBe(0);
    w.stop('p');
  });

  it('off with 0 streams; stop ends it', async () => {
    const { w } = mk({ fillStreams: 0 });
    await w.start('p', input);
    await sleep(200);
    expect(w.filledBytes('p')).toBe(0);
    w.stop('p');
  });

  it('stops filling when nobody reports the play (no stop came), and goes on at the next report', async () => {
    const slowRead = { read: async (_p: string, off: number, len: number) => (reads.push([off, len]), await sleep(20), len) };
    const root = mkdtempSync(join(tmpdir(), 'fill-'));
    writeFileSync(join(root, 'a.mkv'), 'x');
    const reads: [number, number][] = [];
    const w = new Warmer({ roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: MB, cacheMaxBytes: 10 * MB, ffprobe: null, binSec: 2, fillStreams: 2, fillAfterSec: 0, fillPauseMs: 0, fillIdleMs: 300 }, slowRead);
    await w.start('p', input);
    await sleep(900);
    const atIdle = w.filledBytes('p');
    expect(atIdle).toBeGreaterThan(0);
    expect(atIdle).toBeLessThan(input.sizeBytes);
    await sleep(400);
    expect(w.filledBytes('p')).toBeLessThanOrEqual(atIdle + 8 * MB); // stopped (reads in flight may finish)
    w.position('p', 2000);
    await sleep(250);
    expect(w.filledBytes('p')).toBeGreaterThan(atIdle + 8 * MB);
    w.stop('p');
  });
});
