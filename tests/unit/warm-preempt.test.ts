import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Warmer, type WarmConfig } from '../../server/src/playback/warm';

// 12 Dec: jumps took 4-7 s while whole-title fills kept pulling the line (a cold 16 MB read took 4-8 s beside them). A play
// starting or jumping now stops every fill's reads in flight and holds the fills for fillPauseMs.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1_000_000;

const mk = (cfg: Partial<WarmConfig> = {}, now?: () => number) => {
  const root = mkdtempSync(join(tmpdir(), 'pre-'));
  writeFileSync(join(root, 'a.mkv'), 'x');
  writeFileSync(join(root, 'b.mkv'), 'x');
  /** every read: path, offset, bytes delivered, whether it was cut short */
  const reads: { path: string; off: number; n: number; cut: boolean }[] = [];
  // a slow reader that honours the signal: 1 MB per 5 ms
  const read = async (path: string, off: number, len: number, signal: AbortSignal) => {
    let n = 0;
    while (n < len && !signal.aborted) {
      await sleep(5);
      n += Math.min(MB, len - n);
    }
    reads.push({ path, off, n, cut: signal.aborted });
    return n;
  };
  const w = new Warmer({ roots: [root], pathMap: [['/media', root]], maxJobs: 2, chunkBytes: 4 * MB, cacheMaxBytes: 10_000 * MB, ffprobe: null, binSec: 2, fillStreams: 2, fillAfterSec: 0, fillPauseMs: 400, fillHoldMaxMs: 400, ...cfg }, { read, now });
  return { w, reads };
};
const input = (p: string) => ({ path: `/media/${p}`, sizeBytes: 40_000 * MB, durationSec: 4000, startSec: 2000, avgMbps: 0.8 });

describe('plays come before whole-title fills', () => {
  it('a jump cuts the fill reads in flight short and holds the fill', async () => {
    const { w, reads } = mk({ fillPauseMs: 1500, fillHoldMaxMs: 1500 });
    await w.start('p', input('a.mkv'));
    await sleep(1900); // past the start quiet: the fill is running
    expect(w.filledBytes('p')).toBeGreaterThan(0);
    const before = reads.length;
    w.position('p', 500);
    await sleep(30);
    // the fill reads that were in flight ended at once, cut short
    expect(reads.slice(before).filter((r) => r.cut).length).toBeGreaterThanOrEqual(2);
    const at = w.filledBytes('p');
    await sleep(250);
    expect(w.filledBytes('p')).toBe(at); // held
    await sleep(1600);
    expect(w.filledBytes('p')).toBeGreaterThan(at); // and back after the quiet
    w.stop('p');
  });

  it('holds its own fill even when the clock ticks inside the jump (13 Dec flake: jumpedAt and holdAt read 1 ms apart)', async () => {
    let tick = 0;
    const { w } = mk({ fillPauseMs: 1500, fillHoldMaxMs: 1500 }, () => Date.now() + tick++); // every reading of the clock is 1 ms later
    await w.start('p', input('a.mkv'));
    await sleep(1900);
    expect(w.filledBytes('p')).toBeGreaterThan(0);
    w.position('p', 500);
    await sleep(30);
    const at = w.filledBytes('p');
    await sleep(250);
    expect(w.filledBytes('p')).toBe(at);
    w.stop('p');
  });

  it("another play starting holds this play's fill", async () => {
    const { w } = mk({ fillPauseMs: 1500, fillHoldMaxMs: 1500 });
    await w.start('p', input('a.mkv'));
    await sleep(1900);
    await w.start('q', input('b.mkv'));
    await sleep(30);
    const at = w.filledBytes('p');
    await sleep(250);
    expect(w.filledBytes('p')).toBe(at);
    await sleep(1600);
    expect(w.filledBytes('p')).toBeGreaterThan(at);
    w.stopAll();
  });

  it("a jump whose first picture piece is slow keeps the other plays' fills held until it is back", async () => {
    const { w } = mk({ fillHoldMaxMs: 5000 });
    await w.start('p', input('a.mkv'));
    await sleep(900);
    await w.start('q', input('b.mkv'));
    await sleep(900);
    w.requestAt('q', 3500, true); // q jumps: its first picture piece is a slow cold read
    await sleep(30);
    const at = w.filledBytes('p');
    await sleep(700); // past fillPauseMs, the piece is still not back
    expect(w.filledBytes('p')).toBe(at);
    w.requestAt('q', 3500, true); // the player asks again for the same piece (a retry): still not served
    await sleep(100);
    expect(w.filledBytes('p')).toBe(at);
    w.requestAt('q', 3503, true); // the next piece: the first one is in
    await sleep(900); // the short grace, then p goes on
    expect(w.filledBytes('p')).toBeGreaterThan(at);
    w.stopAll();
  });

  it('the hold ends at fillHoldMaxMs even if no picture request comes (a direct play)', async () => {
    const { w } = mk({ fillHoldMaxMs: 2500 });
    await w.start('p', input('a.mkv'));
    await sleep(2800);
    const at0 = w.filledBytes('p');
    expect(at0).toBeGreaterThan(0);
    await w.start('q', input('b.mkv'));
    await sleep(30);
    const at = w.filledBytes('p');
    await sleep(700); // past fillPauseMs, no picture request: still held
    expect(w.filledBytes('p')).toBe(at);
    await sleep(2200);
    expect(w.filledBytes('p')).toBeGreaterThan(at);
    w.stopAll();
  });

  it('a jump stops the read-ahead reading the old stretch', async () => {
    const { w, reads } = mk({ fillStreams: 0, chunkBytes: 400 * MB });
    await w.start('p', input('a.mkv'));
    await sleep(50);
    w.position('p', 3500);
    await sleep(60);
    const old = reads.find((r) => r.off < 25_000 * MB);
    expect(old?.cut).toBe(true);
    await sleep(100);
    expect(w.playheadByte('p')).toBeGreaterThan(30_000 * MB);
    w.stop('p');
  });
});
