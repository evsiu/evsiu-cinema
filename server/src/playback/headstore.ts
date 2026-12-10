// The head store (v2, page-cache-first): the first ≈45 s (at the file's peak bitrate) and the last 32 MB (MKV Cues /
// seek index) of the files people are about to play, kept as files on the NVMe cache volume (HEADSTORE_DIR) and warmed
// into the kernel's page cache. A play that starts from them never waits for Usenet: the stream proxy serves bytes
// [0, head) and the tail from here and splices the rest from Jellyfin (which reads through rclone, where the BFF's
// warmer is already reading ahead). See SIMULATION.md for what it buys per content class and line.
//
// Why files + page cache and not tmpfs (round 5 kept 24 GB in /dev/shm): tmpfs is shared memory — the kernel cannot
// drop it under pressure, only swap it or OOM-kill (deploy/MEMORY.md measured exactly that). Page cache is dropped
// instantly and automatically when anything else needs the RAM, and on a hit it reads at RAM speed. How much the store
// keeps warm is steered by the memory controller (memctl.ts): it bursts into idle RAM and shrinks — dropping our pages
// first (posix_fadvise DONTNEED, see CacheAdvisor) — at the first sign of memory pressure. Files survive a restart and
// are re-adopted; the disk budget is HEADSTORE_GB.
//
// Two RAM tiers:
//   - warm (page cache, elastic): the highest-priority ready entries whose sizes fit the controller's budget
//   - pinned (tmpfs, HEADSTORE_PINNED_DIR, HEADSTORE_PINNED_GB = 2): the title playing now + the very next one, so a
//     pressure spike mid-film cannot push the start of the next episode out
//
// Candidates come from every profile's Up Next / Continue Watching, next episodes, the top of My List, the hero, and
// whatever title someone dwells on for 300 ms. Eviction (disk) is "LRU by score": the lowest score × recency first.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { headBytesFor } from '../../../shared/sim/startpath';
import type { Config } from '../config';
import { MemController, type MemSnapshot } from './memctl';

export type HeadReason = 'playing' | 'focus' | 'continue' | 'next-episode' | 'mylist' | 'hero' | 'rewatch';

/** base scores; a candidate's score is this × profile weight (more profiles watching → higher) */
const REASON_SCORE: Record<HeadReason, number> = { playing: 10, focus: 6, continue: 4, 'next-episode': 3.5, rewatch: 2.5, hero: 1.5, mylist: 1 };

/** a proven source (watched fault-free, or verified) is the safest thing to keep warm: its score is multiplied by this (HEAD_PROVEN_BOOST, default 1.5) */
export const provenBoost = (env: NodeJS.ProcessEnv = process.env): number => (Number(env.HEAD_PROVEN_BOOST) >= 1 ? Number(env.HEAD_PROVEN_BOOST) : 1.5);

/** reasons that make an entry "the very next thing" for the pinned tier */
const NEXT_REASONS: HeadReason[] = ['next-episode', 'focus', 'continue'];

export interface HeadCandidate {
  /** the file path as Jellyfin reports it (MediaSource.Path) */
  path: string;
  sizeBytes: number;
  durationSec: number;
  avgMbps: number;
  /** busiest stretch, if probed; else 1.6 × average (capped at 120) */
  peakMbps?: number;
  container?: string;
  reason: HeadReason;
  score?: number;
  itemId?: string;
  title?: string;
  /** the file is a proven source (server/src/pipeline/proven.ts) */
  proven?: boolean;
}

export interface HeadEntry {
  id: string;
  path: string;
  local: string;
  sizeBytes: number;
  headBytes: number;
  tailBytes: number;
  contentType: string;
  score: number;
  reasons: HeadReason[];
  lastUsed: number;
  state: 'queued' | 'filling' | 'ready' | 'error';
  filledAt?: number;
  fillMs?: number;
  hits: number;
  itemId?: string;
  title?: string;
  error?: string;
  /** believed to be in the page cache (we read or wrote it and have not advised it away) */
  warm: boolean;
  /** a copy sits in the pinned tmpfs tier */
  pinned: boolean;
  /** found complete on disk after a restart */
  adopted?: boolean;
  /** a cold play's own file: filled after the start, from rclone's cache, so it never competes with the first frame */
  notBefore?: number;
  /** when it was last a "playing" candidate (it stays "playing" — pinned, never evicted — for PLAYING_HOLD_MS) */
  playingAt?: number;
}

/** a play keeps its entry "playing" this long after the last /api/play (the candidate refresh doesn't know about plays) */
const PLAYING_HOLD_MS = 4 * 3600_000;

/** how the store tells the kernel what it wants in RAM */
export interface CacheAdvisor {
  name: string;
  /** bring a file into the page cache */
  willneed(file: string): Promise<void>;
  /** drop a file's clean pages from the page cache; false when this advisor cannot */
  dontneed(file: string): Promise<boolean>;
}

/** WILLNEED by reading (sequential, one reusable 1 MiB buffer — no anonymous memory grows with the cache) */
async function readThrough(file: string, buf: Buffer): Promise<void> {
  const fh = await open(file, 'r');
  try {
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      pos += bytesRead;
    }
  } finally {
    await fh.close();
  }
}

const run = (bin: string, args: string[]) =>
  new Promise<boolean>((resolve) => execFile(bin, args, { timeout: 10_000 }, (err) => resolve(!err)));

/**
 * Pick the advisor. Node has no posix_fadvise; GNU coreutils `dd if=F iflag=nocache count=0` calls
 * posix_fadvise(POSIX_FADV_DONTNEED) on the whole file (documented in `info dd`), and `vmtouch -e` does the same.
 * Busybox dd (Alpine's default) has no `nocache`: then DONTNEED is a no-op and the kernel's LRU does the dropping
 * (still safe — page cache is always reclaimable — only less targeted). The image should `apk add coreutils`.
 */
export async function pickAdvisor(kind = 'auto'): Promise<CacheAdvisor> {
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const base = { willneed: (f: string) => readThrough(f, buf) };
  const dd: CacheAdvisor = { name: 'dd-nocache', ...base, dontneed: (f) => run('dd', [`if=${f}`, 'iflag=nocache', 'count=0', 'status=none']) };
  const vmtouch: CacheAdvisor = { name: 'vmtouch', ...base, dontneed: (f) => run('vmtouch', ['-q', '-e', f]) };
  const read: CacheAdvisor = { name: 'read-only', ...base, dontneed: async () => false };
  if (kind === 'read' || kind === 'none') return read;
  if (kind === 'dd') return dd;
  if (kind === 'vmtouch') return vmtouch;
  const ddOk = await new Promise<boolean>((resolve) => execFile('dd', ['--version'], { timeout: 5000 }, (err, out) => resolve(!err && /coreutils/i.test(String(out)))));
  if (ddOk) return dd;
  if (await run('vmtouch', ['-h'])) return vmtouch;
  return read;
}

/** what the store needs from the memory controller (MemController satisfies it) */
export interface MemGovernor {
  readonly budget: number;
  readonly prefetch: boolean;
  onChange(fn: () => void): () => void;
  snapshot(): MemSnapshot;
}

export interface HeadStoreConfig {
  /** files on the NVMe cache volume */
  dir: string;
  /** disk budget */
  maxBytes: number;
  headSec: number;
  tailBytes: number;
  /** fills at once (each a sequential read through rclone); a "playing" fill never waits for a slot */
  concurrency?: number;
  /** pinned tier (tmpfs) for now-playing + next; off when unset */
  pinnedDir?: string;
  pinnedBytes?: number;
  /** a cold play's own head/tail fill waits this long (ms) so it reads from rclone's cache, not Usenet */
  playingDelayMs?: number;
  /** 'auto' | 'dd' | 'vmtouch' | 'read' */
  advisor?: string;
}

const CONTENT_TYPES: Record<string, string> = { mkv: 'video/x-matroska', webm: 'video/webm', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', ts: 'video/mp2t', m2ts: 'video/mp2t', avi: 'video/x-msvideo' };
const contentTypeFor = (container?: string, path?: string) => CONTENT_TYPES[(container ?? path?.split('.').pop() ?? '').split(',')[0].toLowerCase()] ?? 'application/octet-stream';

const headId = (path: string, size: number) => createHash('sha1').update(`${path}\0${size}`).digest('hex').slice(0, 24);

const PARTS = ['head', 'tail'] as const;

export class HeadStore {
  private entries = new Map<string, HeadEntry>();
  private queue: HeadEntry[] = [];
  private running = 0;
  private aborts = new Map<string, AbortController>();
  private ready: Promise<void>;
  /** complete files found on disk at start (id → sizes), adopted when the same file becomes a candidate again */
  private onDisk = new Map<string, { head?: number; tail?: number; mtime: number }>();
  private startedAt = 0;
  private advisor: Promise<CacheAdvisor>;
  private warmQueue: HeadEntry[] = [];
  private warming = false;
  private reconciling: Promise<void> | null = null;
  private again = false;
  private delayed: NodeJS.Timeout | null = null;
  readonly stats = { hits: 0, misses: 0, bytesServed: 0, fills: 0, evictions: 0, adopted: 0, warmReads: 0, warmReadBytes: 0, dropped: 0, droppedBytes: 0, pinned: 0, pinnedHits: 0, gone: 0, goneBytes: 0 };

  constructor(
    readonly cfg: HeadStoreConfig,
    private deps: { localPath: (path: string) => Promise<string | null>; now?: () => number; read?: (local: string, start: number, end: number) => Readable; mem?: MemGovernor; advisor?: CacheAdvisor },
  ) {
    this.advisor = deps.advisor ? Promise.resolve(deps.advisor) : pickAdvisor(cfg.advisor);
    this.ready = this.init().catch(() => undefined);
    deps.mem?.onChange(() => void this.reconcile());
  }

  /** the NVMe files survive restarts: drop partial fills, remember complete ones; the pinned tmpfs starts empty */
  private async init(): Promise<void> {
    this.startedAt = this.now();
    await mkdir(this.cfg.dir, { recursive: true });
    for (const f of await readdir(this.cfg.dir)) {
      const m = f.match(/^([0-9a-f]{24})\.(head|tail)(\.part)?$/);
      if (!m) continue;
      if (m[3]) {
        await rm(join(this.cfg.dir, f), { force: true });
        continue;
      }
      const st = await stat(join(this.cfg.dir, f)).catch(() => null);
      if (!st) continue;
      const d = this.onDisk.get(m[1]) ?? { mtime: 0 };
      d[m[2] as 'head' | 'tail'] = st.size;
      d.mtime = Math.max(d.mtime, st.mtimeMs);
      this.onDisk.set(m[1], d);
    }
    if (this.cfg.pinnedDir) {
      await mkdir(this.cfg.pinnedDir, { recursive: true });
      for (const f of await readdir(this.cfg.pinnedDir)) if (/\.(head|tail)$/.test(f)) await rm(join(this.cfg.pinnedDir, f), { force: true });
    }
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** head = headSec at the peak bitrate, tail = the last tailBytes (never overlapping) */
  sizeFor(c: Pick<HeadCandidate, 'sizeBytes' | 'avgMbps' | 'peakMbps'>): { headBytes: number; tailBytes: number } {
    const peak = c.peakMbps ?? Math.min(120, c.avgMbps * 1.6);
    const headBytes = Math.min(c.sizeBytes, headBytesFor(peak, this.cfg.headSec));
    return { headBytes, tailBytes: Math.max(0, Math.min(this.cfg.tailBytes, c.sizeBytes - headBytes)) };
  }

  /** priority: score, fading with time since last use (half-life 6 h) */
  private priority(e: HeadEntry): number {
    return e.score * Math.pow(0.5, (this.now() - e.lastUsed) / (6 * 3600_000));
  }

  private orphanBytes(): number {
    let n = 0;
    for (const d of this.onDisk.values()) n += (d.head ?? 0) + (d.tail ?? 0);
    return n;
  }

  /** disk use: entries + complete files from before a restart not yet adopted */
  get usedBytes(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.state !== 'error') n += e.headBytes + e.tailBytes;
    return n + this.orphanBytes();
  }

  /** bytes we keep warm in the page cache */
  get warmBytes(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.warm) n += e.headBytes + e.tailBytes;
    return n;
  }

  get pinnedBytes(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.pinned) n += e.headBytes + e.tailBytes;
    return n;
  }

  list(): HeadEntry[] {
    return [...this.entries.values()].sort((a, b) => this.priority(b) - this.priority(a));
  }

  byId(id: string): HeadEntry | undefined {
    const e = this.entries.get(id);
    return e?.state === 'ready' ? e : undefined;
  }

  /** the ready entry for a file, if any (and counts a hit/miss) */
  lookup(path: string, size: number): HeadEntry | undefined {
    const e = this.entries.get(headId(path, size));
    if (e?.state === 'ready') {
      e.lastUsed = this.now();
      e.hits++;
      this.stats.hits++;
      return e;
    }
    this.stats.misses++;
    return undefined;
  }

  /**
   * A new candidate list (all profiles together). Same file from several reasons/profiles: scores add up. Fills the
   * highest-priority ones that fit the disk budget, evicts the rest (lowest priority first), then re-balances the RAM
   * tiers.
   */
  async consider(cands: HeadCandidate[]): Promise<void> {
    await this.ready;
    const merged = new Map<string, HeadCandidate & { total: number; reasons: Set<HeadReason> }>();
    for (const c of cands) {
      if (!c.path || !(c.sizeBytes > 0)) continue;
      const id = headId(c.path, c.sizeBytes);
      const s = (c.score ?? REASON_SCORE[c.reason]) * (c.proven ? provenBoost() : 1);
      const m = merged.get(id);
      if (m) {
        m.total += s;
        m.reasons.add(c.reason);
      } else merged.set(id, { ...c, total: s, reasons: new Set([c.reason]) });
    }
    for (const [id, c] of merged) {
      const e = this.entries.get(id);
      if (e) {
        e.score = Math.max(c.total, e.state === 'ready' ? e.score * 0.5 : 0);
        const keepPlaying = e.reasons.includes('playing') && this.now() - (e.playingAt ?? 0) < PLAYING_HOLD_MS;
        e.reasons = [...c.reasons, ...(keepPlaying && !c.reasons.has('playing') ? (['playing'] as HeadReason[]) : [])];
        if (c.reasons.has('playing')) e.playingAt = this.now();
      } else {
        const e2 = await this.add(id, c, c.total, [...c.reasons]);
        if (e2 && c.reasons.has('playing')) e2.playingAt = this.now();
      }
    }
    // entries no longer wanted fade (and stop being "playing" after the hold); over budget goes, lowest priority first
    for (const [id, e] of this.entries)
      if (!merged.has(id)) {
        e.score *= 0.5;
        if (this.now() - (e.playingAt ?? 0) >= PLAYING_HOLD_MS) e.reasons = e.reasons.filter((r) => r !== 'playing');
      }
    await this.evict();
    this.pump();
    void this.reconcile();
  }

  /** focus on a title for 300 ms / pressing Play: fill this one now (ahead of the queue) */
  async ensure(c: HeadCandidate): Promise<HeadEntry | undefined> {
    await this.ready;
    const id = headId(c.path, c.sizeBytes);
    let e = this.entries.get(id);
    const s = (c.score ?? REASON_SCORE[c.reason]) * (c.proven ? provenBoost() : 1);
    if (e) {
      e.score = Math.max(e.score, s);
      e.lastUsed = this.now();
      if (!e.reasons.includes(c.reason)) e.reasons.push(c.reason);
    } else e = await this.add(id, c, s, [c.reason]);
    if (!e) return undefined;
    if (c.reason === 'playing') e.playingAt = this.now();
    if (e.state === 'queued') {
      e.notBefore = undefined;
      this.queue = [e, ...this.queue.filter((x) => x !== e)];
    }
    await this.evict();
    this.pump();
    void this.reconcile();
    return e;
  }

  private async add(id: string, c: HeadCandidate, score: number, reasons: HeadReason[]): Promise<HeadEntry | undefined> {
    const local = await this.deps.localPath(c.path);
    if (!local) return undefined; // not on a remote mount: nothing to gain
    const { headBytes, tailBytes } = this.sizeFor(c);
    if (headBytes + tailBytes > this.cfg.maxBytes) return undefined;
    const e: HeadEntry = {
      id, path: c.path, local, sizeBytes: c.sizeBytes, headBytes, tailBytes, contentType: contentTypeFor(c.container, c.path), score, reasons, lastUsed: this.now(), state: 'queued', hits: 0, itemId: c.itemId, title: c.title, warm: false, pinned: false,
    };
    const disk = this.onDisk.get(id);
    if (disk) {
      this.onDisk.delete(id);
      if (disk.head === headBytes && (tailBytes === 0 || disk.tail === tailBytes)) {
        // complete from before a restart: ready at once (cold in RAM until reconcile warms it)
        e.state = 'ready';
        e.adopted = true;
        e.filledAt = this.now();
        this.stats.adopted++;
        this.entries.set(id, e);
        return e;
      }
      await Promise.all(PARTS.map((p) => rm(join(this.cfg.dir, `${id}.${p}`), { force: true })));
    }
    // a cold play's own file: the warmer + the player are pulling exactly these bytes from Usenet right now; filling
    // the 32 MB tail and the head in parallel would split a thin line three ways. Fill it after the start instead.
    if (reasons.includes('playing') && this.cfg.playingDelayMs) e.notBefore = this.now() + this.cfg.playingDelayMs;
    this.entries.set(id, e);
    this.queue.push(e);
    return e;
  }

  /**
   * A title left the NAS (Continue Watching remove, the janitor, Manage storage): its head / tail files go now instead of waiting for the
   * disk budget (HEADSTORE_GB) to run out, which in practice was never. An entry is gone when its library file no longer resolves while
   * others still do (all failing at once is a mount outage, not a removal: nothing is dropped then). Leftovers from before a restart that
   * no title asked for again within HEAD_ORPHAN_H (24 h) of the start go too. Returns the bytes freed.
   */
  async dropGone(): Promise<number> {
    await this.ready;
    let freed = 0;
    const list = [...this.entries.values()].filter((e) => !(e.reasons.includes('playing') && this.now() - (e.playingAt ?? 0) < PLAYING_HOLD_MS));
    const alive = await Promise.all(list.map((e) => this.deps.localPath(e.path).then((x) => !!x, () => false)));
    if (alive.some(Boolean)) {
      for (const [i, e] of list.entries()) {
        if (alive[i]) continue;
        freed += e.headBytes + e.tailBytes;
        await this.drop(e);
        this.stats.gone++;
      }
    }
    const orphanMs = (Number(process.env.HEAD_ORPHAN_H) > 0 ? Number(process.env.HEAD_ORPHAN_H) : 24) * 3600_000;
    for (const [id, d] of this.now() - this.startedAt >= orphanMs ? [...this.onDisk] : []) {
      freed += (d.head ?? 0) + (d.tail ?? 0);
      this.onDisk.delete(id);
      await Promise.all(PARTS.map((p) => rm(join(this.cfg.dir, `${id}.${p}`), { force: true })));
      this.stats.gone++;
    }
    this.stats.goneBytes += freed;
    if (freed) void this.reconcile();
    return freed;
  }

  private async evict(): Promise<void> {
    let used = this.usedBytes;
    if (used <= this.cfg.maxBytes) return;
    // leftovers from before a restart that nobody asked for again go first, oldest first
    for (const [id, d] of [...this.onDisk].sort((a, b) => a[1].mtime - b[1].mtime)) {
      if (used <= this.cfg.maxBytes) return;
      used -= (d.head ?? 0) + (d.tail ?? 0);
      this.onDisk.delete(id);
      await Promise.all(PARTS.map((p) => rm(join(this.cfg.dir, `${id}.${p}`), { force: true })));
      this.stats.evictions++;
    }
    const byPri = [...this.entries.values()].filter((e) => !e.reasons.includes('playing')).sort((a, b) => this.priority(a) - this.priority(b));
    for (const e of byPri) {
      if (used <= this.cfg.maxBytes) break;
      used -= e.headBytes + e.tailBytes;
      await this.drop(e);
      this.stats.evictions++;
    }
  }

  private async drop(e: HeadEntry): Promise<void> {
    this.aborts.get(e.id)?.abort();
    this.entries.delete(e.id);
    this.queue = this.queue.filter((x) => x !== e);
    this.warmQueue = this.warmQueue.filter((x) => x !== e);
    // deleting a file frees its page cache with it
    await Promise.all(['head', 'tail', 'head.part', 'tail.part'].map((x) => rm(join(this.cfg.dir, `${e.id}.${x}`), { force: true })));
    if (e.pinned && this.cfg.pinnedDir) await Promise.all(PARTS.map((p) => rm(join(this.cfg.pinnedDir!, `${e.id}.${p}`), { force: true })));
  }

  async clear(): Promise<void> {
    for (const e of [...this.entries.values()]) await this.drop(e);
  }

  /** may this entry be filled now? Under memory pressure (prefetch off) only the playing title is */
  private fillable(e: HeadEntry): boolean {
    if (e.notBefore && e.notBefore > this.now()) return false;
    return e.reasons.includes('playing') || (this.deps.mem?.prefetch ?? true);
  }

  private pump(): void {
    const max = this.cfg.concurrency ?? 1;
    this.queue.sort((a, b) => this.priority(b) - this.priority(a));
    let waitUntil = Infinity;
    for (const e of [...this.queue]) {
      if (e.state !== 'queued' || !this.entries.has(e.id)) {
        this.queue = this.queue.filter((x) => x !== e);
        continue;
      }
      if (!this.fillable(e)) {
        if (e.notBefore && e.notBefore > this.now()) waitUntil = Math.min(waitUntil, e.notBefore);
        continue;
      }
      // a playing title's fill never queues behind a pre-warm
      if (this.running >= max && !e.reasons.includes('playing')) continue;
      this.queue = this.queue.filter((x) => x !== e);
      this.running++;
      void this.fill(e).finally(() => {
        this.running--;
        this.pump();
        void this.reconcile();
      });
    }
    if (waitUntil < Infinity && !this.delayed) {
      this.delayed = setTimeout(() => {
        this.delayed = null;
        this.pump();
      }, Math.max(10, waitUntil - this.now()));
      this.delayed.unref?.();
    }
  }

  /** head and tail in parallel (two sequential reads through rclone), each fsynced, then renamed into place */
  private async fill(e: HeadEntry): Promise<void> {
    e.state = 'filling';
    const ac = new AbortController();
    this.aborts.set(e.id, ac);
    const t0 = this.now();
    const copy = async (start: number, end: number, part: 'head' | 'tail') => {
      if (end < start) return;
      const tmp = join(this.cfg.dir, `${e.id}.${part}.part`);
      const src = this.deps.read ? this.deps.read(e.local, start, end) : createReadStream(e.local, { start, end, highWaterMark: 4 * 1024 * 1024 });
      // flush: fsync before close, so a crash never leaves a complete-looking file with holes (files are re-adopted)
      await pipeline(src, createWriteStream(tmp, { flush: true }), { signal: ac.signal });
      const st = await stat(tmp);
      if (st.size !== end - start + 1) throw new Error(`short read (${st.size} of ${end - start + 1})`);
      await rename(tmp, join(this.cfg.dir, `${e.id}.${part}`));
    };
    try {
      await Promise.all([copy(e.sizeBytes - e.tailBytes, e.sizeBytes - 1, 'tail'), copy(0, e.headBytes - 1, 'head')]);
      e.state = 'ready';
      e.filledAt = this.now();
      e.fillMs = e.filledAt - t0;
      // just-written pages are in the page cache; reconcile decides whether they may stay
      e.warm = true;
      this.stats.fills++;
    } catch (err) {
      if (!this.entries.has(e.id)) return; // evicted while filling
      e.state = 'error';
      e.error = (err as Error).message;
    } finally {
      this.aborts.delete(e.id);
    }
  }

  /**
   * Fit the RAM tiers to the controller: the highest-priority ready entries whose sizes fit the budget stay warm
   * (playing ones always), the rest are advised out of the page cache; under prefetch-off nothing new is warmed.
   * Then the pinned tier gets the playing title(s) + the very next one.
   */
  reconcile(): Promise<void> {
    if (this.reconciling) {
      this.again = true;
      return this.reconciling;
    }
    this.reconciling = (async () => {
      do {
        this.again = false;
        await this.ready;
        await this.reconcileOnce();
      } while (this.again);
    })().finally(() => {
      this.reconciling = null;
    });
    return this.reconciling;
  }

  private async reconcileOnce(): Promise<void> {
    const mem = this.deps.mem;
    const budget = mem ? mem.budget : Infinity;
    const prefetch = mem ? mem.prefetch : true;
    const ready = this.list().filter((e) => e.state === 'ready');
    const want = new Set<HeadEntry>();
    let sum = 0;
    for (const e of ready) {
      const size = e.headBytes + e.tailBytes;
      if (e.reasons.includes('playing') || sum + size <= budget) {
        want.add(e);
        sum += size;
      }
    }
    const advisor = await this.advisor;
    for (const e of ready)
      if (e.warm && !want.has(e)) {
        e.warm = false;
        this.warmQueue = this.warmQueue.filter((x) => x !== e);
        let ok = false;
        for (const p of PARTS) ok = (await advisor.dontneed(join(this.cfg.dir, `${e.id}.${p}`)).catch(() => false)) || ok;
        if (ok) {
          this.stats.dropped++;
          this.stats.droppedBytes += e.headBytes + e.tailBytes;
        }
      }
    if (prefetch) {
      for (const e of ready) if (want.has(e) && !e.warm && !this.warmQueue.includes(e)) this.warmQueue.push(e);
      void this.warmPump();
    } else this.warmQueue = this.warmQueue.filter((e) => e.reasons.includes('playing'));
    await this.syncPinned(ready, prefetch);
  }

  /**
   * The kernel may have dropped some of our pages without telling us (that is the point of page cache). When the
   * controller is calm, mark the warm set cold and read it again: resident pages cost a memcpy, dropped ones come
   * back from NVMe. Never under pressure.
   */
  async rewarm(): Promise<void> {
    const m = this.deps.mem?.snapshot();
    if (m && (!m.prefetch || (m.mode !== 'steady' && m.mode !== 'burst' && m.mode !== 'follow'))) return;
    for (const e of this.entries.values()) if (e.warm && e.state === 'ready') e.warm = false;
    await this.reconcile();
  }

  /** WILLNEED by reading, one file at a time (an NVMe read: ~0.3 s for a 4K remux head) */
  private async warmPump(): Promise<void> {
    if (this.warming) return;
    this.warming = true;
    try {
      const advisor = await this.advisor;
      while (this.warmQueue.length) {
        const e = this.warmQueue.shift()!;
        if (!this.entries.has(e.id) || e.state !== 'ready' || e.warm) continue;
        if (!(this.deps.mem?.prefetch ?? true) && !e.reasons.includes('playing')) continue;
        try {
          for (const p of PARTS) if (p === 'head' || e.tailBytes > 0) await advisor.willneed(join(this.cfg.dir, `${e.id}.${p}`));
          e.warm = true;
          this.stats.warmReads++;
          this.stats.warmReadBytes += e.headBytes + e.tailBytes;
        } catch {
          /* file gone (evicted meanwhile) */
        }
      }
    } finally {
      this.warming = false;
    }
  }

  private async syncPinned(ready: HeadEntry[], prefetch: boolean): Promise<void> {
    const dir = this.cfg.pinnedDir;
    const cap = this.cfg.pinnedBytes ?? 0;
    if (!dir || cap <= 0) return;
    const want = new Set<HeadEntry>();
    let sum = 0;
    const fits = (e: HeadEntry) => sum + e.headBytes + e.tailBytes <= cap;
    for (const e of ready.filter((x) => x.reasons.includes('playing')))
      if (fits(e)) {
        want.add(e);
        sum += e.headBytes + e.tailBytes;
      }
    // the very next one — not while the box is under real pressure (tmpfs is not reclaimable)
    const next = prefetch ? ready.find((x) => !want.has(x) && x.reasons.some((r) => NEXT_REASONS.includes(r))) : undefined;
    if (next && fits(next)) want.add(next);
    for (const e of ready)
      if (e.pinned && !want.has(e)) {
        e.pinned = false;
        await Promise.all(PARTS.map((p) => rm(join(dir, `${e.id}.${p}`), { force: true })));
      }
    for (const e of want)
      if (!e.pinned) {
        try {
          for (const p of PARTS) if (p === 'head' || e.tailBytes > 0) await copyFile(join(this.cfg.dir, `${e.id}.${p}`), join(dir, `${e.id}.${p}`));
          e.pinned = true;
          this.stats.pinned++;
        } catch {
          await Promise.all(PARTS.map((p) => rm(join(dir, `${e.id}.${p}`), { force: true })));
        }
      }
  }

  /** wait until an entry is ready (tests, and Play when the fill is nearly done) */
  async whenReady(id: string, timeoutMs = 10_000): Promise<HeadEntry | undefined> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const e = this.entries.get(id);
      if (!e || e.state === 'error') return undefined;
      if (e.state === 'ready') return e;
      if (Date.now() > until) return undefined;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** where an entry's part is read from: the pinned copy when there is one */
  private file(e: HeadEntry, part: 'head' | 'tail'): string {
    if (e.pinned && this.cfg.pinnedDir) {
      this.stats.pinnedHits++;
      return join(this.cfg.pinnedDir, `${e.id}.${part}`);
    }
    return join(this.cfg.dir, `${e.id}.${part}`);
  }

  /**
   * Serve a byte range of a file whose head/tail is here. Returns null when the range starts outside both (the caller
   * proxies as usual). A range starting in the head is answered from the store up to the head's end and continued
   * from `upstream(fromByte)` in the same response, so the client sees one ordinary 206.
   */
  serve(e: HeadEntry, range: { start: number; end: number }, upstream: (from: number, to: number) => Promise<Readable | null>): { body: Readable; start: number; end: number; fromRam: number; tier: 'pinned' | 'warm' | 'disk' } | null {
    const { start, end } = range;
    const tailStart = e.sizeBytes - e.tailBytes;
    const tier = e.pinned && this.cfg.pinnedDir ? 'pinned' : e.warm ? 'warm' : 'disk';
    if (start < e.headBytes) {
      const ramEnd = Math.min(end, e.headBytes - 1);
      const out = new PassThrough({ highWaterMark: 1024 * 1024 });
      const head = createReadStream(this.file(e, 'head'), { start, end: ramEnd, highWaterMark: 1024 * 1024 });
      // start the upstream request now, so it's flowing by the time the local part is sent
      const rest = end > ramEnd ? upstream(ramEnd + 1, end).catch(() => null) : Promise.resolve(null);
      head.on('error', (err) => out.destroy(err));
      head.on('end', () => {
        if (end <= ramEnd) return void out.end();
        void rest.then((r) => {
          if (!r) return void out.destroy(new Error('upstream unavailable'));
          r.on('error', (err) => out.destroy(err));
          r.pipe(out);
        });
      });
      head.pipe(out, { end: false });
      out.on('close', () => {
        head.destroy();
        void rest.then((r) => r?.destroy());
      });
      this.stats.bytesServed += ramEnd - start + 1;
      return { body: out, start, end, fromRam: ramEnd - start + 1, tier };
    }
    if (start >= tailStart && e.tailBytes > 0) {
      const body = createReadStream(this.file(e, 'tail'), { start: start - tailStart, end: Math.min(end, e.sizeBytes - 1) - tailStart });
      this.stats.bytesServed += Math.min(end, e.sizeBytes - 1) - start + 1;
      return { body, start, end: Math.min(end, e.sizeBytes - 1), fromRam: Math.min(end, e.sizeBytes - 1) - start + 1, tier };
    }
    return null;
  }

  /** compact memory status for /healthz */
  health() {
    const m = this.deps.mem?.snapshot();
    return {
      warmBytes: this.warmBytes, pinnedBytes: this.pinnedBytes, diskBytes: this.usedBytes, budgetBytes: m?.budgetBytes ?? null, prefetch: m?.prefetch ?? true, mode: m?.mode ?? 'off', psiSome10: m?.psiSome10 ?? null, headroomBytes: m?.headroomBytes ?? null,
    };
  }

  snapshot() {
    return {
      dir: this.cfg.dir, pinnedDir: this.cfg.pinnedDir ?? null, maxBytes: this.cfg.maxBytes, usedBytes: this.usedBytes, warmBytes: this.warmBytes, pinnedBytes: this.pinnedBytes, pinnedMaxBytes: this.cfg.pinnedBytes ?? 0,
      entries: this.entries.size, ready: [...this.entries.values()].filter((e) => e.state === 'ready').length, orphans: this.onDisk.size,
      ...this.stats,
      memory: this.deps.mem?.snapshot() ?? null,
      top: this.list().slice(0, 30).map((e) => ({ title: e.title, reasons: e.reasons, score: Math.round(e.score * 100) / 100, headMB: Math.round(e.headBytes / 1e6), tailMB: Math.round(e.tailBytes / 1e6), state: e.state, warm: e.warm, pinned: e.pinned, hits: e.hits, fillMs: e.fillMs })),
    };
  }
}

/** parse "bytes=a-b" (single range) for a file of `size` bytes */
export function parseRange(h: string | undefined, size: number): { start: number; end: number } | null {
  if (!h) return { start: 0, end: size - 1 };
  const m = h.match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null;
  if (m[1] === '' && m[2] !== '') {
    const n = Number(m[2]);
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
  if (!(start <= end) || start >= size) return null;
  return { start, end };
}

/** a TTL + LRU cache of Jellyfin PlaybackInfo responses for direct play (the play path's slowest upstream call) */
export class PlaybackInfoCache<T> {
  private m = new Map<string, { v: T; at: number }>();
  hits = 0;
  misses = 0;
  constructor(private ttlMs = 10 * 60_000, private max = 500, private now: () => number = Date.now) {}
  get(k: string): T | undefined {
    const e = this.m.get(k);
    if (!e || this.now() - e.at > this.ttlMs) {
      if (e) this.m.delete(k);
      this.misses++;
      return undefined;
    }
    this.m.delete(k);
    this.m.set(k, e);
    this.hits++;
    return e.v;
  }
  set(k: string, v: T): void {
    this.m.set(k, { v, at: this.now() });
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  invalidate(prefix: string): void {
    for (const k of this.m.keys()) if (k.startsWith(prefix)) this.m.delete(k);
  }
  get size(): number {
    return this.m.size;
  }
}

/**
 * The store as the app runs it: files on HEADSTORE_DIR, the pinned tier, and the memory controller (started here,
 * timer unref'd). `mem` is returned so the warmer can follow the same prefetch switch.
 */
export function createHeadStore(cfg: Config, localPath: (path: string) => Promise<string | null>): { heads: HeadStore; mem: MemController } {
  const h = cfg.headStore;
  const mem = new MemController(cfg.mem);
  mem.start();
  const heads = new HeadStore(
    { dir: h.dir, maxBytes: h.maxGb * 1e9, headSec: h.headSec, tailBytes: h.tailMb * 1024 * 1024, concurrency: h.concurrency, pinnedDir: h.pinnedDir, pinnedBytes: h.pinnedGb * 1e9, playingDelayMs: h.playingDelaySec * 1000, advisor: h.advisor },
    { localPath, mem },
  );
  if (h.rewarmMin > 0) setInterval(() => void heads.rewarm().catch(() => undefined), h.rewarmMin * 60_000).unref?.();
  // titles the janitor removed while nothing told the store, and restart leftovers: checked hourly
  setInterval(() => void heads.dropGone().catch(() => 0), 3600_000).unref?.();
  return { heads, mem };
}
