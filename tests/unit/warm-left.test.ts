import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Warmer, type WarmConfig } from '../../server/src/playback/warm';

// 22 Dec: The Batman was left for Lanterns on a Fire TV without a stop; its read-ahead (not only its fill) went on at full line speed.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1_000_000;
const mk = (cfg: Partial<WarmConfig> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'left-'));
  for (const f of ['a.mkv', 'b.mkv']) writeFileSync(join(root, f), 'x');
  const got = new Map<string, number>();
  const read = async (path: string, _off: number, len: number, signal: AbortSignal) => {
    let n = 0;
    while (n < len && !signal.aborted) { await sleep(2); n += Math.min(MB, len - n); }
    const k = path.slice(-5);
    got.set(k, (got.get(k) ?? 0) + n);
    return n;
  };
  const probes: number[] = [];
  const probe = async (_p: string, from: number, dur: number) => { probes.push(from + dur); return []; };
  const w = new Warmer({ roots: [root], pathMap: [['/media', root]], maxJobs: 2, chunkBytes: 4 * MB, cacheMaxBytes: 100_000 * MB, ffprobe: null, binSec: 2, fillStreams: 0, fillAfterSec: 90, fillPauseMs: 300, fillHoldMaxMs: 300, leftMs: 600, ...cfg }, { read, probe });
  return { w, got, probes };
};
// 0.1 MB a second of content: 90 s ahead is 9 MB
const input = (p: string) => ({ path: `/media/${p}`, sizeBytes: 40_000 * MB, durationSec: 400_000, startSec: 0, avgMbps: 0.8 });

describe('a play that was left without a stop', () => {
  it('stops reading ahead once a newer play runs, and carries on when it reports again', async () => {
    const { w, got } = mk();
    await w.start('a', input('a.mkv'));
    await sleep(150);
    expect(got.get('a.mkv')).toBeGreaterThan(9 * MB);
    await w.start('b', input('b.mkv'));
    await sleep(1800); // past the quiet of b's start, past leftMs, past one more wake
    const at = got.get('a.mkv')!;
    await sleep(700);
    expect(got.get('a.mkv')).toBe(at);
    expect(got.get('b.mkv')).toBeGreaterThan(9 * MB); // the one being watched reads on
    w.position('a', 1);
    await sleep(300);
    expect(got.get('a.mkv')).toBeGreaterThan(at);
    w.stopAll();
  });
  it('two plays that both report keep reading', async () => {
    const { w, got } = mk();
    await w.start('a', input('a.mkv'));
    await w.start('b', input('b.mkv'));
    for (let i = 0; i < 8; i++) { await sleep(250); w.position('a', i / 10); w.position('b', i / 10); }
    const [a, b] = [got.get('a.mkv')!, got.get('b.mkv')!];
    await sleep(300);
    expect(got.get('a.mkv')).toBeGreaterThan(a);
    expect(got.get('b.mkv')).toBeGreaterThan(b);
    w.stopAll();
  });
  it('a play with too little in hand is never held', async () => {
    const { w, got } = mk({ fillAfterSec: 1e9 });
    await w.start('a', input('a.mkv'));
    await w.start('b', input('b.mkv'));
    await sleep(200);
    const at = got.get('a.mkv')!;
    await sleep(200);
    expect(got.get('a.mkv')).toBeGreaterThan(at);
    w.stopAll();
  });
  it('gives way while somebody waits for a new title, then carries on', async () => {
    const { w, got } = mk();
    await w.start('a', input('a.mkv'));
    await sleep(500);
    w.hush(900);
    await sleep(100);
    const at = got.get('a.mkv')!;
    expect(at).toBeGreaterThan(9 * MB);
    await sleep(500);
    expect(got.get('a.mkv')).toBe(at);
    await sleep(1600);
    expect(got.get('a.mkv')).toBeGreaterThan(at);
    w.stopAll();
  });
  it('the bytes a direct play takes stand in for reports that never come, and never override reports that do', async () => {
    const root = mkdtempSync(join(tmpdir(), 'took-'));
    writeFileSync(join(root, 'a.mkv'), 'x');
    let now = 1_000_000;
    const w = new Warmer({ roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: 4 * MB, cacheMaxBytes: 1, ffprobe: null, binSec: 2, fillStreams: 0 }, { read: async () => 0, probe: async () => [], now: () => now });
    await w.start('a', input('a.mkv'));
    w.took('a', 50 * MB);
    expect(w.playheadByte('a')).toBe(0); // reports may still come
    now += 60_000;
    w.took('a', 50 * MB);
    expect(w.playheadByte('a')).toBe(50 * MB);
    w.position('a', 10);
    const at = w.playheadByte('a');
    w.took('a', 80 * MB);
    expect(w.playheadByte('a')).toBe(at);
    w.stopAll();
  });
  it('packet sizes are measured for the start plan only: not once the picture runs, and at most 15 minutes of it', async () => {
    const { w, probes } = mk();
    await w.start('a', input('a.mkv'));
    await sleep(500);
    expect(Math.max(...probes)).toBeLessThan(3600);
    const n = probes.length;
    expect(n).toBeGreaterThan(0);
    w.position('a', 1);
    await sleep(300);
    expect(probes.length).toBe(n);
    w.stopAll();
  });
});
