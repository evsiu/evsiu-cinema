// Round 8 — head store v2 (page-cache-first files + pinned tier, steered by the memory controller) and the warmer's
// cold-start Cues read.
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../server/src/config';
import { HeadStore, pickAdvisor, type CacheAdvisor, type HeadCandidate, type MemGovernor } from '../../server/src/playback/headstore';
import { Warmer, warmConfigFromEnv } from '../../server/src/playback/warm';

const MiB = 1024 * 1024;
const mkFile = (bytes: number) => {
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-remote-'));
  const f = join(dir, 'film.mkv');
  const buf = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i++) buf[i] = (i * 31 + 7) & 255;
  writeFileSync(f, buf);
  return { f, buf };
};
const cand = (f: string, size: number, reason: HeadCandidate['reason'], mbps = 0.25): HeadCandidate => ({ path: f, sizeBytes: size, durationSec: 60, avgMbps: mbps, peakMbps: mbps, reason, container: 'mkv' });
const collect = async (r: Readable) => {
  const parts: Buffer[] = [];
  for await (const c of r) parts.push(c as Buffer);
  return Buffer.concat(parts);
};

class FakeMem implements MemGovernor {
  private fns = new Set<() => void>();
  constructor(public budget: number, public prefetch = true, public mode: 'steady' | 'stop' = 'steady') {}
  onChange(fn: () => void) {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
  set(budget: number, prefetch = this.prefetch) {
    this.budget = budget;
    this.prefetch = prefetch;
    this.mode = prefetch ? 'steady' : 'stop';
    for (const f of this.fns) f();
  }
  snapshot() {
    return { enabled: true, mode: this.mode, budgetBytes: this.budget, prefetch: this.prefetch, headroomBytes: null, psiSome10: 0, cgroups: [], floorBytes: 0, shrinks: 0, updatedAt: 0, errors: [] };
  }
}

const fakeAdvisor = () => {
  const log: string[] = [];
  const a: CacheAdvisor = { name: 'fake', willneed: async (f) => void log.push(`will ${f.split('/').pop()}`), dontneed: async (f) => (log.push(`dont ${f.split('/').pop()}`), true) };
  return { a, log };
};

const until = async (pred: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!pred()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('config: no /dev/shm default any more', () => {
  it('HEADSTORE_DIR defaults to a directory under CACHE_DIR (disk), pinned tier 2 GB, deploy env names read', () => {
    const c = loadConfig({ CACHE_DIR: '/cache' });
    expect(c.headStore.dir).toBe('/cache/heads');
    expect(c.headStore.dir).not.toMatch(/^\/dev\/shm/);
    expect(c.headStore.pinnedGb).toBe(2);
    expect(c.headStore.pinnedDir).toBeUndefined();
    const d = loadConfig({ HEADSTORE_DIR: '/heads', HEADSTORE_GB: '200', HEADSTORE_PINNED_DIR: '/heads-pinned', HEADSTORE_PINNED_GB: '2', MEM_FLOOR_GB: '12', MEM_MEMINFO: '/host/meminfo', MEM_HOST_MEMINFO: '/host-stats/meminfo', MEM_PSI: '/host-cgroup/memory.pressure' });
    expect(d.headStore).toMatchObject({ dir: '/heads', maxGb: 200, pinnedDir: '/heads-pinned', pinnedGb: 2 });
    expect(d.mem).toMatchObject({ floorBytes: 12 * 1024 ** 3, meminfo: '/host/meminfo', hostMeminfo: '/host-stats/meminfo', psi: '/host-cgroup/memory.pressure' });
    expect(d.mem.params.maxBytes).toBe(200e9);
  });
});

describe('head store v2', () => {
  it('fills head and tail in parallel (both reads in flight at once)', async () => {
    const { f, buf } = mkFile(4 * MiB);
    let inFlight = 0;
    let maxInFlight = 0;
    const read = (_l: string, start: number, end: number) =>
      Readable.from(
        (async function* () {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 40));
          yield buf.subarray(start, end + 1);
          inFlight--;
        })(),
      );
    const h = new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes: 1e9, headSec: 45, tailBytes: MiB }, { localPath: async (p) => p, read, advisor: fakeAdvisor().a });
    const e = await h.ensure(cand(f, buf.length, 'focus'));
    expect(await h.whenReady(e!.id)).toBeTruthy();
    expect(maxInFlight).toBe(2);
  });

  it('a title that left the NAS: its head and tail go at once; a mount outage (nothing resolves) drops nothing; restart leftovers go after HEAD_ORPHAN_H', async () => {
    const a1 = mkFile(2 * MiB), b1 = mkFile(2 * MiB);
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-heads-'));
    const gone = new Set<string>();
    let now = Date.now();
    const h = new HeadStore({ dir, maxBytes: 1e9, headSec: 45, tailBytes: 512 * 1024 }, { localPath: async (p) => (gone.has(p) || gone.has('*') ? null : p), advisor: fakeAdvisor().a, now: () => now });
    await h.consider([cand(a1.f, 2 * MiB, 'continue'), cand(b1.f, 2 * MiB, 'continue')]);
    await until(() => h.list().length === 2 && h.list().every((e) => e.state === 'ready'));
    const idA = h.list().find((e) => e.path === a1.f)!.id;
    gone.add('*');
    expect(await h.dropGone()).toBe(0);
    expect(h.list().length).toBe(2);
    gone.clear();
    gone.add(a1.f);
    expect(await h.dropGone()).toBeGreaterThan(0);
    expect(h.list().map((e) => e.path)).toEqual([b1.f]);
    expect(readdirSync(dir).some((x) => x.startsWith(idA))).toBe(false);
    // a restart: b1's files are leftovers until a candidate asks for them again; after HEAD_ORPHAN_H nobody did, so they go
    const h2 = new HeadStore({ dir, maxBytes: 1e9, headSec: 45, tailBytes: 512 * 1024 }, { localPath: async (p) => p, advisor: fakeAdvisor().a, now: () => now });
    await h2.dropGone();
    expect(readdirSync(dir).length).toBe(2);
    now += 25 * 3600_000;
    expect(await h2.dropGone()).toBeGreaterThan(0);
    expect(readdirSync(dir).length).toBe(0);
  });

  it('files survive a restart: partial fills are removed, complete ones re-adopted without reading again', async () => {
    const { f, buf } = mkFile(3 * MiB);
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-heads-'));
    const a = new HeadStore({ dir, maxBytes: 1e9, headSec: 45, tailBytes: MiB }, { localPath: async (p) => p, advisor: fakeAdvisor().a });
    const e = await a.ensure(cand(f, buf.length, 'continue'));
    await a.whenReady(e!.id);
    writeFileSync(join(dir, `${'0'.repeat(24)}.head.part`), 'x');
    let reads = 0;
    const b = new HeadStore({ dir, maxBytes: 1e9, headSec: 45, tailBytes: MiB }, { localPath: async (p) => p, advisor: fakeAdvisor().a, read: () => (reads++, Readable.from([Buffer.alloc(0)])) });
    await b.consider([cand(f, buf.length, 'continue')]);
    const got = b.byId(e!.id)!;
    expect(got.state).toBe('ready');
    expect(got.adopted).toBe(true);
    expect(reads).toBe(0);
    expect(b.stats.adopted).toBe(1);
    expect(readdirSync(dir).some((x) => x.endsWith('.part'))).toBe(false);
    const s = b.serve(got, { start: 0, end: 99 }, async () => null)!;
    expect((await collect(s.body)).equals(buf.subarray(0, 100))).toBe(true);
  });

  it('keeps warm only what fits the controller budget (by priority); a shrink advises the rest out, a burst reads them back', async () => {
    const files = [mkFile(2 * MiB), mkFile(2 * MiB), mkFile(2 * MiB)];
    const mem = new FakeMem(1e12);
    const { a, log } = fakeAdvisor();
    const h = new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes: 1e9, headSec: 45, tailBytes: 512 * 1024 }, { localPath: async (p) => p, mem, advisor: a });
    await h.consider([cand(files[0].f, 2 * MiB, 'continue'), cand(files[1].f, 2 * MiB, 'next-episode'), cand(files[2].f, 2 * MiB, 'mylist')]);
    await until(() => h.list().every((e) => e.state === 'ready'));
    await h.reconcile();
    expect(h.warmBytes).toBe(h.list().reduce((n, e) => n + e.headBytes + e.tailBytes, 0));
    const per = h.list()[0].headBytes + h.list()[0].tailBytes;
    mem.set(per * 1.5); // room for one
    await h.reconcile();
    const warm = h.list().filter((e) => e.warm);
    expect(warm.map((e) => e.reasons[0])).toEqual(['continue']);
    expect(log.filter((l) => l.startsWith('dont')).length).toBe(4); // 2 entries × head + tail
    expect(h.stats.droppedBytes).toBe(2 * per);
    log.length = 0;
    mem.set(per * 10);
    await h.reconcile();
    await until(() => h.list().every((e) => e.warm));
    expect(log.filter((l) => l.startsWith('will')).length).toBe(4);
    // a periodic re-warm re-reads the set when calm
    log.length = 0;
    await h.rewarm();
    await until(() => h.list().every((e) => e.warm));
    expect(log.filter((l) => l.startsWith('will')).length).toBe(6);
  });

  it('prefetch off (PSI ≥ 5 %): a dwell does not fill; the playing title still does', async () => {
    const x = mkFile(2 * MiB);
    const y = mkFile(2 * MiB);
    const mem = new FakeMem(1e12, false, 'stop');
    const h = new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes: 1e9, headSec: 45, tailBytes: 256 * 1024 }, { localPath: async (p) => p, mem, advisor: fakeAdvisor().a });
    const focus = await h.ensure(cand(x.f, 2 * MiB, 'focus'));
    const play = await h.ensure(cand(y.f, 2 * MiB, 'playing'));
    await h.whenReady(play!.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.byId(focus!.id)).toBeUndefined();
    expect(h.list().find((e) => e.id === focus!.id)?.state).toBe('queued');
    mem.set(1e12, true);
    await h.consider([cand(x.f, 2 * MiB, 'focus')]);
    expect(await h.whenReady(focus!.id)).toBeTruthy();
  });

  it("a cold play's own file is filled after the start (playingDelayMs), not competing with the first frame", async () => {
    const x = mkFile(2 * MiB);
    let reads = 0;
    const h = new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes: 1e9, headSec: 45, tailBytes: 256 * 1024, playingDelayMs: 150 }, { localPath: async (p) => p, advisor: fakeAdvisor().a, read: (_l, s, e) => (reads++, Readable.from([x.buf.subarray(s, e + 1)])) });
    await h.consider([cand(x.f, 2 * MiB, 'playing')]);
    await new Promise((r) => setTimeout(r, 60));
    expect(reads).toBe(0);
    await until(() => h.list()[0]?.state === 'ready', 2000);
    expect(reads).toBe(2);
  });

  it('pinned tier: the playing title + the next one are copied to the pinned dir (within its size) and served from there', async () => {
    const play = mkFile(2 * MiB);
    const next = mkFile(2 * MiB);
    const other = mkFile(2 * MiB);
    const pinnedDir = mkdtempSync(join(tmpdir(), 'evsiu-pinned-'));
    let now = Date.now();
    const h = new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes: 1e9, headSec: 45, tailBytes: 256 * 1024, pinnedDir, pinnedBytes: 4 * MiB }, { localPath: async (p) => p, advisor: fakeAdvisor().a, now: () => now });
    await h.consider([cand(play.f, 2 * MiB, 'playing'), cand(next.f, 2 * MiB, 'next-episode'), cand(other.f, 2 * MiB, 'mylist')]);
    await until(() => h.list().every((e) => e.state === 'ready'));
    await h.reconcile();
    const pinned = h.list().filter((e) => e.pinned);
    expect(pinned.map((e) => e.reasons[0]).sort()).toEqual(['next-episode', 'playing']);
    expect(h.pinnedBytes).toBeLessThanOrEqual(4 * MiB);
    expect(readdirSync(pinnedDir).length).toBe(4);
    const pe = pinned.find((e) => e.reasons.includes('playing'))!;
    const s = h.serve(pe, { start: 0, end: 1023 }, async () => null)!;
    expect(s.tier).toBe('pinned');
    expect((await collect(s.body)).equals(play.buf.subarray(0, 1024))).toBe(true);
    // the 5-min candidate refresh doesn't list plays: the playing entry stays pinned while the film can still run
    await h.consider([cand(next.f, 2 * MiB, 'next-episode'), cand(other.f, 2 * MiB, 'mylist')]);
    await h.reconcile();
    expect(h.list().find((e) => e.id === pe.id)?.pinned).toBe(true);
    // 5 h later it is no longer "playing" → unpinned, the files on NVMe stay
    now += 5 * 3600_000;
    await h.consider([cand(next.f, 2 * MiB, 'next-episode'), cand(other.f, 2 * MiB, 'mylist')]);
    await h.reconcile();
    expect(h.list().find((e) => e.id === pe.id)?.pinned).toBe(false);
    expect(existsSync(join(pinnedDir, `${pe.id}.head`))).toBe(false);
    expect(existsSync(join(h.cfg.dir, `${pe.id}.head`))).toBe(true);
  });

  it('warming reads through one reusable buffer: the JS heap / ArrayBuffers do not grow with the cache', async () => {
    const big = mkFile(48 * MiB);
    const adv = await pickAdvisor('read');
    global.gc?.();
    const before = process.memoryUsage().arrayBuffers;
    for (let k = 0; k < 3; k++) await adv.willneed(big.f);
    const after = process.memoryUsage().arrayBuffers;
    expect(after - before).toBeLessThan(8 * MiB);
  });

  it('the advisor: GNU dd nocache when available (the drop is a real posix_fadvise DONTNEED), else read-only', async () => {
    const a = await pickAdvisor('auto');
    expect(['dd-nocache', 'vmtouch', 'read-only']).toContain(a.name);
    const { f } = mkFile(MiB);
    if (a.name !== 'read-only') expect(await a.dontneed(f)).toBe(true);
    expect((await pickAdvisor('read')).name).toBe('read-only');
  });
});

describe('warmer: cold-start Cues read', () => {
  const cfg = { ...warmConfigFromEnv({}), roots: [tmpdir()], tailBytes: 2 * MiB, chunkBytes: MiB };
  it('reads the last 2 MiB at once, in parallel with the sequential read from the start; not when the tail is local', async () => {
    const { f } = mkFile(16 * MiB);
    const calls: { offset: number; t: number }[] = [];
    const read = async (_p: string, offset: number, length: number) => {
      calls.push({ offset, t: Date.now() });
      await new Promise((r) => setTimeout(r, 20));
      return length;
    };
    const w = new Warmer(cfg, { read, probe: async () => [] });
    await w.start('a', { path: f, sizeBytes: 16 * MiB, durationSec: 100, startSec: 0, avgMbps: 1 });
    await until(() => calls.length >= 2);
    expect(calls.some((c) => c.offset === 14 * MiB)).toBe(true);
    // the tail read is among the first two reads (not queued behind the sequential job)
    expect(calls.slice(0, 2).map((c) => c.offset)).toContain(14 * MiB);
    await until(() => w.status('a')?.tailWarmMs != null);
    w.stop('a');
    calls.length = 0;
    await w.start('b', { path: f, sizeBytes: 16 * MiB, durationSec: 100, startSec: 0, avgMbps: 1, tailLocal: true });
    await until(() => calls.length >= 3);
    expect(calls.some((c) => c.offset === 14 * MiB)).toBe(false);
    w.stop('b');
  });
  it('under memory pressure (prefetch off) read-ahead stops at pressureAheadSec of content', async () => {
    const { f } = mkFile(MiB);
    let maxOffset = 0;
    const read = async (_p: string, offset: number, length: number) => {
      maxOffset = Math.max(maxOffset, offset + length);
      return length;
    };
    const w = new Warmer({ ...cfg, tailBytes: 0, pressureAheadSec: 8, cacheMaxBytes: 1e12 }, { read, probe: async () => [] });
    w.setMemory({ prefetch: false });
    // 8 Mbps × 8 s = 8 MB ahead at most (+ one chunk)
    await w.start('p', { path: f, sizeBytes: 500 * MiB, durationSec: 500, startSec: 0, avgMbps: 8 });
    await new Promise((r) => setTimeout(r, 150));
    expect(maxOffset).toBeLessThanOrEqual(8e6 + 2 * MiB);
    expect(maxOffset).toBeGreaterThan(4e6);
    w.stop('p');
  });
});
