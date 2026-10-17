// The RAM head store: the first ≈45 s (at the file's peak bitrate) and the last 32 MB (MKV Cues / seek index) of the
// files people are about to play, kept on tmpfs. A play that starts from them never waits for Usenet: the stream
// proxy serves bytes [0, head) and the tail from RAM and splices the rest from Jellyfin (which reads through rclone,
// where the BFF's warmer is already reading ahead). See SIMULATION.md for what it buys per content class and line.
//
// Candidates come from every profile's Up Next / Continue Watching, next episodes, the top of My List, the hero, and
// whatever title someone dwells on for 300 ms. Eviction is "LRU by score": the lowest score × recency goes first
// until the store fits `maxBytes` (one config value, so the AI VM can take RAM back by lowering it).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { headBytesFor } from '../../shared/sim/startpath';

export type HeadReason = 'playing' | 'focus' | 'continue' | 'next-episode' | 'mylist' | 'hero';

/** base scores; a candidate's score is this × profile weight (more profiles watching → higher) */
export const REASON_SCORE: Record<HeadReason, number> = { playing: 10, focus: 6, continue: 4, 'next-episode': 3.5, hero: 1.5, mylist: 1 };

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
}

export interface HeadStoreConfig {
  dir: string;
  maxBytes: number;
  headSec: number;
  tailBytes: number;
  /** fills at once (each a sequential read through rclone) */
  concurrency?: number;
}

const CONTENT_TYPES: Record<string, string> = { mkv: 'video/x-matroska', webm: 'video/webm', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', ts: 'video/mp2t', m2ts: 'video/mp2t', avi: 'video/x-msvideo' };
export const contentTypeFor = (container?: string, path?: string) => CONTENT_TYPES[(container ?? path?.split('.').pop() ?? '').split(',')[0].toLowerCase()] ?? 'application/octet-stream';

export const headId = (path: string, size: number) => createHash('sha1').update(`${path}\0${size}`).digest('hex').slice(0, 24);

export class HeadStore {
  private entries = new Map<string, HeadEntry>();
  private queue: HeadEntry[] = [];
  private running = 0;
  private aborts = new Map<string, AbortController>();
  private ready: Promise<void>;
  readonly stats = { hits: 0, misses: 0, bytesServed: 0, fills: 0, evictions: 0 };

  constructor(
    readonly cfg: HeadStoreConfig,
    private deps: { localPath: (path: string) => Promise<string | null>; now?: () => number; read?: (local: string, start: number, end: number) => Readable },
  ) {
    // tmpfs is empty after a reboot; after a BFF restart old fills may be partial — start clean
    this.ready = mkdir(cfg.dir, { recursive: true })
      .then(() => readdir(cfg.dir))
      .then((fs) => Promise.all(fs.filter((f) => /\.(head|tail)(\.part)?$/.test(f)).map((f) => rm(join(cfg.dir, f), { force: true }))))
      .then(() => undefined)
      .catch(() => undefined);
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

  /** priority for eviction: score, fading with time since last use (half-life 6 h) */
  private priority(e: HeadEntry): number {
    return e.score * Math.pow(0.5, (this.now() - e.lastUsed) / (6 * 3600_000));
  }

  get usedBytes(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.state !== 'error') n += e.headBytes + e.tailBytes;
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
   * highest-priority ones that fit the budget, evicts the rest (lowest priority first).
   */
  async consider(cands: HeadCandidate[]): Promise<void> {
    await this.ready;
    const merged = new Map<string, HeadCandidate & { total: number; reasons: Set<HeadReason> }>();
    for (const c of cands) {
      if (!c.path || !(c.sizeBytes > 0)) continue;
      const id = headId(c.path, c.sizeBytes);
      const s = c.score ?? REASON_SCORE[c.reason];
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
        e.reasons = [...c.reasons];
      } else await this.add(id, c, c.total, [...c.reasons]);
    }
    // entries no longer wanted fade; anything over budget goes, lowest priority first
    for (const [id, e] of this.entries) if (!merged.has(id) && e.reasons.every((r) => r !== 'playing')) e.score *= 0.5;
    await this.evict();
    this.pump();
  }

  /** focus on a title for 300 ms / pressing Play: fill this one now (ahead of the queue) */
  async ensure(c: HeadCandidate): Promise<HeadEntry | undefined> {
    await this.ready;
    const id = headId(c.path, c.sizeBytes);
    let e = this.entries.get(id);
    const s = c.score ?? REASON_SCORE[c.reason];
    if (e) {
      e.score = Math.max(e.score, s);
      e.lastUsed = this.now();
      if (!e.reasons.includes(c.reason)) e.reasons.push(c.reason);
    } else e = await this.add(id, c, s, [c.reason]);
    if (!e) return undefined;
    if (e.state === 'queued') {
      this.queue = [e, ...this.queue.filter((x) => x !== e)];
    }
    await this.evict();
    this.pump();
    return e;
  }

  private async add(id: string, c: HeadCandidate, score: number, reasons: HeadReason[]): Promise<HeadEntry | undefined> {
    const local = await this.deps.localPath(c.path);
    if (!local) return undefined; // not on a remote mount: nothing to gain
    const { headBytes, tailBytes } = this.sizeFor(c);
    if (headBytes + tailBytes > this.cfg.maxBytes) return undefined;
    const e: HeadEntry = {
      id, path: c.path, local, sizeBytes: c.sizeBytes, headBytes, tailBytes, contentType: contentTypeFor(c.container, c.path), score, reasons, lastUsed: this.now(), state: 'queued', hits: 0, itemId: c.itemId, title: c.title,
    };
    this.entries.set(id, e);
    this.queue.push(e);
    return e;
  }

  private async evict(): Promise<void> {
    let used = this.usedBytes;
    if (used <= this.cfg.maxBytes) return;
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
    await Promise.all(['head', 'tail', 'head.part', 'tail.part'].map((x) => rm(join(this.cfg.dir, `${e.id}.${x}`), { force: true })));
  }

  async clear(): Promise<void> {
    for (const e of [...this.entries.values()]) await this.drop(e);
  }

  private pump(): void {
    const max = this.cfg.concurrency ?? 1;
    while (this.running < max && this.queue.length) {
      // highest priority first
      this.queue.sort((a, b) => this.priority(b) - this.priority(a));
      const e = this.queue.shift()!;
      if (e.state !== 'queued' || !this.entries.has(e.id)) continue;
      this.running++;
      void this.fill(e).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  /** read the tail first (the player needs the Cues right after the header), then the head */
  private async fill(e: HeadEntry): Promise<void> {
    e.state = 'filling';
    const ac = new AbortController();
    this.aborts.set(e.id, ac);
    const t0 = this.now();
    const copy = async (start: number, end: number, part: 'head' | 'tail') => {
      if (end < start) return;
      const tmp = join(this.cfg.dir, `${e.id}.${part}.part`);
      const src = this.deps.read ? this.deps.read(e.local, start, end) : createReadStream(e.local, { start, end, highWaterMark: 4 * 1024 * 1024 });
      await pipeline(src, createWriteStream(tmp), { signal: ac.signal });
      const st = await stat(tmp);
      if (st.size !== end - start + 1) throw new Error(`short read (${st.size} of ${end - start + 1})`);
      await rename(tmp, join(this.cfg.dir, `${e.id}.${part}`));
    };
    try {
      await copy(e.sizeBytes - e.tailBytes, e.sizeBytes - 1, 'tail');
      await copy(0, e.headBytes - 1, 'head');
      e.state = 'ready';
      e.filledAt = this.now();
      e.fillMs = e.filledAt - t0;
      this.stats.fills++;
    } catch (err) {
      if (!this.entries.has(e.id)) return; // evicted while filling
      e.state = 'error';
      e.error = (err as Error).message;
    } finally {
      this.aborts.delete(e.id);
    }
  }

  /** wait until an entry is ready (tests, and Play when the fill is nearly done) */
  async whenReady(id: string, timeoutMs = 10_000): Promise<HeadEntry | undefined> {
    const until = this.now() + timeoutMs;
    for (;;) {
      const e = this.entries.get(id);
      if (!e || e.state === 'error') return undefined;
      if (e.state === 'ready') return e;
      if (Date.now() > until) return undefined;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /**
   * Serve a byte range of a file whose head/tail is here. Returns null when the range starts outside both (the caller
   * proxies as usual). A range starting in the head is answered from RAM up to the head's end and continued from
   * `upstream(fromByte)` in the same response, so the client sees one ordinary 206.
   */
  serve(e: HeadEntry, range: { start: number; end: number }, upstream: (from: number, to: number) => Promise<Readable | null>): { body: Readable; start: number; end: number; fromRam: number } | null {
    const { start, end } = range;
    const tailStart = e.sizeBytes - e.tailBytes;
    if (start < e.headBytes) {
      const ramEnd = Math.min(end, e.headBytes - 1);
      const out = new PassThrough({ highWaterMark: 1024 * 1024 });
      const head = createReadStream(join(this.cfg.dir, `${e.id}.head`), { start, end: ramEnd, highWaterMark: 1024 * 1024 });
      // start the upstream request now, so it's flowing by the time the RAM part is sent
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
      return { body: out, start, end, fromRam: ramEnd - start + 1 };
    }
    if (start >= tailStart && e.tailBytes > 0) {
      const body = createReadStream(join(this.cfg.dir, `${e.id}.tail`), { start: start - tailStart, end: Math.min(end, e.sizeBytes - 1) - tailStart });
      this.stats.bytesServed += Math.min(end, e.sizeBytes - 1) - start + 1;
      return { body, start, end: Math.min(end, e.sizeBytes - 1), fromRam: Math.min(end, e.sizeBytes - 1) - start + 1 };
    }
    return null;
  }

  snapshot() {
    return {
      dir: this.cfg.dir, maxBytes: this.cfg.maxBytes, usedBytes: this.usedBytes, entries: this.entries.size, ready: [...this.entries.values()].filter((e) => e.state === 'ready').length,
      ...this.stats,
      top: this.list().slice(0, 30).map((e) => ({ title: e.title, reasons: e.reasons, score: Math.round(e.score * 100) / 100, headMB: Math.round(e.headBytes / 1e6), tailMB: Math.round(e.tailBytes / 1e6), state: e.state, hits: e.hits, fillMs: e.fillMs })),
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
