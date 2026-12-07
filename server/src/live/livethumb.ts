// Live channel thumbnails for tiles on devices that cannot run a live decoder (a TV browser with no MSE / native HLS, Data Saver off but
// no engine ...): ONE small still (JPEG) or a short animated WebP per channel, cut by ffmpeg from the channel's own stream.
// - Pure parts (unit-tested): the cache key and TTL, the ffmpeg arguments, the kind clamp, the image sniffing.
// - LiveThumbs: in-memory cache (a few hundred KB per entry, bounded count) with a TTL, in-flight de-duplication, bounded concurrency
//   (default 1 ffmpeg at a time), a negative cache for failures, and NO ffmpeg run at all when the channel is offline, the stream URL is
//   unknown, or ffmpeg is not installed (probed once). Every "no" is `null`: the route answers 204 and the tile keeps its channel logo.
// - Nothing is written to disk. ffmpeg never touches the network: it reads one segment the relay already fetched on stdin.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { envNum, Inflight, limiter } from '../speed';

export type ThumbKind = 'still' | 'anim';
export interface Thumb { buf: Buffer; type: 'image/jpeg' | 'image/webp'; kind: ThumbKind; madeAt: number }

export const THUMB_VERSION = 'v1';
export const THUMB_WIDTH = 320;
export const parseKind = (s: unknown): ThumbKind => (s === 'anim' ? 'anim' : 'still');
export const thumbKey = (name: string, kind: ThumbKind): string => createHash('sha1').update(`${THUMB_VERSION}|${kind}|${name.trim().toLowerCase()}`).digest('hex');

/** a cache entry is fresh while it is younger than the TTL for its kind (an animation costs more, so it lives longer) */
export const thumbTtlMs = (kind: ThumbKind, base = 60_000): number => (kind === 'anim' ? base * 2 : base);
export const isFresh = (t: Pick<Thumb, 'madeAt' | 'kind'>, now: number, base = 60_000): boolean => now - t.madeAt < thumbTtlMs(t.kind, base);

/** ffmpeg runs on bytes the relay already fetched (its egress / proxy / auth), fed on stdin: ffmpeg itself never opens a network connection. */
const INPUT = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe,file', '-probesize', '2000000', '-analyzeduration', '2000000', '-i', 'pipe:0'];
// (-nostdin only stops ffmpeg reading the terminal for keys; `-i pipe:0` still reads the piped input)

/** ffmpeg arguments: one JPEG frame, or ~2 s of 5 fps animated WebP, THUMB_WIDTH wide, from a live segment on stdin, to stdout */
export function ffmpegThumbArgs(kind: ThumbKind): string[] {
  if (kind === 'anim') return [...INPUT, '-t', '2', '-an', '-sn', '-vf', `fps=5,scale=${THUMB_WIDTH}:-2:flags=fast_bilinear`, '-loop', '0', '-c:v', 'libwebp', '-q:v', '35', '-compression_level', '2', '-f', 'webp', 'pipe:1'];
  return [...INPUT, '-frames:v', '1', '-an', '-sn', '-vf', `scale=${THUMB_WIDTH}:-2`, '-q:v', '5', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'];
}

/** run ffmpeg with `args`, `input` on its stdin; resolve stdout (rejects on a non-zero exit, a timeout or > maxBytes of output) */
export type ThumbRunner = (args: string[], input: Buffer, timeoutMs: number) => Promise<Buffer>;
export function spawnThumbRunner(bin = process.env.FFMPEG || 'ffmpeg', maxBytes = 600 * 1024): ThumbRunner {
  return (args, input, timeoutMs) =>
    new Promise<Buffer>((resolve, reject) => {
      const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'] });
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
      p.stdin!.on('error', () => { /* ffmpeg closed its input early (it has its frame): fine */ });
      p.stdin!.end(input);
      p.stdout!.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) return end(new Error('ffmpeg output too large'));
        out.push(c);
      });
      p.on('error', (e) => end(e));
      p.on('close', (code) => (code === 0 && size > 0 ? end(undefined, Buffer.concat(out)) : end(new Error(`ffmpeg exited ${code}`))));
    });
}

/** JPEG starts FF D8; WebP is RIFF....WEBP */
export function sniff(b: Buffer): 'image/jpeg' | 'image/webp' | null {
  if (b.length >= 200 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length >= 200 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** is `bin` runnable? (`ffmpeg -version`, resolved once) */
export function probeFfmpeg(bin = process.env.FFMPEG || 'ffmpeg', timeoutMs = 4000): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const p = spawn(bin, ['-version'], { stdio: 'ignore' });
      const t = setTimeout(() => (p.kill('SIGKILL'), resolve(false)), timeoutMs);
      p.on('error', () => (clearTimeout(t), resolve(false)));
      p.on('close', (c) => (clearTimeout(t), resolve(c === 0)));
    } catch {
      resolve(false);
    }
  });
}

export interface LiveThumbOptions {
  /** a recent chunk of the channel's stream (an MPEG-TS segment the relay fetched), or undefined when it has none / is unknown */
  fetchChunk: (name: string) => Promise<Buffer | undefined>;
  /** true when every stream of the channel is known to be down: no ffmpeg run */
  isOffline: (name: string) => boolean;
  run?: ThumbRunner;
  available?: () => Promise<boolean>;
  ttlMs?: number;
  maxEntries?: number;
  concurrency?: number;
  timeoutMs?: number;
  negativeMs?: number;
  now?: () => number;
}

export class LiveThumbs {
  private cache = new Map<string, Thumb>();
  private negative = new Map<string, number>();
  private inflight = new Inflight();
  private lim;
  private avail: Promise<boolean> | null = null;
  stats = { made: 0, hits: 0, failed: 0, offline: 0, unavailable: 0, negativeHits: 0 };
  private o: Required<LiveThumbOptions>;

  constructor(o: LiveThumbOptions) {
    this.o = {
      run: spawnThumbRunner(),
      available: () => probeFfmpeg(),
      ttlMs: envNum(process.env, 'LIVE_THUMB_TTL_MS', 60_000),
      maxEntries: envNum(process.env, 'LIVE_THUMB_MAX', 150),
      concurrency: envNum(process.env, 'LIVE_THUMB_CONCURRENCY', 1),
      timeoutMs: 12_000,
      negativeMs: 2 * 60_000,
      now: Date.now,
      ...o,
    };
    this.lim = limiter(Math.max(1, this.o.concurrency));
  }

  get size(): number { return this.cache.size; }

  /** the thumbnail, or null (offline channel, no stream, no ffmpeg, a recent failure): the tile keeps its logo */
  async get(name: string, kind: ThumbKind = 'still'): Promise<Thumb | null> {
    const n = name.trim();
    if (!n || n.length > 120) return null;
    const key = thumbKey(n, kind);
    const hit = this.cache.get(key);
    if (hit && isFresh(hit, this.o.now(), this.o.ttlMs)) {
      this.stats.hits++;
      this.cache.delete(key);
      this.cache.set(key, hit); // most recently used last
      return this.o.isOffline(n) ? null : hit;
    }
    // offline first: never spend a run (or a probe) on a channel that is down
    if (this.o.isOffline(n)) {
      this.stats.offline++;
      return null;
    }
    const until = this.negative.get(key);
    if (until && this.o.now() < until) {
      this.stats.negativeHits++;
      return null;
    }
    return this.inflight.run(key, () => this.make(n, kind, key));
  }

  private async make(name: string, kind: ThumbKind, key: string): Promise<Thumb | null> {
    if (!(await (this.avail ??= this.o.available().catch(() => false)))) {
      this.stats.unavailable++;
      return null;
    }
    try {
      // inside the limiter: a channel that went down while this waited in line costs nothing
      const buf = await this.lim(async () => {
        if (this.o.isOffline(name)) throw new Error('offline');
        const chunk = await this.o.fetchChunk(name);
        if (!chunk?.length) throw new Error('no stream');
        return this.o.run(ffmpegThumbArgs(kind), chunk, this.o.timeoutMs);
      });
      const type = sniff(buf);
      if (!type) throw new Error('not an image');
      const t: Thumb = { buf, type, kind, madeAt: this.o.now() };
      this.cache.set(key, t);
      while (this.cache.size > this.o.maxEntries) this.cache.delete(this.cache.keys().next().value as string);
      this.negative.delete(key);
      this.stats.made++;
      return t;
    } catch {
      this.stats.failed++;
      this.negative.set(key, this.o.now() + this.o.negativeMs);
      if (this.negative.size > 500) this.negative.delete(this.negative.keys().next().value as string);
      return null;
    }
  }
}
