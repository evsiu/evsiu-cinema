// Live TV recording stills: ONE real frame per recording, cut with ffmpeg from the Jellyfin stream of the recorded item.
// Jellyfin keeps no frame image for a recording, so its tile was blank or only the channel logo.
// - Image-proxy source `rec:<itemId>:<seconds>`: itemId is 32 hex (the same check livetv.ts uses), seconds is the recording's
//   length when the page was built (the tag: a longer recording is a new source; the frame offset follows from it).
//   Only completed recordings get such a source (livetv.ts); the proxy builds the Jellyfin URL itself from the id (no SSRF).
// - Frame at ~10 % in (at least 20 s), clamped inside the duration; scaled to 640 px wide, JPEG.
// - Disk cache under <cacheDir>/recstills with a bounded count and size (oldest-used evicted); 2 ffmpeg runs at a time, 20 s
//   timeout; a failure is remembered for 5 minutes. The Jellyfin token goes to ffmpeg as a header and is never logged.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { envNum, Inflight, limiter } from '../speed';

export const REC_RE = /^rec:([0-9a-f]{32}):(\d{1,6})$/;
export const REC_MIN_SEC = 30;
export const REC_MAX_SEC = 24 * 3600;
const STILL_VERSION = 'v1';

export const isRecId = (s: string): boolean => /^[0-9a-f]{32}$/.test(s);

/** the proxy source for a completed recording of `durationSec`, or undefined when it is too short / unknown for a frame */
export function recSource(itemId: string | undefined | null, durationSec: number | undefined): string | undefined {
  if (!itemId || !isRecId(itemId) || !durationSec || !Number.isFinite(durationSec) || durationSec < REC_MIN_SEC) return undefined;
  return `rec:${itemId}:${Math.min(REC_MAX_SEC, Math.floor(durationSec))}`;
}

export function parseRecSource(src: string): { id: string; durationSec: number } | null {
  const m = REC_RE.exec(src);
  if (!m) return null;
  const durationSec = Number(m[2]);
  return durationSec >= REC_MIN_SEC && durationSec <= REC_MAX_SEC ? { id: m[1], durationSec } : null;
}

/** where to cut: 10 % in, at least 20 s, never past the last 5 s */
export function stillOffset(durationSec: number): number {
  if (durationSec <= 0) return 0;
  const want = Math.max(20, durationSec * 0.1);
  const latest = Math.max(0, durationSec - 5);
  return Math.floor(Math.min(want, latest));
}

export const stillKey = (id: string, durationSec: number): string => createHash('sha1').update(`${STILL_VERSION}|${id}|${stillOffset(durationSec)}`).digest('hex');

export function ffmpegStillArgs(url: string, auth: string | undefined, offsetSec: number): string[] {
  return ['-nostdin', '-hide_banner', '-loglevel', 'error', '-rw_timeout', '15000000', ...(auth ? ['-headers', `Authorization: ${auth}\r\n`] : []), '-ss', String(offsetSec), '-i', url, '-frames:v', '1', '-an', '-sn', '-vf', 'scale=640:-2', '-q:v', '4', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'];
}

/** run ffmpeg with `args`, resolve its stdout (rejects on a non-zero exit, a timeout or > maxBytes of output) */
export type StillRunner = (args: string[], timeoutMs: number) => Promise<Buffer>;

export function spawnRunner(bin = process.env.FFMPEG || 'ffmpeg', maxBytes = 2 * 1024 * 1024): StillRunner {
  return (args, timeoutMs) =>
    new Promise<Buffer>((resolve, reject) => {
      const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const out: Buffer[] = [];
      let size = 0;
      let done = false;
      const end = (e?: Error, b?: Buffer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        p.kill('SIGKILL');
        if (e) reject(e);
        else resolve(b!);
      };
      const timer = setTimeout(() => end(new Error('ffmpeg timeout')), timeoutMs);
      p.stdout!.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) return end(new Error('ffmpeg output too large'));
        out.push(c);
      });
      p.on('error', (e) => end(e));
      p.on('close', (code) => (code === 0 && size > 0 ? end(undefined, Buffer.concat(out)) : end(new Error(`ffmpeg exited ${code}`))));
    });
}

export interface RecStillOptions {
  dir: string;
  jellyfinUrl: string;
  auth?: () => string;
  run?: StillRunner;
  maxFiles?: number;
  maxBytes?: number;
  concurrency?: number;
  timeoutMs?: number;
  negativeMs?: number;
  now?: () => number;
  log?: (line: Record<string, unknown>) => void;
}

export class RecStills {
  private ready: Promise<unknown> | null = null;
  private lim;
  private inflight = new Inflight();
  /** key → size, least recently used first */
  private disk = new Map<string, number>();
  private bytes = 0;
  private negative = new Map<string, number>();
  private mem = new Map<string, Buffer>();
  stats = { made: 0, hits: 0, failed: 0, negativeHits: 0 };
  private o: Required<Omit<RecStillOptions, 'auth' | 'log'>> & Pick<RecStillOptions, 'auth' | 'log'>;

  constructor(o: RecStillOptions) {
    this.o = {
      run: spawnRunner(),
      maxFiles: envNum(process.env, 'REC_STILL_MAX_FILES', 400),
      maxBytes: envNum(process.env, 'REC_STILL_MAX_MB', 96) * 1024 * 1024,
      concurrency: envNum(process.env, 'REC_STILL_CONCURRENCY', 2),
      timeoutMs: 20_000,
      negativeMs: 5 * 60_000,
      now: Date.now,
      ...o,
    };
    this.lim = limiter(Math.max(1, this.o.concurrency));
  }

  private init(): Promise<unknown> {
    return (this.ready ??= mkdir(this.o.dir, { recursive: true })
      .then(async () => {
        const names = (await readdir(this.o.dir)).filter((n) => /^[0-9a-f]{40}\.jpg$/.test(n));
        const st = await Promise.all(names.map(async (n) => ({ n, s: await stat(join(this.o.dir, n)).catch(() => null) })));
        for (const { n, s } of st.filter((x) => x.s).sort((a, b) => a.s!.mtimeMs - b.s!.mtimeMs)) {
          this.disk.set(n, s!.size);
          this.bytes += s!.size;
        }
        await this.evict();
      })
      .catch(() => {}));
  }

  private async evict(): Promise<void> {
    for (const [k, sz] of this.disk) {
      if (this.disk.size <= this.o.maxFiles && this.bytes <= this.o.maxBytes) break;
      this.disk.delete(k);
      this.bytes -= sz;
      this.mem.delete(k);
      await unlink(join(this.o.dir, k)).catch(() => {});
    }
  }

  get usage(): { files: number; bytes: number } {
    return { files: this.disk.size, bytes: this.bytes };
  }

  /** the JPEG, or null when it can't be made (recording too short / unreadable / ffmpeg failed; remembered for a few minutes) */
  async get(id: string, durationSec: number): Promise<Buffer | null> {
    if (!isRecId(id) || !(durationSec >= REC_MIN_SEC)) return null;
    const key = stillKey(id, durationSec);
    const until = this.negative.get(key);
    if (until && this.o.now() < until) {
      this.stats.negativeHits++;
      return null;
    }
    const file = key + '.jpg';
    const hit = this.mem.get(file);
    if (hit) {
      this.stats.hits++;
      this.touch(file);
      return hit;
    }
    return this.inflight.run(key, () => this.load(id, durationSec, key, file));
  }

  private touch(file: string) {
    const sz = this.disk.get(file);
    if (sz === undefined) return;
    this.disk.delete(file);
    this.disk.set(file, sz);
    const t = new Date(this.o.now());
    void utimes(join(this.o.dir, file), t, t).catch(() => {});
  }

  private remember(file: string, b: Buffer) {
    if (this.mem.size >= 60) this.mem.delete(this.mem.keys().next().value as string);
    this.mem.set(file, b);
  }

  private async load(id: string, durationSec: number, key: string, file: string): Promise<Buffer | null> {
    await this.init();
    try {
      const b = await readFile(join(this.o.dir, file));
      this.stats.hits++;
      this.remember(file, b);
      if (!this.disk.has(file)) {
        this.disk.set(file, b.length);
        this.bytes += b.length;
      }
      this.touch(file);
      return b;
    } catch {
      /* miss */
    }
    try {
      const url = `${this.o.jellyfinUrl}/Videos/${id}/stream?static=true&mediaSourceId=${id}`;
      const jpg = await this.lim(() => this.o.run(ffmpegStillArgs(url, this.o.auth?.(), stillOffset(durationSec)), this.o.timeoutMs));
      // a JPEG starts FF D8
      if (jpg.length < 200 || jpg[0] !== 0xff || jpg[1] !== 0xd8) throw new Error('not a JPEG');
      this.stats.made++;
      this.remember(file, jpg);
      await writeFile(join(this.o.dir, file), jpg).catch(() => {});
      const prev = this.disk.get(file);
      if (prev !== undefined) this.bytes -= prev;
      this.disk.delete(file);
      this.disk.set(file, jpg.length);
      this.bytes += jpg.length;
      await this.evict();
      return jpg;
    } catch (e) {
      this.stats.failed++;
      this.negative.set(key, this.o.now() + this.o.negativeMs);
      if (this.negative.size > 2000) for (const [k, u] of this.negative) if (this.o.now() >= u) this.negative.delete(k);
      this.o.log?.({ msg: 'recording still failed', id, error: String((e as Error).message).slice(0, 120) });
      return null;
    }
  }
}
