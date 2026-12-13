// Resume window prefetch (Warmer.prefetchWindow) and the capped ingest prior (warmConfigFromEnv).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Warmer, fillBudgetBytes, warmConfigFromEnv } from '../../server/src/playback/warm';

const root = mkdtempSync(join(tmpdir(), 'evsiu-win-'));
const file = join(root, 'Movie.mkv');
writeFileSync(file, Buffer.alloc(1));
const SIZE = 10_000_000_000;
const DUR = 7200;
const cfg = { roots: [root], pathMap: [] as [string, string][], maxJobs: 2, chunkBytes: 8 * 1024 * 1024, cacheMaxBytes: 50e9, ffprobe: null, binSec: 2 };

function mk(mem?: { prefetch: boolean }) {
  const calls: { off: number; len: number }[] = [];
  const w = new Warmer(cfg, { read: async (_p, off, len) => { calls.push({ off, len }); return len; } });
  if (mem) w.setMemory(mem);
  return { w, calls };
}

describe('Warmer.prefetchWindow', () => {
  it('reads ~30 s of content (at least 16 MiB, at most 96 MiB) just before the resume point', async () => {
    const { w, calls } = mk();
    const n = await w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 3600, avgMbps: 20 });
    // 20 Mbps x 30 s = 75 MB
    expect(n).toBe(75_000_000);
    const start = calls[0].off;
    expect(start).toBeLessThan(SIZE / 2); // a little before the half-way point
    expect(start).toBeGreaterThan(SIZE / 2 - SIZE * 0.006);
    expect(calls.every((c) => c.len <= 8 * 1024 * 1024)).toBe(true);
    expect(calls.reduce((a, c) => a + c.len, 0)).toBe(75_000_000);
  });

  it('bounds the window: a 100 Mbps remux reads 96 MiB, a 2 Mbps file reads 16 MiB', async () => {
    const a = mk();
    expect(await a.w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 3000, avgMbps: 100 })).toBe(96 * 1024 * 1024);
    const b = mk();
    expect(await b.w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 3000, avgMbps: 2 })).toBe(16 * 1024 * 1024);
  });

  it('skips the first minute (the head store has it), unknown duration, memory pressure and files outside the roots', async () => {
    const { w, calls } = mk();
    expect(await w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 30, avgMbps: 20 })).toBe(0);
    expect(await w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: 0, resumeSec: 900, avgMbps: 20 })).toBe(0);
    expect(await w.prefetchWindow('/etc/passwd', { sizeBytes: SIZE, durationSec: DUR, resumeSec: 900, avgMbps: 20 })).toBe(0);
    const p = mk({ prefetch: false });
    expect(await p.w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 900, avgMbps: 20 })).toBe(0);
    expect(calls).toEqual([]);
    expect(p.calls).toEqual([]);
  });

  it('does not read the same 32 MiB bucket twice, and a failing read never throws', async () => {
    const { w, calls } = mk();
    const input = { sizeBytes: SIZE, durationSec: DUR, resumeSec: 1800, avgMbps: 20 };
    expect(await w.prefetchWindow(file, input)).toBeGreaterThan(0);
    const n = calls.length;
    expect(await w.prefetchWindow(file, { ...input, resumeSec: 1801 })).toBe(0);
    expect(calls.length).toBe(n);
    const bad = new Warmer(cfg, { read: async () => { throw new Error('EIO'); } });
    expect(await bad.prefetchWindow(file, input)).toBe(0);
  });

  it('only one window at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;
    const w = new Warmer(cfg, { read: async (_p, _o, len) => { entered = true; await gate; return len; } });
    const first = w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 1000, avgMbps: 20 });
    // wait until the first window is really reading (event-driven; a fixed 20 ms sleep was shorter than a loaded machine's hiccup)
    await vi.waitFor(() => expect(entered).toBe(true), { timeout: 5000, interval: 5 });
    expect(await w.prefetchWindow(file, { sizeBytes: SIZE, durationSec: DUR, resumeSec: 5000, avgMbps: 20 })).toBe(0);
    release();
    expect(await first).toBeGreaterThan(0);
  });
});

describe('ingest prior', () => {
  it('is capped at 60 Mbps by default (measured cold stream: 48-67), and WARM_PRIOR_CAP_MBPS moves the cap', () => {
    expect(warmConfigFromEnv({}).priorMbps).toBeLessThanOrEqual(60);
    expect(warmConfigFromEnv({ WARM_PRIOR_CAP_MBPS: '25' }).priorMbps).toBeLessThanOrEqual(25);
  });
});

describe('whole-title fill budget', () => {
  it('never takes more than a quarter of the mount cache, so one fill cannot push other titles out (13 Dec: 60 GB cache)', () => {
    expect(fillBudgetBytes({ VFS_CACHE_MAX_GB: '60' })).toBe(15e9);
    expect(fillBudgetBytes({ VFS_CACHE_MAX_GB: '200' })).toBe(24e9); // the old 24 GB cap still holds on a big cache
    expect(fillBudgetBytes({ VFS_CACHE_MAX_GB: '60', WARM_FILL_CACHE_SHARE: '0.5' })).toBe(24e9);
    expect(fillBudgetBytes({ VFS_CACHE_MAX_GB: '60', WARM_FILL_MAX_GB: '10' })).toBe(10e9);
    expect(warmConfigFromEnv({ VFS_CACHE_MAX_GB: '60' }).fillMaxBytes).toBe(15e9);
  });
});
