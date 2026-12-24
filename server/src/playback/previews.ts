// Round 11: server-direct trailer previews.
//
// The owner's complaint: "previews don't work consistently… it feels way too long until they pop up or they don't
// sometimes". The YouTube IFrame path needed ~6.5–10 s to a first visible frame (3 s hidden lead-in + 3 s of PLAYING),
// never ran on Tizen / webOS, and every visible frame risked YouTube chrome. Here the BFF does the YouTube part:
//
//   • Resolver — yt-dlp (never a shell; arg arrays only; keys validated /^[A-Za-z0-9_-]{11}$/) turns a TMDB trailer key
//     into googlevideo URLs (1080p H.264 + AAC through the web_embedded client, else mweb's 360p itag 18). URLs are
//     IP-bound to the NAS and expire (`expire=`): cached in memory until expire − 10 min. In-flight dedupe, ≤ 2 at a
//     time, a token bucket (≤ 120 / hour — YouTube's guest limit is ≈ 300 videos / h), a 1 h negative cache on
//     bot-check / unavailable. URL resolution only: nothing is downloaded by it.
//   • Warmer — when Home / Movies / Shows / a service page / a title page is built, the hero titles, the first ~8 items
//     of the first 2 rows and Up Next are resolved in the background (low priority, kids rules applied by the trailer
//     lookup), so the first hover is already "ready".
//   • Muxer — GET /api/preview/:kind/:id copy-muxes (ffmpeg -c copy, no transcode) a 60 s fragmented MP4 from the
//     resolved URLs, starting min(10 s, 10 % of the trailer) in (past the studio logos), streamed as it is muxed. ≤ 3
//     muxes at once (503 when busy), ffmpeg is killed when the client goes away, complete clips are kept in a RAM LRU
//     (PREVIEW_RAM_MB, default 640: a 4K clip is ~85 MB) so repeats — and Range requests — are answered from memory. Never written to disk.
//   • Updater — yt-dlp breaks when YouTube changes: the image ships a pinned, SHA-256-verified release; once a day the
//     newest release is fetched from GitHub, verified against its SHA2-256SUMS and used when its --version is newer
//     (PREVIEW_YTDLP_AUTOUPDATE=0 disables). Failures are logged and ignored.
import { egressFetch } from '../live/egress';
import { MediaRelay } from '../live/mediarelay';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough, Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { HomeData, PreviewStatus, TitleKind, TitleSummary } from '../../../shared/types';
export type { PreviewStatus };
import type { LiveCatalog, Session } from '../catalog/catalog';
import type { Config } from '../config';
import { parseRange } from './headstore';
import { plainHead } from './clipHead';
import { detectBars, type Bars } from '../../../shared/letterbox';
import { networkOf } from '../security/ratelimit';
import { loadSecret } from '../security/security';
import { TokenSeal } from '../security/sessions';
import { envNumber } from '../envparse';

const YT_KEY_RE = /^[A-Za-z0-9_-]{11}$/;
export const isYouTubeKey = (k: unknown): k is string => typeof k === 'string' && YT_KEY_RE.test(k);

export interface PreviewVariant {
  height: number;
  videoUrl: string;
  /** separate AAC track (DASH); absent = a progressive format (mweb itag 18) carrying both */
  audioUrl?: string;
  /** false = the audio is not AAC (yt-dlp's acodec): copied as it is. true / unknown (a resolution cached before this field) = AAC,
   *  which every YouTube format the clients ask for is: the mux repacks it for MP4 (an HLS format carries ADTS) */
  aac?: boolean;
  /** the video codec family: absent = H.264 (avc1); vp09 = VP9, copied into MP4 as it is (only for devices that decode it well) */
  codec?: 'avc1' | 'vp09';
  /** the format's bitrate as yt-dlp lists it (kbit/s; an HLS rung lists its peak): ranks two codecs at one height */
  tbr?: number;
}
export interface ResolvedPreview {
  key: string;
  client: string;
  durationSec: number;
  /** tallest first: H.264 up to 1080p, VP9 up to 2160p (see previewLadder) */
  variants: PreviewVariant[];
  /** the HTTP headers yt-dlp says the media URLs want (User-Agent, …) */
  headers: Record<string, string>;
  expiresAt: number;
  resolvedAt: number;
  ms: number;
  /** some of the video's formats are encrypted (yt-dlp has_drm): tv_embedded's URLs for such a video answered 403 on the NAS
   *  (Raw, 10 Dec) where web_embedded's played — the resolver then asks the next client and keeps this one only as a last resort */
  drm?: boolean;
}
/** previews below this are never played from the muxer (blurry when scaled up) */
const MIN_PREVIEW_HEIGHT = Math.max(0, Number(process.env.PREVIEW_MIN_HEIGHT ?? 480));
export type FailKind = 'bot' | 'unavailable' | 'error' | 'timeout' | 'limited';

/** the player clients tried in order. tv_embedded first: it lists the whole ladder (HLS H.264 to 1080p, VP9 to 2160p, plus
 *  the DASH copies), where web_embedded lists only the muxed H.264 HLS rungs (itag 91-96, ≤ 1080p) — measured 10 Dec 2026 on
 *  the NAS: Clayface's trailer has VP9 2160p at ~11 Mbit/s via tv_embedded, 1080p H.264 at ~1.6 Mbit/s is all web_embedded
 *  has. web_embedded still answers for a trailer tv_embedded refuses; mweb only 360p. The -f string picks the primary
 *  (H.264 ≤ 1080 + AAC); the ladder is read from the same JSON's `formats`. */
export const CLIENTS: { name: string; format: string }[] = [
  { name: 'tv_embedded', format: 'bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=1080]' },
  { name: 'web_embedded', format: 'bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=1080]' },
  { name: 'mweb', format: '18/b[height<=360]' },
];

/** third-party hosts are reached only through the VPN proxy when EGRESS_PROXY is set (fails closed: no direct fallback) */
/** Trailers are the exception: YouTube answers "sign in to confirm you're not a bot" to VPN datacenter IPs, so every
 *  yt-dlp resolve failed behind gluetun. PREVIEW_PROXY overrides the proxy for trailer traffic only ('off' = this
 *  host's own connection; unset = EGRESS_PROXY). googlevideo URLs are bound to the resolving IP, so the muxer's fetches
 *  use the same route. Nothing but public trailer clips goes this way. */
const previewProxyUrl = (): string => {
  const o = (process.env.PREVIEW_PROXY ?? '').trim();
  const p = o || (process.env.EGRESS_PROXY ?? '').trim();
  return p && p !== 'off' ? p : '';
};
const vpnProxy = (flag: string): string[] => {
  const p = previewProxyUrl();
  return p ? [flag, p] : [];
};

export function ytdlpArgs(key: string, client: { name: string; format: string }, cacheDir?: string): string[] {
  if (!isYouTubeKey(key)) throw new Error('bad YouTube key');
  // -j (one JSON line) instead of -g: the same format selection, plus the duration (start offset) and the 720p
  // alternative for remote clients from the same call
  return [
    '--ignore-config', '--no-warnings', '--no-playlist', '--no-progress',
    ...(cacheDir ? ['--cache-dir', cacheDir] : []),
    '--js-runtimes', 'node',
    ...vpnProxy('--proxy'),
    '--extractor-args', `youtube:player_client=${client.name}`,
    '-f', client.format, '-j', '--', `https://www.youtube.com/watch?v=${key}`,
  ];
}

/** googlevideo URLs carry `expire=<unix s>` (query) or `/expire/<unix s>/` (path) */
export function expireOf(url: string): number | undefined {
  const m = /[?&/]expire[=/](\d{9,11})(?:[&/]|$)/.exec(url);
  return m ? Number(m[1]) * 1000 : undefined;
}

const httpUrl = (u: unknown): u is string => typeof u === 'string' && /^https?:\/\/[^\s]+$/.test(u);
type YtFormat = { format_id?: string; url?: string; height?: number | null; vcodec?: string; acodec?: string; protocol?: string; tbr?: number | null; fps?: number | null; has_drm?: boolean | string };

/** yt-dlp -j output → what the muxer needs; null when it carries nothing playable */
export function parseResolution(key: string, client: string, stdout: string, now = Date.now(), ms = 0): ResolvedPreview | null {
  const line = stdout.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('{')).pop();
  if (!line) return null;
  let j: YtFormat & { duration?: number; requested_formats?: YtFormat[]; formats?: YtFormat[]; http_headers?: Record<string, unknown> };
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  const hasV = (f: YtFormat) => !!f.vcodec && f.vcodec !== 'none';
  const hasA = (f: YtFormat) => !!f.acodec && f.acodec !== 'none';
  const isAac = (f: YtFormat) => /^mp4a/.test(f.acodec ?? '');
  let primary: PreviewVariant | null = null;
  const req = Array.isArray(j.requested_formats) ? j.requested_formats : [];
  if (req.length >= 2) {
    const v = req.find(hasV);
    const a = req.find((f) => hasA(f) && !hasV(f));
    if (v && a && httpUrl(v.url) && httpUrl(a.url)) primary = { height: Number(v.height) || 0, videoUrl: v.url, audioUrl: a.url, aac: isAac(a) };
  } else if (httpUrl(j.url)) primary = { height: Number(j.height) || 0, videoUrl: j.url, aac: isAac(j) };
  if (!primary || primary.height > 1080) return null;
  const variants = primary.audioUrl ? previewLadder(j.formats ?? [], primary) : [primary];
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(j.http_headers ?? {})) if (typeof v === 'string' && /^[A-Za-z-]{1,40}$/.test(k) && !/[\r\n]/.test(v)) headers[k] = v;
  const exp = variants.flatMap((v) => [v.videoUrl, v.audioUrl]).map((u) => (u ? expireOf(u) : undefined)).filter((x): x is number => !!x);
  const drm = (j.formats ?? []).some((f) => f.has_drm !== undefined && f.has_drm !== false);
  return { key, client, durationSec: Number(j.duration) || 0, variants, headers, expiresAt: exp.length ? Math.min(...exp) : now + 5 * 3600_000, resolvedAt: now, ms, ...(drm ? { drm } : {}) };
}

/**
 * Every rung a device may be given, built from yt-dlp's format list, with the primary's audio (DASH AAC):
 *   • H.264 (avc1) 720 / 1080, VP9 (vp09) 720 – 2160 — video-only formats (the audio is the primary's);
 *   • per codec and height the HLS copy (m3u8) first: googlevideo serves a DASH (https) format at about real time to a guest
 *     (a 60 s clip took 38 s to mux on the NAS, the HLS copy of the same encode 4 s), so a first play stalled; then the
 *     higher bitrate;
 *   • VP9 only from HLS (its DASH copy is WebM, 2-3x fewer bits at one height), AV1 never (YouTube's AV1 rungs carry a
 *     third of VP9's bits and decode in software on most of the devices here);
 *   • never a format yt-dlp flags has_drm (true or "maybe"): some trailers' HLS rungs are FairPlay-encrypted (skd:// keys,
 *     seen on the NAS for Raw's trailer, 10 Dec) and ffmpeg can't open them — those fall back to the DASH copy.
 * The primary (the -f pick) is kept when no H.264 rung of its height was found. Tallest first.
 */
export function previewLadder(formats: YtFormat[], primary: PreviewVariant): PreviewVariant[] {
  const best = new Map<string, YtFormat>();
  const famOf = (f: YtFormat): 'avc1' | 'vp09' | null => {
    const v = f.vcodec ?? '';
    const hls = /m3u8/.test(f.protocol ?? '');
    if (/^avc1/.test(v) && (hls || /^https?$/.test(f.protocol ?? 'https'))) return 'avc1';
    if (/^vp0?9/.test(v) && hls) return 'vp09';
    return null;
  };
  for (const f of formats) {
    const h = Number(f.height) || 0;
    if (!f.vcodec || f.vcodec === 'none' || (f.acodec && f.acodec !== 'none') || !httpUrl(f.url) || h < 720 || (f.has_drm !== undefined && f.has_drm !== false)) continue;
    const fam = famOf(f);
    if (!fam || h > (fam === 'avc1' ? 1080 : 2160) || (Number(f.fps) || 0) > 60) continue;
    const k = `${fam}${h}`;
    const cur = best.get(k);
    const rank = (x: YtFormat) => [/m3u8/.test(x.protocol ?? '') ? 1 : 0, Number(x.tbr) || 0];
    if (!cur) best.set(k, f);
    else {
      const [a1, a2] = rank(f);
      const [b1, b2] = rank(cur);
      if (a1 > b1 || (a1 === b1 && a2 > b2)) best.set(k, f);
    }
  }
  const out: PreviewVariant[] = [...best.entries()].map(([k, f]) => ({
    height: Number(f.height),
    videoUrl: f.url!,
    audioUrl: primary.audioUrl,
    aac: primary.aac,
    codec: k.startsWith('vp09') ? 'vp09' : 'avc1',
    tbr: Math.round(Number(f.tbr) || 0),
  }));
  if (!out.some((v) => v.codec === 'avc1' && v.height === primary.height)) out.push({ ...primary, codec: 'avc1' });
  return out.sort((a, b) => b.height - a.height || (a.codec === 'avc1' ? -1 : 1));
}

/** what a device asked for: the picture height it shows (device pixels) and the tallest VP9 it decodes smoothly (0 = none) */
export interface FullVideoStatus {
  ready: boolean;
  state?: 'ready' | 'pending' | 'failed' | 'idle';
  height?: number;
  codec?: 'avc1' | 'vp09';
  durationSec?: number;
  url?: string;
}
export interface PreviewWant {
  need: number;
  vp9: number;
  /** asked by the Fire TV app's native preview player (n=1): carried on the clip URL so the clip matches the status */
  native?: boolean;
  /** the device can't read a video frame (the Fire TV / Android TV web view and its native player): only the server's measured
   *  bars can fit its picture, so its clip is "ready" once they are known (Edison, 12 Dec 2026: the fit must happen unseen) */
  frameless?: boolean;
}
export const DEFAULT_WANT: PreviewWant = { need: 1080, vp9: 0 };
/** ?h=<px>&v=<px> → a want (bounded; absent = an older app: 1080p H.264, as before) */
/** an Android web view (the Fire TV / Android TV app): it plays a VP9 clip's sound with NO picture and draws at 1080 */
const ANDROID_WEBVIEW_UA = /; wv\)|AFT\w|evsiuCinemaTV/;
export function parseWant(q: { h?: unknown; v?: unknown; n?: unknown }, userAgent?: string): PreviewWant {
  const n = (x: unknown, d: number) => {
    const v = Math.round(Number(x));
    return Number.isFinite(v) && v >= 0 ? Math.min(4320, v) : d;
  };
  const want = { need: Math.max(144, n(q.h, DEFAULT_WANT.need)), vp9: n(q.v, 0) };
  // the app's own rule says so too (previewQuality.ts), but a stick still running a page loaded before that rule (its
  // cached shell, 10 Dec 23:40Z: h=4320&v=2160 an hour after the fix went live) got the 4K VP9 clip: a black banner
  // (n=1: the app's own native player asks, behind the web view: that one decodes VP9 4K in hardware)
  if (userAgent && ANDROID_WEBVIEW_UA.test(userAgent)) return q.n === '1' ? { ...want, native: true, frameless: true } : { need: Math.min(want.need, 1080), vp9: 0, frameless: true };
  return want;
}
/**
 * The variant for a device: the shortest rung at least as tall as the picture it shows (the app adds its own headroom where
 * a letterboxed trailer is zoomed), else the tallest; at that height VP9 when it carries more picture
 * (VP9 ≈ 1.4x H.264 per bit), else H.264. Never above `maxHeight` (remote links), never a VP9 the device can't decode well.
 */
export function pickPreviewVariant(variants: PreviewVariant[], maxHeight: number, want: PreviewWant = DEFAULT_WANT): PreviewVariant {
  const ok = variants.filter((v) => v.height <= maxHeight && (v.codec !== 'vp09' || v.height <= want.vp9));
  if (!ok.length) return variants.slice().sort((a, b) => a.height - b.height)[0]!;
  const heights = [...new Set(ok.map((v) => v.height))].sort((a, b) => a - b);
  const h = heights.find((x) => x >= want.need) ?? heights[heights.length - 1]!;
  const score = (v: PreviewVariant) => (v.tbr ?? 0) * (v.codec === 'vp09' ? 1.4 : 1);
  return ok.filter((v) => v.height === h).sort((a, b) => score(b) - score(a) || (a.codec === 'vp09' ? 1 : -1))[0]!;
}
/** the RAM-cache key of one variant (H.264 keeps the old `key:height` form) */
export const clipKey = (key: string, v: PreviewVariant): string => `${key}:${v.codec === 'vp09' ? 'vp09-' : ''}${v.height}`;

export function classifyFailure(stderr: string): FailKind {
  if (/not a bot/i.test(stderr)) return 'bot';
  if (/video unavailable|private video|has been removed|not available|members-only|confirm your age|age-restricted|playback on other websites|copyright|blocked it|no video formats|requested format is not available/i.test(stderr)) return 'unavailable';
  return 'error';
}

/** a token bucket: `burst` tokens, refilled at `perHour - burst` per hour, so any hour sees at most `perHour` */
export class TokenBucket {
  private tokens: number;
  private last: number;
  readonly capacity: number;
  private readonly perMs: number;
  constructor(perHour: number, private now: () => number = Date.now) {
    this.capacity = Math.max(1, Math.round(perHour * 0.3));
    this.perMs = Math.max(0, perHour - this.capacity) / 3600_000;
    this.tokens = this.capacity;
    this.last = now();
  }
  private refill() {
    const n = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + (n - this.last) * this.perMs);
    this.last = n;
  }
  available(): number {
    this.refill();
    return this.tokens;
  }
  /** takes one token when at least `reserve` remain afterwards */
  take(reserve = 0): boolean {
    this.refill();
    if (this.tokens - 1 < reserve) return false;
    this.tokens -= 1;
    return true;
  }
  msUntil(n: number): number {
    this.refill();
    return this.tokens >= n ? 0 : this.perMs > 0 ? Math.ceil((n - this.tokens) / this.perMs) : Infinity;
  }
}

export type ExecResult = { code: number; stdout: string; stderr: string; timedOut?: boolean };
export type Runner = (bin: string, args: string[], timeoutMs: number) => Promise<ExecResult>;
const execRunner: Runner = (bin, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (e?.message ?? ''), timedOut: !!e?.killed });
    });
  });

export interface ResolverOptions {
  bin: () => string;
  run?: Runner;
  maxConcurrent?: number;
  perHour?: number;
  negativeMs?: number;
  /** a transient failure (crash, timeout) is retried after this */
  retryMs?: number;
  timeoutMs?: number;
  /** URLs are re-resolved this long before they expire */
  marginMs?: number;
  cacheDir?: string;
  now?: () => number;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}
type Job = { key: string; prio: 'high' | 'low'; done: (r: ResolvedPreview | null) => void };

export class PreviewResolver {
  private cache = new Map<string, ResolvedPreview>();
  private negative = new Map<string, { kind: FailKind; until: number }>();
  private inflight = new Map<string, Promise<ResolvedPreview | null>>();
  private queue: Job[] = [];
  private running = 0;
  private wake: ReturnType<typeof setTimeout> | null = null;
  readonly bucket: TokenBucket;
  readonly stats = { resolutions: 0, ok: 0, failures: { bot: 0, unavailable: 0, error: 0, timeout: 0, limited: 0 } as Record<FailKind, number>, lastMs: 0, lastError: '' as string, lastErrorAt: 0, maxRunning: 0 };
  private readonly o: Required<Omit<ResolverOptions, 'cacheDir' | 'log'>> & Pick<ResolverOptions, 'cacheDir' | 'log'>;
  constructor(o: ResolverOptions) {
    const given = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as ResolverOptions;
    this.o = { run: execRunner, maxConcurrent: 3, perHour: 300, negativeMs: 3600_000, retryMs: 5 * 60_000, timeoutMs: 45_000, marginMs: 10 * 60_000, now: Date.now, ...given };
    this.bucket = new TokenBucket(this.o.perHour, this.o.now);
  }
  /** a usable resolution (not within 10 min of expiry) */
  get(key: string): ResolvedPreview | undefined {
    const e = this.cache.get(key);
    if (!e) return undefined;
    if (this.o.now() < e.expiresAt - this.o.marginMs) return e;
    this.cache.delete(key);
    return undefined;
  }
  failed(key: string): FailKind | undefined {
    const n = this.negative.get(key);
    if (!n) return undefined;
    if (this.o.now() < n.until) return n.kind;
    this.negative.delete(key);
    return undefined;
  }
  state(key: string): 'ready' | 'pending' | 'failed' | 'idle' {
    if (this.get(key)) return 'ready';
    if (this.inflight.has(key)) return 'pending';
    if (this.failed(key)) return 'failed';
    return 'idle';
  }
  /** forget everything (tests / ops) */
  clear(): void {
    this.cache.clear();
    this.negative.clear();
  }
  /** forget a resolution whose URLs stopped working (403 from googlevideo: expired / IP changed) */
  invalidate(key: string): void {
    this.cache.delete(key);
  }
  /** resolve (or join the resolution of) a key; null = not available (negative-cached, rate-limited, failed) */
  resolve(key: string, prio: 'high' | 'low' = 'high'): Promise<ResolvedPreview | null> {
    if (!isYouTubeKey(key)) return Promise.reject(new Error('bad YouTube key'));
    const hit = this.get(key);
    if (hit) return Promise.resolve(hit);
    if (this.failed(key)) return Promise.resolve(null);
    const running = this.inflight.get(key);
    if (running) {
      // someone is waiting for it now: a queued background job moves up
      if (prio === 'high') for (const j of this.queue) if (j.key === key) j.prio = 'high';
      if (prio === 'high') this.pump();
      return running;
    }
    if (prio === 'low' && this.queue.filter((j) => j.prio === 'low').length >= 200) return Promise.resolve(null);
    const p = new Promise<ResolvedPreview | null>((done) => this.queue.push({ key, prio, done })).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    this.pump();
    return p;
  }
  private pump() {
    if (this.wake) {
      clearTimeout(this.wake);
      this.wake = null;
    }
    while (this.running < this.o.maxConcurrent && this.queue.length) {
      let i = this.queue.findIndex((j) => j.prio === 'high');
      if (i < 0) i = 0;
      const job = this.queue[i];
      // background warming leaves a quarter of the bucket for people hovering right now
      const reserve = job.prio === 'low' ? Math.ceil(this.bucket.capacity / 4) : 0;
      if (!this.bucket.take(reserve)) {
        // a person is waiting: queue for the next token (up to 20 s) rather than dropping the ask
        if (job.prio === 'high' && this.bucket.msUntil(1) <= 20_000) {
          const ms = this.bucket.msUntil(1);
          this.wake = setTimeout(() => this.pump(), Math.max(500, ms));
          this.wake.unref?.();
          return;
        }
        if (job.prio === 'high') {
          this.queue.splice(i, 1);
          this.stats.failures.limited++;
          job.done(null);
          continue;
        }
        const ms = this.bucket.msUntil(reserve + 1);
        if (Number.isFinite(ms)) {
          this.wake = setTimeout(() => this.pump(), Math.max(1000, ms));
          this.wake.unref?.();
        }
        return;
      }
      this.queue.splice(i, 1);
      this.running++;
      this.stats.maxRunning = Math.max(this.stats.maxRunning, this.running);
      void this.run(job.key)
        .catch(() => null)
        .then((r) => job.done(r))
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
  private async run(key: string): Promise<ResolvedPreview | null> {
    const t0 = this.o.now();
    this.stats.resolutions++;
    const kinds: FailKind[] = [];
    let lastErr = '';
    let lowRes: ResolvedPreview | null = null;
    let drmRes: ResolvedPreview | null = null;
    for (const client of CLIENTS) {
      const r = await this.o.run(this.o.bin(), ytdlpArgs(key, client, this.o.cacheDir), this.o.timeoutMs).catch((e: Error) => ({ code: 1, stdout: '', stderr: String(e?.message ?? e) }) as ExecResult);
      if (r.code === 0) {
        const res = parseResolution(key, client.name, r.stdout, this.o.now(), this.o.now() - t0);
        // a result below the minimum height is kept only if no later client does better (a blurry clip is never played);
        // so is one of a DRM video (its URLs may refuse ffmpeg): the next client is asked first
        if (res && res.drm && client !== CLIENTS[CLIENTS.length - 1]) {
          drmRes ??= res;
          continue;
        }
        if (res && (res.variants[0]?.height ?? 0) < MIN_PREVIEW_HEIGHT && client !== CLIENTS[CLIENTS.length - 1]) {
          if (!lowRes || (res.variants[0]?.height ?? 0) > (lowRes.variants[0]?.height ?? 0)) lowRes = res;
          continue;
        }
        // the last client's answer (mweb 360p) loses to a taller one kept on the way (a low-res or a DRM video's result)
        const h = (x: ResolvedPreview | null) => x?.variants[0]?.height ?? 0;
        const best = !res || h(res) >= MIN_PREVIEW_HEIGHT ? res : [res, lowRes, drmRes].reduce<ResolvedPreview | null>((a, b) => (h(b) > h(a) ? b : a), null);
        if (best) {
          const res = best;
          this.cache.set(key, res);
          if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value as string);
          this.negative.delete(key);
          this.stats.ok++;
          this.stats.lastMs = res.ms;
          return res;
        }
        kinds.push('unavailable');
        lastErr = 'no playable format';
      } else {
        const kind = r.timedOut ? 'timeout' : classifyFailure(r.stderr);
        kinds.push(kind);
        lastErr = (r.stderr.split('\n').find((l) => /ERROR/.test(l)) ?? r.stderr).slice(0, 300);
      }
    }
    const kept = [lowRes, drmRes].reduce<ResolvedPreview | null>((a, b) => ((b?.variants[0]?.height ?? 0) > (a?.variants[0]?.height ?? 0) ? b : a), null);
    if (kept) {
      this.cache.set(key, kept);
      this.negative.delete(key);
      this.stats.ok++;
      return kept;
    }
    const kind: FailKind = kinds.includes('bot') ? 'bot' : kinds.includes('unavailable') ? 'unavailable' : kinds.includes('timeout') ? 'timeout' : 'error';
    this.stats.failures[kind]++;
    this.stats.lastError = `${kind}: ${lastErr}`;
    this.stats.lastErrorAt = this.o.now();
    this.negative.set(key, { kind, until: this.o.now() + (kind === 'unavailable' ? this.o.negativeMs : kind === 'bot' ? Math.min(this.o.negativeMs, 10 * 60_000) : this.o.retryMs) });
    if (this.negative.size > 5000) this.negative.delete(this.negative.keys().next().value as string);
    this.o.log?.('preview: yt-dlp could not resolve a trailer', { key, kind, error: lastErr });
    return null;
  }
  health() {
    return {
      cached: [...this.cache.values()].filter((e) => this.o.now() < e.expiresAt - this.o.marginMs).length,
      negative: this.negative.size,
      inflight: this.inflight.size,
      running: this.running,
      queued: this.queue.length,
      tokens: Math.floor(this.bucket.available()),
      perHour: this.o.perHour,
      ...this.stats,
      failures: { ...this.stats.failures },
    };
  }
}

// ---------- letterbox bars, measured once on the server ----------
/**
 * The trailer's black bars, from a complete clip in RAM: ffmpeg decodes only its keyframes (one every few seconds: cheap),
 * scaled to 64x36 grey, and shared/letterbox's detectBars reads each; the smallest bars any picture frame shows win (a
 * title card on black must not zoom the whole clip). The app used to sample a frame onto a canvas itself — on the Fire TV
 * web view that read fails (logcat 10 Dec: "ProduceSkia … incompatible backing: AndroidVideoImage", a GL error per try,
 * retried every 120 ms for ~1 s) and stalled the picture. Undefined: no picture frame was readable.
 */
export async function clipBars(ffmpeg: string, body: Buffer, timeoutMs = 15_000): Promise<Bars | undefined> {
  const W = 64;
  const H = 36;
  const out = await new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    let p: ChildProcess;
    try {
      p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-skip_frame', 'nokey', '-i', 'pipe:0', '-vf', `scale=${W}:${H},format=gray`, '-frames:v', '24', '-f', 'rawvideo', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve(Buffer.alloc(0));
    }
    const k = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    k.unref?.();
    p.stdout!.on('data', (c: Buffer) => chunks.push(c));
    p.on('error', () => resolve(Buffer.alloc(0)));
    p.on('close', () => {
      clearTimeout(k);
      resolve(Buffer.concat(chunks));
    });
    p.stdin!.on('error', () => undefined);
    p.stdin!.end(body);
  });
  const found: Bars[] = [];
  for (let o = 0; o + W * H <= out.length; o += W * H) {
    const b = detectBars(out.subarray(o, o + W * H), W, H);
    if (b) found.push(b);
  }
  if (!found.length) return undefined;
  const min = (k: keyof Bars) => Math.min(...found.map((b) => b[k]));
  return { top: min('top'), bottom: min('bottom'), left: min('left'), right: min('right') };
}

// ---------- where the picture ends, measured once on the server ----------
/** tail frames are sampled at this rate (per second) and size (grey) */
const TAIL_FPS = 10;
const TAIL_W = 32;
const TAIL_H = 18;
/** how much of the clip's end is looked at (s) */
const TAIL_WINDOW_S = 15;
/**
 * A closing frame: black (a title card's white logo on black still counts), or a dim frame that is frozen against the one before it
 * (a dark title slate or a YouTube end screen holds still for seconds). Dim footage that moves is never one: a dark-graded trailer
 * (The Body, 11 Dec: mean luma 15-20 for its last 15 s of real scenes) was being cut 15 s early by a "mostly dark" rule alone.
 */
export function darkFrame(px: Uint8Array, prev?: Uint8Array): boolean {
  let sum = 0;
  let black = 0;
  let dim = 0;
  let diff = 0;
  const still = prev !== undefined && prev.length === px.length;
  for (let i = 0; i < px.length; i++) {
    const v = px[i]!;
    sum += v;
    if (v < 24) black++;
    if (v < 32) dim++;
    if (still) diff += Math.abs(v - prev[i]!);
  }
  const n = px.length || 1;
  if (sum / n < 16 && black / n >= 0.9) return true;
  return still && sum / n < 28 && dim / n >= 0.85 && diff / n < 0.25;
}
/**
 * Where the closing black / title card starts, in seconds before the end of the sampled frames (`fps` per second): the earliest
 * dark frame from which at least 80 % of what follows is dark. A short cut to black mid-trailer (followed by picture) never
 * counts. Undefined: the clip ends on picture, or the dark tail is under half a second.
 */
export function darkTailSec(dark: boolean[], fps = TAIL_FPS): number | undefined {
  const n = dark.length;
  let cut = -1;
  let darkAfter = 0;
  for (let i = n - 1; i >= 0; i--) {
    if (dark[i]) darkAfter++;
    if (dark[i] && darkAfter / (n - i) >= 0.8) cut = i;
  }
  if (cut < 0) return undefined;
  const tail = (n - cut) / fps;
  return tail >= 0.5 ? tail : undefined;
}
/** subtitle frames are sampled at this rate (per second) and size (grey) */
const SUB_FPS = 2;
const SUB_W = 320;
const SUB_H = 180;
/**
 * Subtitles burned into the trailer's picture (Prime Video uploads its trailers with them: Edison, 11 Dec, "the man in the bag banner,
 * i see subtitles" — no caption track to turn off, the words are pixels). In each frame (320x180 grey), inside the picture (letterbox bars
 * found from the frames' median row brightness), the band 70-96 % down the picture: bright pixels (≥ 190) with a dark one (≤ 60) within
 * 2 px left or right — the sharp edge of outlined / shadowed white text. A frame counts when those form one short centred block (a
 * subtitle line or two), not lights or signs scattered across the band. Measured on the five 11 Dec heroes: subtitled trailers 12 % and
 * 46 % of frames, clean ones 0-1 %; a trailer is subtitled from 6 % (and at least 4 frames).
 */
export function burnedSubtitles(frames: Uint8Array[], W = SUB_W, H = SUB_H): boolean {
  if (frames.length < 8) return false;
  // the picture's rows: brighter than the bars in the median frame
  const rowMed: number[] = [];
  for (let y = 0; y < H; y++) {
    const m = frames.map((f) => {
      let sum = 0;
      for (let x = 0; x < W; x++) sum += f[y * W + x]!;
      return sum / W;
    });
    m.sort((p, q) => p - q);
    rowMed.push(m[m.length >> 1]!);
  }
  let top = rowMed.findIndex((v) => v > 12);
  let bot = H - 1 - [...rowMed].reverse().findIndex((v) => v > 12);
  if (top < 0 || bot <= top) (top = 0), (bot = H - 1);
  const ph = bot - top + 1;
  const y0 = top + Math.floor(ph * 0.7);
  const y1 = top + Math.floor(ph * 0.96);
  const x0 = Math.floor(W * 0.12);
  const x1 = Math.floor(W * 0.88);
  let flagged = 0;
  for (const f of frames) {
    let n = 0, ys = Infinity, ye = -1, xs = Infinity, xe = -1, xsum = 0;
    for (let y = y0; y < y1; y++) {
      const r = y * W;
      for (let x = x0; x < x1; x++) {
        if (f[r + x]! < 190) continue;
        let edge = false;
        for (let d = -2; d <= 2 && !edge; d++) if (d && f[r + x + d]! <= 60) edge = true;
        if (!edge) continue;
        n++;
        xsum += x;
        if (y < ys) ys = y;
        if (y > ye) ye = y;
        if (x < xs) xs = x;
        if (x > xe) xe = x;
      }
    }
    if (n < 10) continue;
    if (ye - ys + 1 <= ph * 0.2 && Math.abs((xs + xe) / 2 - W / 2) < W * 0.07 && Math.abs(xsum / n - W / 2) < W * 0.1 && xe - xs > W * 0.06) flagged++;
  }
  return flagged >= 4 && flagged / frames.length >= 0.06;
}

/** bumped when clipLook's measure changes (2: dim footage that moves is no longer a closing frame) */
export const LOOK_V = 2;
export interface ClipLook {
  /** the clip's real length (s) */
  lengthSec: number;
  /** where its picture ends (s from its start): before a closing black / title card / end screen */
  endSec: number;
  /** the trailer has subtitles burned into its picture */
  subtitles: boolean;
  /** how it was measured: looks saved by an older measure are measured again */
  v?: number;
}
/**
 * One look at a complete clip (once per trailer): its real length, where its picture ends — a trailer that runs to its end closes on
 * black, a title card or the uploader's end screen, and the banner showed that for a second or two before going back to the artwork
 * (Edison, 11 Dec: "the banner still turns blank"; live probe: luma 0 from 56.6 s of a 58 s clip) — and whether it has burned-in
 * subtitles. One ffmpeg decode of the clip (written to a temp file for it), two tiny grey outputs: 10 fps 32x18 for the end, 2 fps
 * 320x180 for subtitles. Undefined: not measurable.
 */
export async function clipLook(ffmpeg: string, body: Buffer, timeoutMs = 60_000): Promise<ClipLook | undefined> {
  const dir = join(tmpdir(), 'evsiu-preview-look');
  const stem = join(dir, `${process.pid}-${createHash('sha1').update(body.subarray(0, 4096)).digest('hex').slice(0, 12)}-${Date.now()}`);
  const file = `${stem}.mp4`;
  const tailFile = `${stem}.tail`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, body);
  } catch {
    return undefined;
  }
  try {
    const { out, err } = await new Promise<{ out: Buffer; err: string }>((resolve) => {
      const chunks: Buffer[] = [];
      let errText = '';
      let p: ChildProcess;
      try {
        p = spawn(ffmpeg, [
          '-hide_banner', '-nostdin', '-threads', '2', '-skip_loop_filter', 'all', '-i', file,
          '-filter_complex', `[0:v]split=2[a][b];[a]fps=${SUB_FPS},scale=${SUB_W}:${SUB_H},format=gray[s];[b]fps=${TAIL_FPS},scale=${TAIL_W}:${TAIL_H},format=gray[t]`,
          '-map', '[s]', '-f', 'rawvideo', 'pipe:1', '-map', '[t]', '-f', 'rawvideo', '-y', tailFile,
        ], { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        return resolve({ out: Buffer.alloc(0), err: '' });
      }
      const k = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
      k.unref?.();
      p.stdout!.on('data', (c: Buffer) => chunks.push(c));
      p.stderr!.on('data', (c: Buffer) => (errText.length < 20_000 ? (errText += c.toString()) : undefined));
      p.on('error', () => resolve({ out: Buffer.alloc(0), err: '' }));
      p.on('close', () => {
        clearTimeout(k);
        resolve({ out: Buffer.concat(chunks), err: errText });
      });
    });
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
    const lengthSec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
    let tail: Buffer;
    try {
      tail = readFileSync(tailFile);
    } catch {
      return undefined;
    }
    const tsz = TAIL_W * TAIL_H;
    if (!Number.isFinite(lengthSec) || lengthSec <= 0 || tail.length < tsz) return undefined;
    const dark: boolean[] = [];
    for (let o = Math.max(0, tail.length - TAIL_WINDOW_S * TAIL_FPS * tsz); o + tsz <= tail.length; o += tsz) {
      dark.push(darkFrame(tail.subarray(o, o + tsz), o >= tsz ? tail.subarray(o - tsz, o) : undefined));
    }
    const t = darkTailSec(dark);
    const ssz = SUB_W * SUB_H;
    const frames: Uint8Array[] = [];
    for (let o = 0; o + ssz <= out.length; o += ssz) frames.push(out.subarray(o, o + ssz));
    return { lengthSec: r1(lengthSec), endSec: r1(t === undefined ? lengthSec : Math.max(0, lengthSec - t)), subtitles: burnedSubtitles(frames), v: LOOK_V };
  } finally {
    for (const f of [file, tailFile]) {
      try {
        rmSync(f, { force: true });
      } catch {
        /* gone already */
      }
    }
  }
}
const r1 = (x: number) => Math.floor(x * 10) / 10;

// ---------- RAM clip cache ----------
export interface Clip {
  body: Buffer;
  /** what makes it a plain MP4 (clipHead.ts); null = it goes out as it was made */
  plain?: { head: Buffer; from: number } | null;
  height: number;
  startSec: number;
  at: number;
}
export class ClipCache {
  private m = new Map<string, Clip>();
  private bytes = 0;
  hits = 0;
  constructor(readonly maxBytes: number) {}
  get(k: string): Clip | undefined {
    const c = this.m.get(k);
    if (!c) return undefined;
    this.hits++;
    this.m.delete(k);
    this.m.set(k, c);
    return c;
  }
  set(k: string, c: Clip): void {
    if (c.body.length > this.maxBytes) return;
    const old = this.m.get(k);
    if (old) {
      this.bytes -= old.body.length;
      this.m.delete(k);
    }
    while (this.bytes + c.body.length > this.maxBytes && this.m.size) {
      const [ok, ov] = this.m.entries().next().value as [string, Clip];
      this.m.delete(ok);
      this.bytes -= ov.body.length;
    }
    this.m.set(k, c);
    this.bytes += c.body.length;
  }
  delete(prefix: string): void {
    for (const [k, c] of this.m)
      if (k.startsWith(prefix)) {
        this.m.delete(k);
        this.bytes -= c.body.length;
      }
  }
  get size() {
    return this.m.size;
  }
  get usedBytes() {
    return this.bytes;
  }
}

// ---------- ffmpeg copy-mux ----------
export function previewStart(durationSec: number): number {
  return Math.round(Math.min(10, durationSec > 0 ? durationSec * 0.1 : 10) * 10) / 10;
}
/**
 * Separate video and audio inputs (the ladder's HLS video + the primary's audio) must start on the SAME instant: ffmpeg's
 * copy seek lands the video on the keyframe before the start (here 16.05 s for 17 s) and the audio elsewhere, and a
 * fragmented MP4 (no edit list) then stretches the later track's first sample over the gap — browsers play the sound ~1 s
 * early (Edison, 10 Dec: "the audio doesn't line up with the trailer previews"). With `kf` (that keyframe, probed first)
 * the video keeps its own seek and the audio starts 0.1 s before that keyframe, with -itsoffset putting it back on the
 * video's clock (both read as "source time - startSec"). Seeking the HLS video to the keyframe itself is no good: the
 * playlist's rounded segment lengths put the target in the previous segment (16.0499 landed on 10.68 s, 5.4 s early).
 * Measured on the NAS (FVO6mUQMon8, 17 s): audio from -1.071 s, contiguous; video keyframe -1.017 s; copy only.
 */
export function ffmpegArgs(v: PreviewVariant, headers: Record<string, string>, startSec: number, durSec: number, viaProxy = true, kf?: number): string[] {
  const ua = Object.entries(headers).find(([k]) => k.toLowerCase() === 'user-agent')?.[1];
  const extra = Object.entries(headers)
    .filter(([k]) => k.toLowerCase() !== 'user-agent')
    .map(([k, x]) => `${k}: ${x}\r\n`)
    .join('');
  const input = (url: string, ss = startSec, off?: number) => [
    ...(viaProxy ? vpnProxy('-http_proxy') : []), ...(ua ? ['-user_agent', ua] : []), ...(extra ? ['-headers', extra] : []), '-rw_timeout', '10000000',
    ...(off !== undefined ? ['-itsoffset', String(off)] : []), '-ss', String(ss), '-i', url,
  ];
  const r4 = (x: number) => Math.round(x * 10000) / 10000;
  const aSs = kf !== undefined ? Math.max(0, r4(kf - 0.1)) : startSec;
  const audio = (url: string) => (kf !== undefined ? input(url, aSs, r4(aSs - startSec)) : input(url));
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...input(v.videoUrl),
    ...(v.audioUrl ? audio(v.audioUrl) : []),
    '-map', '0:v:0', '-map', v.audioUrl ? '1:a:0' : '0:a:0?',
    // HLS sources (web_embedded answers with an m3u8 since Dec 2026) carry ADTS AAC, which MP4 refuses: ffmpeg died after ~55 KB with
    // "Malformed AAC bitstream" and every trailer failed. The filter repacks ADTS and passes MP4-style AAC (DASH) through untouched.
    // (AAC only: the filter refuses any other codec, e.g. the Opus test reel)
    '-c', 'copy', ...(v.aac !== false ? ['-bsf:a', 'aac_adtstoasc'] : []),
    // H.264 can carry closed captions inside the picture stream (CEA-608 in SEI units, as YouTube's HLS does) and Safari shows
    // them by itself: previews never have subtitles (Edison, 10 Dec), so the SEI units are dropped (nothing else lives there)
    ...(v.codec !== 'vp09' ? ['-bsf:v', 'filter_units=remove_types=6'] : []),
    '-t', String(durSec),
    // delay_moov: the header waits for the first sound packet. Written before it, a clip whose AAC came as ADTS (HLS sources) had no
    // decoder settings for its sound: Chromium and the TV player guess them, Gecko (the Zidoo's app, Firefox) drops the track and
    // the preview is silent (22 Dec 2026). use_editlist 0 keeps the clock exactly as it was (see above: no edit list).
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof+delay_moov', '-use_editlist', '0',
    '-f', 'mp4', 'pipe:1',
  ];
}

/** where ffmpeg's copy seek to `startSec` lands the video: the keyframe at or before it (s); null when the probe fails */
export function probeKeyframe(ffprobe: string, url: string, headers: Record<string, string>, startSec: number, viaProxy: boolean, timeoutMs = 6000, signal?: AbortSignal): Promise<number | null> {
  const ua = Object.entries(headers).find(([k]) => k.toLowerCase() === 'user-agent')?.[1];
  const extra = Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'user-agent').map(([k, x]) => `${k}: ${x}\r\n`).join('');
  const args = [
    '-v', 'error', ...(viaProxy ? vpnProxy('-http_proxy') : []), ...(ua ? ['-user_agent', ua] : []), ...(extra ? ['-headers', extra] : []), '-rw_timeout', '10000000',
    '-read_intervals', `${startSec}%+#1`, '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', url,
  ];
  return new Promise((resolve) => {
    execFile(ffprobe, args, { timeout: timeoutMs, maxBuffer: 64 * 1024, signal }, (err, out) => {
      const k = Number(String(out ?? '').trim().split('\n')[0]);
      resolve(!err && Number.isFinite(k) && k >= 0 && k <= startSec + 0.5 ? k : null);
    });
  });
}

type Sub = { chunk: (b: Buffer) => void; end: (err?: Error) => void };
/** one running ffmpeg mux; late joiners get what was muxed so far, then follow it live */
class Mux {
  chunks: Buffer[] = [];
  bytes = 0;
  done = false;
  error: Error | null = null;
  subs = new Set<Sub>();
  /** a pre-buffer (no client yet): finishes into the RAM cache even with nobody watching */
  keep: boolean;
  proc: ChildProcess | null = null;
  killed = false;
  readonly startedAt = Date.now();
  firstByteMs = -1;
  /** `args` may still be on the way (a keyframe probe first): ffmpeg starts when they arrive, unless killed meanwhile */
  constructor(bin: string, args: string[] | Promise<string[]>, keep: boolean, private maxBytes: number, onDone: (m: Mux) => void) {
    this.keep = keep;
    let err = '';
    const finish = (code: number | null, e?: Error) => {
      if (this.done) return;
      this.done = true;
      if (code !== 0 || e) this.error = e ?? new Error(`ffmpeg exited ${code}${this.killed ? ' (killed)' : ''}: ${err.trim().slice(-300)}`);
      // the RAM cache first, so a request right after the end is a hit
      onDone(this);
      for (const s of this.subs) s.end(this.error ?? undefined);
      this.subs.clear();
    };
    this.finishNow = finish;
    const go = (a: string[]) => {
      if (this.killed) return finish(null, new Error('ffmpeg exited null (killed)'));
      const proc = spawn(bin, a, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = proc;
      this.wire(proc, (e) => (err = (err + e).slice(-2000)), finish);
    };
    if (Array.isArray(args)) go(args);
    else args.then(go, (e: Error) => finish(null, e));
  }
  private wire(proc: ChildProcess, stderr: (s: string) => void, finish: (code: number | null, e?: Error) => void) {
    proc.stderr!.on('data', (d: Buffer) => stderr(d.toString()));
    proc.stdout!.on('data', (c: Buffer) => {
      if (this.firstByteMs < 0) this.firstByteMs = Date.now() - this.startedAt;
      this.bytes += c.length;
      if (this.bytes <= this.maxBytes) this.chunks.push(c);
      else this.chunks = [];
      for (const s of this.subs) s.chunk(c);
    });
    proc.on('error', (e) => finish(null, e));
    proc.on('close', (code) => finish(code));
  }
  subscribe(s: Sub): () => void {
    for (const c of this.chunks) s.chunk(c);
    if (this.done) {
      s.end(this.error ?? undefined);
      return () => undefined;
    }
    this.subs.add(s);
    return () => {
      this.subs.delete(s);
      if (!this.subs.size && !this.keep && !this.done) this.kill();
    };
  }
  kill() {
    if (this.done || this.killed) return;
    this.killed = true;
    // still waiting for the keyframe probe: no ffmpeg yet, so it ends here (its slot frees at once)
    this.onKill?.();
    if (!this.proc) return this.finishNow?.(null, new Error('ffmpeg exited null (killed)'));
    try {
      this.proc.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  private finishNow?: (code: number | null, e?: Error) => void;
  /** stops what runs before ffmpeg (the keyframe probe) */
  onKill?: () => void;
  complete(): Buffer | null {
    return this.done && !this.error && this.bytes > 0 && this.bytes <= this.maxBytes ? Buffer.concat(this.chunks) : null;
  }
}

export interface MuxerOptions {
  ffmpeg?: string;
  ffprobe?: string;
  maxMuxes?: number;
  ramBytes?: number;
  clipSec?: number;
  /** the fetch that reaches third-party hosts (through the VPN proxy): ffmpeg then reads them through a loopback relay */
  relayFetch?: typeof fetch;
  /** a complete clip landed in RAM (the letterbox check reads it) */
  onComplete?: (cacheKey: string, body: Buffer) => void;
}
export class PreviewMuxer {
  private relay: MediaRelay | null = null;
  readonly clips: ClipCache;
  private running = new Map<string, Mux>();
  readonly ffmpeg: string;
  readonly ffprobe: string;
  readonly maxMuxes: number;
  readonly clipSec: number;
  readonly stats = { muxes: 0, failed: 0, killed: 0, busy: 0, ramHits: 0, lastFirstByteMs: -1, lastMuxMs: -1 };
  private onComplete?: (cacheKey: string, body: Buffer) => void;
  constructor(o: MuxerOptions = {}, private onFail?: (cacheKey: string, err: Error, bytes: number) => void) {
    this.onComplete = o.onComplete;
    this.ffmpeg = o.ffmpeg ?? 'ffmpeg';
    this.ffprobe = o.ffprobe ?? this.ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
    this.maxMuxes = o.maxMuxes ?? 3;
    this.clipSec = o.clipSec ?? 60;
    this.clips = new ClipCache(o.ramBytes ?? 640 * 1024 * 1024);
    if (o.relayFetch) {
      this.relay = new MediaRelay(o.relayFetch);
      void this.relay.start().catch(() => (this.relay = null));
    }
  }
  get active(): number {
    return this.running.size;
  }
  /** pids of running muxes (tests: abort kills ffmpeg) */
  pids(): number[] {
    return [...this.running.values()].map((m) => m.proc?.pid ?? -1);
  }
  /** join a running mux or start one; null = too many muxes running */
  /** `full`: the whole video from 0 (a trailer / clip opened from the title page), not the 60 s preview cut */
  open(cacheKey: string, r: ResolvedPreview, v: PreviewVariant, keep = false, full = false): { mux: Mux; startSec: number } | null {
    const startSec = full ? 0 : previewStart(r.durationSec);
    const durSec = full ? Math.max(this.clipSec, Math.ceil(r.durationSec || 0) + 5) : this.clipSec;
    const cur = this.running.get(cacheKey);
    if (cur) {
      if (keep) cur.keep = true;
      return { mux: cur, startSec };
    }
    if (this.running.size >= this.maxMuxes) {
      this.stats.busy++;
      return null;
    }
    this.stats.muxes++;
    // behind the VPN proxy ffmpeg reads plain HTTP from the loopback relay (its own HTTPS-via-proxy handshake fails)
    const lv = this.relay?.local(v.videoUrl, r.headers);
    const la = v.audioUrl ? this.relay?.local(v.audioUrl, r.headers) : undefined;
    const relayed = !!lv && (!v.audioUrl || !!la);
    const vv: PreviewVariant = relayed ? { ...v, videoUrl: lv!, audioUrl: la } : v;
    const hh = relayed ? {} : r.headers;
    // two inputs cut past 0: find the video keyframe first, so the sound starts on the same instant (ffmpegArgs)
    const probe = new AbortController();
    const args =
      vv.audioUrl && startSec > 0
        ? probeKeyframe(this.ffprobe, vv.videoUrl, hh, startSec, !relayed, 6000, probe.signal).then((kf) => ffmpegArgs(vv, hh, startSec, durSec, !relayed, kf ?? undefined))
        : ffmpegArgs(vv, hh, startSec, durSec, !relayed);
    // a whole 4K VP9 trailer runs ~200-250 MB (11 Mbit/s for 2.5 min): keep up to half the RAM cache so seeking it stays in RAM
    const cap = full ? Math.max(192 * 1024 * 1024, Math.floor(this.clips.maxBytes / 2)) : 192 * 1024 * 1024;
    const m = new Mux(this.ffmpeg, args, keep, Math.min(cap, this.clips.maxBytes), (done) => {
      this.running.delete(cacheKey);
      this.stats.lastFirstByteMs = done.firstByteMs;
      this.stats.lastMuxMs = Date.now() - done.startedAt;
      const body = done.complete();
      if (body) {
        this.clips.set(cacheKey, { body, plain: plainHead(body), height: v.height, startSec, at: Date.now() });
        this.onComplete?.(cacheKey, body);
      } else if (done.killed) this.stats.killed++;
      else if (done.error) {
        this.stats.failed++;
        this.onFail?.(cacheKey, done.error, done.bytes);
      }
    });
    m.onKill = () => probe.abort();
    this.running.set(cacheKey, m);
    return { mux: m, startSec };
  }
  /** start muxing into RAM without a client (pre-buffer on settled focus); leaves one slot for real requests */
  prebuffer(cacheKey: string, r: ResolvedPreview, v: PreviewVariant): boolean {
    if (this.clips.get(cacheKey) || this.running.has(cacheKey)) return true;
    if (this.running.size >= this.maxMuxes - 1) return false;
    return !!this.open(cacheKey, r, v, true);
  }
  stopAll(): void {
    for (const m of this.running.values()) m.kill();
  }
  health() {
    return { active: this.running.size, max: this.maxMuxes, clips: this.clips.size, ramBytes: this.clips.usedBytes, ramMaxBytes: this.clips.maxBytes, ...this.stats, ramHits: this.clips.hits };
  }
}

// ---------- yt-dlp binary: the pinned one from the image, or a newer verified self-update ----------
/** "2026.08.19" / "2026.08.19.1" → comparable; null when it isn't a yt-dlp version */
export function parseYtdlpVersion(v: string): number[] | null {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0)] : null;
}
export function newerVersion(a: string, b: string): boolean {
  const x = parseYtdlpVersion(a);
  const y = parseYtdlpVersion(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
const binVersion = (bin: string, run: Runner = execRunner): Promise<string | null> =>
  existsSync(bin) ? run(bin, ['--version'], 20_000).then((r) => (r.code === 0 && parseYtdlpVersion(r.stdout.trim()) ? r.stdout.trim() : null)) : Promise.resolve(null);

export class YtdlpBinary {
  current: string;
  version: string | null = null;
  updated: { at: number; version?: string; error?: string } | null = null;
  constructor(readonly baseBin: string, readonly cachedBin: string, private run: Runner = execRunner) {
    this.current = baseBin;
  }
  /** pick the newer of the image's binary and the self-updated one */
  async refresh(): Promise<string> {
    const [a, b] = await Promise.all([binVersion(this.baseBin, this.run), binVersion(this.cachedBin, this.run)]);
    if (b && (!a || newerVersion(b, a))) {
      this.current = this.cachedBin;
      this.version = b;
    } else {
      this.current = this.baseBin;
      this.version = a;
    }
    return this.current;
  }
}

/** the release asset for this machine: musl (Alpine image) or glibc, x86_64 or aarch64 */
function ytdlpAssetName(): string {
  const glibc = !!(process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime;
  const arm = process.arch === 'arm64';
  return glibc ? (arm ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux') : arm ? 'yt-dlp_musllinux_aarch64' : 'yt-dlp_musllinux';
}

export function shaFromSums(sums: string, asset: string): string | null {
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/i.exec(line.trim());
    if (m && m[2] === asset) return m[1].toLowerCase();
  }
  return null;
}

/**
 * Fetch the newest yt-dlp release, verify it against that release's SHA2-256SUMS, install it at `dest` (755) when it
 * is newer than `currentVersion` and runs. Returns what happened; never throws.
 */
export async function updateYtdlp(o: { dest: string; currentVersion: string | null; fetchImpl?: typeof fetch; asset?: string; run?: Runner }): Promise<{ ok: boolean; version?: string; skipped?: string; error?: string }> {
  const f = o.fetchImpl ?? fetch;
  const asset = o.asset ?? ytdlpAssetName();
  const ua = { 'User-Agent': 'evsiu-cinema', Accept: 'application/vnd.github+json' };
  try {
    let tag: string | undefined;
    let binUrl: string | undefined;
    let sumsUrl: string | undefined;
    try {
      const r = await f('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', { headers: ua, signal: AbortSignal.timeout(20_000) });
      if (r.ok) {
        const j = (await r.json()) as { tag_name?: string; assets?: { name: string; browser_download_url: string }[] };
        tag = j.tag_name;
        binUrl = j.assets?.find((a) => a.name === asset)?.browser_download_url;
        sumsUrl = j.assets?.find((a) => a.name === 'SHA2-256SUMS')?.browser_download_url;
      }
    } catch {
      /* fall back to the release redirect */
    }
    if (!tag) {
      // api.github.com rate-limits anonymous callers: /releases/latest/download/ redirects to the tagged asset
      const r = await f('https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS', { headers: { 'User-Agent': 'evsiu-cinema' }, signal: AbortSignal.timeout(20_000) });
      tag = /\/download\/([^/]+)\/SHA2-256SUMS/.exec(r.url)?.[1];
    }
    if (!tag || !parseYtdlpVersion(tag)) return { ok: false, error: `no usable release tag (${tag ?? 'none'})` };
    if (o.currentVersion && !newerVersion(tag, o.currentVersion)) return { ok: true, skipped: `up to date (${o.currentVersion})`, version: o.currentVersion };
    const base = `https://github.com/yt-dlp/yt-dlp/releases/download/${tag}`;
    const sums = await f(sumsUrl ?? `${base}/SHA2-256SUMS`, { headers: { 'User-Agent': 'evsiu-cinema' }, signal: AbortSignal.timeout(30_000) });
    if (!sums.ok) return { ok: false, error: `SHA2-256SUMS: HTTP ${sums.status}` };
    const want = shaFromSums(await sums.text(), asset);
    if (!want) return { ok: false, error: `${asset} not listed in SHA2-256SUMS` };
    const bin = await f(binUrl ?? `${base}/${asset}`, { headers: { 'User-Agent': 'evsiu-cinema' }, signal: AbortSignal.timeout(180_000) });
    if (!bin.ok) return { ok: false, error: `${asset}: HTTP ${bin.status}` };
    const body = Buffer.from(await bin.arrayBuffer());
    const got = createHash('sha256').update(body).digest('hex');
    if (got !== want) return { ok: false, error: `checksum mismatch for ${asset} ${tag}` };
    const dir = join(o.dest, '..');
    mkdirSync(dir, { recursive: true });
    const tmp = `${o.dest}.new`;
    writeFileSync(tmp, body, { mode: 0o755 });
    chmodSync(tmp, 0o755);
    const v = await binVersion(tmp, o.run);
    if (!v) {
      rmSync(tmp, { force: true });
      return { ok: false, error: `${asset} ${tag} does not run here` };
    }
    renameSync(tmp, o.dest);
    return { ok: true, version: v };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---------- the service + routes ----------
export interface PreviewConfig {
  bin: string;
  cachedBin: string;
  ffmpeg: string;
  ramBytes: number;
  maxMuxes: number;
  maxResolves: number;
  perHour: number;
  autoUpdate: boolean;
  clipSec: number;
  enabled: boolean;
  /** measure each trailer once (where its picture ends, burned-in subtitles); PREVIEW_LOOK=0 turns it off (the contract test's reel is all text) */
  look?: boolean;
}
function previewConfigFromEnv(cacheDir: string, env: NodeJS.ProcessEnv = process.env): PreviewConfig {
  return {
    bin: env.YTDLP_BIN || '/usr/local/bin/yt-dlp',
    cachedBin: join(cacheDir, 'bin', 'yt-dlp'),
    ffmpeg: env.FFMPEG || 'ffmpeg',
    ramBytes: envNumber(env.PREVIEW_RAM_MB, 640) * 1024 * 1024,
    maxMuxes: Math.max(1, envNumber(env.PREVIEW_MAX_MUXES, 3)),
    maxResolves: Math.max(1, envNumber(env.PREVIEW_MAX_RESOLVES, 3)),
    perHour: Math.max(1, envNumber(env.PREVIEW_RESOLVE_PER_HOUR, 300)),
    autoUpdate: env.PREVIEW_YTDLP_AUTOUPDATE !== '0' && env.NODE_ENV !== 'test',
    clipSec: Math.max(5, Math.min(120, envNumber(env.PREVIEW_CLIP_SEC, 60))),
    enabled: env.PREVIEWS !== 'off',
    look: env.PREVIEW_LOOK !== '0',
  };
}


type Deps = { session: (req: FastifyRequest) => Session; ip: (req: FastifyRequest) => string; tunnel: (req: FastifyRequest) => boolean };

/**
 * Preview / video link tokens that survive a restart: the session id, title and expiry are sealed (AES-256-GCM) under the
 * install secret, so nothing is kept server-side. They were an in-memory TokenStore: every link a page or the Fire TV's native
 * player held went 401 "Preview link expired" when the server restarted (12 Dec 2026, Bad Day on the stick 5 s after an update).
 * The session itself is still checked on every request, so signing out still ends the links.
 */
export class PreviewTokens {
  private seal: TokenSeal;
  constructor(secret: Buffer, private ttlMs = 12 * 3600_000, private now: () => number = Date.now) {
    this.seal = new TokenSeal(secret, 'preview-link-v1');
  }
  issue(v: { sid: string; kind: string; id: string }): string {
    return this.seal.seal(JSON.stringify({ s: v.sid, k: v.kind, i: v.id, x: this.now() + this.ttlMs }), 'pv');
  }
  /** (`_touch`: kept for the TokenStore call shape; a sealed link has a fixed expiry) */
  get(t: string, _touch = false): { sid: string; kind: string; id: string } | undefined {
    try {
      const o = JSON.parse(this.seal.open(t, 'pv')) as { s?: unknown; k?: unknown; i?: unknown; x?: unknown };
      if (typeof o.s !== 'string' || typeof o.k !== 'string' || typeof o.i !== 'string' || typeof o.x !== 'number' || o.x < this.now()) return undefined;
      return { sid: o.s, kind: o.k, id: o.i };
    } catch {
      return undefined;
    }
  }
}

export class PreviewService {
  readonly resolver: PreviewResolver;
  readonly muxer: PreviewMuxer;
  readonly binary: YtdlpBinary;
  readonly tokens: PreviewTokens;
  private tokenFor = new Map<string, { t: string; at: number }>();
  /** title → YouTube key (from the trailer lookup), so a clip request doesn't re-ask per Range request */
  private keys = new Map<string, { key: string | null; at: number }>();
  private warmQueue: { s: Session; kind: TitleKind; id: string }[] = [];
  private warmSeen = new Map<string, number>();
  private warming = false;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;
  readonly warmStats = { queued: 0, resolved: 0, skipped: 0 };
  /** clips whose mux died part-way (bytes came out, then ffmpeg failed): fresh URLs would fail the same way, so for 10 min the
   *  route answers 502 at once and the client takes the YouTube fallback, instead of a new ffmpeg + googlevideo fetch per ask
   *  (live 7 Dec: one hero trailer re-muxed every ~1.5 s while a page was open) */
  private failedMid = new Map<string, number>();
  /** each trailer's letterbox bars, measured on the server once a clip of it is complete (null: measuring; all 0: none / unreadable);
   *  kept on disk with the looks, so a restart doesn't show the Fire TV a letterboxed trailer unfitted again */
  readonly bars = new Map<string, Bars | null>();
  private barsFile = '';
  private saveBars() {
    if (!this.barsFile) return;
    try {
      writeFileSync(`${this.barsFile}.tmp`, JSON.stringify([...this.bars].filter(([, b]) => b)));
      renameSync(`${this.barsFile}.tmp`, this.barsFile);
    } catch {
      /* kept in memory */
    }
  }
  /** measure a trailer's bars from one complete clip of it (once per trailer, whichever variant completes first) */
  private measureBars(key: string, body: Buffer) {
    if (this.bars.has(key)) return;
    this.bars.set(key, null);
    void clipBars(this.cfg.ffmpeg, body)
      .then((b) => {
        this.bars.set(key, b ?? { top: 0, bottom: 0, left: 0, right: 0 });
        this.saveBars();
      })
      .catch(() => this.bars.delete(key));
    if (this.bars.size > 3000) this.bars.delete(this.bars.keys().next().value as string);
  }
  /** each trailer's clip look (real length, where its picture ends, burned-in subtitles), measured once a clip of it is complete; kept on
   *  disk so a restart doesn't show a subtitled trailer once more */
  readonly looks = new Map<string, ClipLook>();
  /** each video's tallest rung, kept past its resolution (sharpest) */
  private readonly topOf = new Map<string, number>();
  /** the title's other YouTube videos, per main trailer key (the trailer lookup's alts) */
  private altsOf = new Map<string, string[]>();
  private looksFile = '';
  private saveLooks() {
    if (!this.looksFile) return;
    try {
      writeFileSync(`${this.looksFile}.tmp`, JSON.stringify([...this.looks]));
      renameSync(`${this.looksFile}.tmp`, this.looksFile);
    } catch {
      /* a read-only / full disk: kept in memory */
    }
  }
  /** a subtitled trailer: cut a clip of its title's other videos in the background, so they are measured before the next visit */
  private warmAlts(key: string) {
    for (const alt of (this.altsOf.get(key) ?? []).filter((k) => isYouTubeKey(k) && !this.looks.has(k)).slice(0, 2)) {
      void this.resolver
        .resolve(alt, 'low')
        .then((r) => {
          if (!r) return;
          const v = this.pickVariant(r, 1080, DEFAULT_WANT);
          if (v.height >= MIN_PREVIEW_HEIGHT) this.muxer.prebuffer(clipKey(alt, v), r, v);
        })
        .catch(() => undefined);
    }
  }
  failedRecently(ck: string, now = Date.now()): boolean {
    const at = this.failedMid.get(ck);
    if (at === undefined) return false;
    if (now - at < 10 * 60_000) return true;
    this.failedMid.delete(ck);
    return false;
  }
  constructor(readonly cfg: PreviewConfig, private catalog: Pick<LiveCatalog, 'trailer'> & Partial<Pick<LiveCatalog, 'trailerLangTag'>>, private log: (msg: string, detail?: Record<string, unknown>) => void = () => undefined, run?: Runner, secret: Buffer = randomBytes(32)) {
    this.tokens = new PreviewTokens(secret);
    this.binary = new YtdlpBinary(cfg.bin, cfg.cachedBin, run);
    this.resolver = new PreviewResolver({ bin: () => this.binary.current, run, maxConcurrent: cfg.maxResolves, perHour: cfg.perHour, cacheDir: join(cfg.cachedBin, '..', '..', 'yt-dlp-cache'), log });
    this.looksFile = join(cfg.cachedBin, '..', '..', 'preview-looks.json');
    this.barsFile = join(cfg.cachedBin, '..', '..', 'preview-bars.json');
    try {
      if (existsSync(this.barsFile)) for (const [k, b] of JSON.parse(readFileSync(this.barsFile, 'utf8')) as [string, Bars][]) if (isYouTubeKey(k) && b && [b.top, b.bottom, b.left, b.right].every((x) => typeof x === 'number' && x >= 0 && x < 0.5)) this.bars.set(k, b);
    } catch {
      /* unreadable: measured again */
    }
    try {
      if (existsSync(this.looksFile)) for (const [k, l] of JSON.parse(readFileSync(this.looksFile, 'utf8')) as [string, ClipLook][]) if (isYouTubeKey(k) && l && typeof l.endSec === 'number' && l.v === LOOK_V) this.looks.set(k, l);
    } catch {
      /* unreadable: measured again */
    }
    const onComplete = (ck: string, body: Buffer) => {
      const key = ck.split(':')[0]!;
      if (ck.includes(':full:')) return;
      this.measureBars(key, body);
      // where the picture ends (closing black / title card / end screen) and burned-in subtitles: all variants of a trailer share both
      if (cfg.look !== false && !this.looks.has(key))
        void clipLook(cfg.ffmpeg, body)
          .then((l) => {
            if (!l) return;
            this.looks.set(key, l);
            if (this.looks.size > 5000) this.looks.delete(this.looks.keys().next().value as string);
            this.saveLooks();
            if (l.subtitles) {
              log('preview trailer has burned-in subtitles: its other videos are tried', { key, alts: this.altsOf.get(key) });
              this.warmAlts(key);
            }
          })
          .catch(() => undefined);
    };
    this.muxer = new PreviewMuxer({ ffmpeg: cfg.ffmpeg, maxMuxes: cfg.maxMuxes, ramBytes: cfg.ramBytes, clipSec: cfg.clipSec, relayFetch: previewProxyUrl() ? egressFetch(previewProxyUrl()) : undefined, onComplete }, (ck, err, bytes) => {
      // nothing came out: the URLs are probably dead (expired / 403) → resolve again next time
      if (bytes === 0) {
        const key = ck.split(':')[0];
        this.resolver.invalidate(key);
        this.muxer.clips.delete(`${key}:`);
      } else {
        if (this.failedMid.size > 500) this.failedMid.clear();
        this.failedMid.set(ck, Date.now());
      }
      this.log('preview: ffmpeg mux failed', { clip: ck, bytes, error: err.message.slice(0, 300) });
    });
  }
  private started: Promise<void> | null = null;
  /** finds the yt-dlp binary (once; every route awaits it) and schedules the daily self-update */
  start(): Promise<void> {
    return (this.started ??= (async () => {
      await this.binary.refresh().catch(() => undefined);
      if (!this.binary.version) this.log('preview: yt-dlp is not available — previews fall back to YouTube embeds', { bin: this.cfg.bin });
      if (this.cfg.autoUpdate) this.scheduleUpdate(10 * 60_000);
    })());
  }
  private scheduleUpdate(ms: number) {
    this.updateTimer = setTimeout(async () => {
      const r = await updateYtdlp({ dest: this.cfg.cachedBin, currentVersion: this.binary.version });
      this.binary.updated = { at: Date.now(), version: r.version, error: r.error };
      if (r.error) this.log('preview: yt-dlp self-update failed (ignored)', { error: r.error });
      await this.binary.refresh().catch(() => undefined);
      this.scheduleUpdate(24 * 3600_000);
    }, ms);
    this.updateTimer.unref?.();
  }
  stop(): void {
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.muxer.stopAll();
  }
  /** the title's YouTube key under this session's rules (kids certification ceiling) — null: none / a NAS trailer */
  async trailerOf(s: Session, kind: string, id: string): Promise<{ kind: 'youtube' | 'local' | 'none'; key?: string }> {
    const r = await this.catalog.trailer(s, kind, id);
    const t = r.trailer;
    if (!t) return { kind: 'none' };
    if (t.kind === 'local') return { kind: 'local' };
    if (!isYouTubeKey(t.key)) return { kind: 'none' };
    // the main clip can't be opened (private / blocked / removed): the next one TMDB lists for the title
    let key = t.key;
    if (t.alts?.length) {
      this.altsOf.set(key, t.alts);
      if (this.altsOf.size > 5000) this.altsOf.delete(this.altsOf.keys().next().value as string);
    }
    // unusable = can't be opened, or only a blurry (< MIN_PREVIEW_HEIGHT) copy exists: try the next clip TMDB lists
    const bad = (k: string) => this.resolver.state(k) === 'failed' || (this.resolver.get(k)?.variants[0]?.height ?? Infinity) < MIN_PREVIEW_HEIGHT;
    // subtitles burned into the picture (Prime Video's trailers): the title's next video without them. When every one has them,
    // no preview: the artwork stays (Edison, 11 Dec: the banner previews must not show subtitles)
    const subbed = (k: string) => this.looks.get(k)?.subtitles === true;
    if (bad(key) || subbed(key)) {
      const ok = (t.alts ?? []).filter((k) => isYouTubeKey(k) && !bad(k));
      const clean = ok.find((k) => !subbed(k));
      if (clean) key = clean;
      else if (subbed(key)) return { kind: 'none' };
      else if (ok[0]) key = ok[0];
    }
    return { kind: 'youtube', key: this.sharpest(key, t.peers, bad, subbed) };
  }
  /**
   * The sharpest usable video among the key and its peers (the title's other Trailers): Edison, 11 Dec, "they don't seem 4k" — the
   * Spider-Man banner played its 1080p "Official Trailer" while TMDB also lists two 4K Trailers of it. Only resolved videos are
   * compared (no wait here); a key under 2160 sends its unresolved peers to the background resolver so the next ask can pick them.
   */
  private sharpest(key: string, peers: string[] | undefined, bad: (k: string) => boolean, subbed: (k: string) => boolean): string {
    const ps = (peers ?? []).filter((k) => isYouTubeKey(k) && k !== key);
    if (!ps.length) return key;
    // tallest rung per video, remembered past its resolution (YouTube links expire; the pick must not flip back meanwhile)
    const top = (k: string) => {
      const h = this.resolver.get(k)?.variants[0]?.height;
      if (h) {
        if (this.topOf.size > 5000) this.topOf.delete(this.topOf.keys().next().value as string);
        this.topOf.set(k, h);
      }
      return h ?? this.topOf.get(k) ?? 0;
    };
    if (top(key) >= 2160 || !top(key)) return key;
    let best = key;
    for (const k of ps) {
      if (bad(k) || subbed(k)) continue;
      if (!this.resolver.get(k) && this.resolver.state(k) !== 'failed') void this.resolver.resolve(k, 'low').catch(() => null);
      if (top(k) > top(best)) best = k;
    }
    return best;
  }
  keyOf(s: Session, kind: string, id: string): Promise<{ kind: 'youtube' | 'local' | 'none'; key?: string }> {
    // per profile kind (kids rules differ); the trailer lookup itself is cached 7 days in the catalog
    // and per trailer language (the profile's language rule / this title's own audio pick: shared/trailer-lang.ts)
    const k = `${s.profile.isKids ? `k${s.profile.maxCert ?? ''}` : 'a'}:${this.catalog.trailerLangTag?.(s, id) ?? ''}:${kind}:${id}`;
    const hit = this.keys.get(k);
    if (hit && Date.now() - hit.at < (hit.key && (this.resolver.get(hit.key)?.variants[0]?.height ?? 0) < 2160 ? 60_000 : 10 * 60_000) && !(hit.key && (this.resolver.state(hit.key) === 'failed' || this.looks.get(hit.key)?.subtitles))) return Promise.resolve(hit.key === null ? { kind: 'none' } : hit.key === '' ? { kind: 'local' } : { kind: 'youtube', key: hit.key });
    return this.trailerOf(s, kind, id).then((r) => {
      if (this.keys.size > 5000) this.keys.delete(this.keys.keys().next().value as string);
      this.keys.set(k, { key: r.kind === 'youtube' ? r.key! : r.kind === 'local' ? '' : null, at: Date.now() });
      return r;
    });
  }
  token(s: Session, kind: string, id: string): string {
    const k = `${s.id}:${kind}:${id}`;
    const hit = this.tokenFor.get(k);
    // the same link for an hour (the browser's cache and the native player's URL stay put), then a fresh one
    if (hit && Date.now() - hit.at < 3600_000) return hit.t;
    const n = this.tokens.issue({ sid: s.id, kind, id });
    if (this.tokenFor.size > 5000) this.tokenFor.clear();
    this.tokenFor.set(k, { t: n, at: Date.now() });
    return n;
  }
  pickVariant(r: ResolvedPreview, maxHeight: number, want: PreviewWant = DEFAULT_WANT): PreviewVariant {
    return pickPreviewVariant(r.variants, maxHeight, want);
  }
  async status(s: Session, kind: string, id: string, maxHeight: number, prebuffer = false, want: PreviewWant = DEFAULT_WANT): Promise<PreviewStatus> {
    const t = await this.keyOf(s, kind, id);
    if (t.kind !== 'youtube') return { ready: false, kind: t.kind };
    let r = this.resolver.get(t.key!);
    if (!r) {
      // not resolved yet: wait for it a few seconds right here (a first ask used to answer "pending", and a client that gave up
      // waiting showed the artwork — "previews don't always play"). Still not there: say so, it keeps resolving in the background.
      const p = this.resolver.resolve(t.key!, 'high').catch(() => null);
      r = (await Promise.race([p, new Promise<null>((res) => { const h = setTimeout(() => res(null), 7000); h.unref?.(); })])) ?? undefined;
      if (!r) return { ready: false, kind: 'youtube', state: this.resolver.state(t.key!) };
    }
    const v = this.pickVariant(r, maxHeight, want);
    // a 360p fallback (mweb) is a blurry preview on a big screen: say "not ready" and the app shows the still / embed instead
    if (v.height < MIN_PREVIEW_HEIGHT) return { ready: false, kind: 'youtube', state: 'failed' };
    const ck = clipKey(t.key!, v);
    // a device that can't read a frame gets its clip once the bars are known: shown plain it filled the banner with the trailer's own
    // black bars, or (with bars that came later) visibly zoomed. Not known yet: the clip is cut now and "pending" lets the app wait
    if (want.frameless && !this.bars.get(t.key!)) {
      const done = this.muxer.clips.get(ck);
      if (done && !this.bars.has(t.key!)) this.measureBars(t.key!, done.body);
      else if (!done) this.muxer.prebuffer(ck, r, v);
      return { ready: false, kind: 'youtube', state: 'pending' };
    }
    if (prebuffer) this.muxer.prebuffer(ck, r, v);
    // the clip route picks the same variant from the same want (a <video> can't send headers: it rides in the URL)
    const wq = want.need !== DEFAULT_WANT.need || want.vp9 !== DEFAULT_WANT.vp9 ? `&h=${want.need}&v=${want.vp9}${want.native ? '&n=1' : ''}` : '';
    const clip = this.muxer.clips.get(ck);
    return {
      ready: true, kind: 'youtube', state: 'ready', height: v.height, codec: v.codec ?? 'avc1', startSec: previewStart(r.durationSec), durationSec: r.durationSec,
      clipSec: r.durationSec > 0 ? Math.max(1, Math.min(this.cfg.clipSec, Math.floor(r.durationSec - previewStart(r.durationSec)))) : this.cfg.clipSec,
      url: `/api/preview/${encodeURIComponent(kind)}/${encodeURIComponent(id)}?t=${this.token(s, kind, id)}${wq}${plainTag(clip)}`,
      ...(this.bars.get(t.key!) ? { bars: this.bars.get(t.key!)! } : {}),
      ...(this.looks.get(t.key!) ? { endSec: this.looks.get(t.key!)!.endSec } : {}),
      cached: !!clip,
    };
  }
  /**
   * A whole YouTube video (the title page's Trailer button, its Teasers, Clips & More) for the app's own <video>: the
   * embed showed no picture in the Fire TV web view and a soft, small player elsewhere. Any valid key (the page shows
   * only its title's TMDB videos; the token bucket and session guard the rest); waits up to 12 s for the resolution.
   */
  async fullStatus(s: Session, key: string, maxHeight: number, want: PreviewWant = DEFAULT_WANT): Promise<FullVideoStatus> {
    let r = this.resolver.get(key);
    if (!r) {
      const p = this.resolver.resolve(key, 'high').catch(() => null);
      r = (await Promise.race([p, new Promise<null>((res) => { const h = setTimeout(() => res(null), 12_000); h.unref?.(); })])) ?? undefined;
      if (!r) return { ready: false, state: this.resolver.state(key) };
    }
    const v = this.pickVariant(r, maxHeight, want);
    const wq = want.need !== DEFAULT_WANT.need || want.vp9 !== DEFAULT_WANT.vp9 ? `&h=${want.need}&v=${want.vp9}${want.native ? '&n=1' : ''}` : '';
    return { ready: true, state: 'ready', height: v.height, codec: v.codec ?? 'avc1', durationSec: r.durationSec, url: `/api/yt/${key}?t=${this.token(s, 'yt', key)}${wq}${plainTag(this.muxer.clips.get(fullKey(key, v)))}` };
  }
  /** background URL resolution for what a page shows first (hero, first ~8 of the first 2 rows, Up Next) */
  warmPage(s: Session, page: Pick<HomeData, 'hero' | 'rows'> | null | undefined): void {
    if (!page || !this.cfg.enabled) return;
    const titles: TitleSummary[] = [...(page.hero ?? [])];
    const rows = page.rows ?? [];
    const firstTwo = rows.filter((r) => r.layout !== 'genre' && r.items?.length).slice(0, 2);
    for (const r of firstTwo) for (const it of r.items.slice(0, 8)) titles.push(it.title);
    for (const r of rows) if (r.id === 'upnext' && !firstTwo.includes(r)) for (const it of r.items.slice(0, 8)) titles.push(it.title);
    this.warmTitles(s, titles);
  }
  warmTitles(s: Session, titles: TitleSummary[]): void {
    if (!this.cfg.enabled) return;
    void this.start().then(() => this.enqueueWarm(s, titles));
  }
  private enqueueWarm(s: Session, titles: TitleSummary[]): void {
    if (!this.binary.version) return;
    const now = Date.now();
    for (const t of titles) {
      if (!t?.id || t.trailer?.kind === 'local' || (t.trailer?.kind === 'youtube' && t.trailer.key && this.resolver.get(t.trailer.key))) continue;
      const k = `${s.profile.isKids ? 'k' : 'a'}:${t.kind}:${t.id}`;
      if ((this.warmSeen.get(k) ?? 0) > now - 20 * 60_000) continue;
      this.warmSeen.set(k, now);
      if (this.warmSeen.size > 10_000) this.warmSeen.clear();
      if (this.warmQueue.length >= 300) this.warmQueue.shift();
      this.warmQueue.push({ s, kind: t.kind, id: t.id });
      this.warmStats.queued++;
    }
    void this.drainWarm();
  }
  private async drainWarm() {
    if (this.warming) return;
    this.warming = true;
    try {
      while (this.warmQueue.length) {
        const j = this.warmQueue.shift()!;
        // the trailer lookup applies this profile's kids rules: a disallowed title has no trailer → skipped
        const t = await this.keyOf(j.s, j.kind, j.id).catch(() => ({ kind: 'none' as const, key: undefined }));
        if (t.kind !== 'youtube' || !t.key) {
          this.warmStats.skipped++;
          continue;
        }
        // URL resolution only (no media); low priority, it queues behind anything a person is waiting on
        void this.resolver.resolve(t.key, 'low').then((r) => r && this.warmStats.resolved++).catch(() => null);
      }
    } finally {
      this.warming = false;
    }
  }
  health() {
    return { enabled: this.cfg.enabled, ytdlp: { bin: this.binary.current, version: this.binary.version, updated: this.binary.updated, autoUpdate: this.cfg.autoUpdate }, resolver: this.resolver.health(), muxer: this.muxer.health(), warm: { ...this.warmStats, pending: this.warmQueue.length } };
  }
}

/** GET /api/preview/:kind/:id(/status) — session auth (header), or the clip's preview token (?t=) for the <video> */
export function registerPreviews(app: FastifyInstance, cfg: Config, catalog: LiveCatalog, deps: Deps, opts: { run?: Runner; config?: PreviewConfig } = {}): PreviewService {
  const pc = opts.config ?? previewConfigFromEnv(cfg.cacheDir);
  const svc = new PreviewService(pc, catalog, (msg, d) => app.log.warn(d ?? {}, msg), opts.run, loadSecret(cfg.cacheDir));
  app.addHook('onReady', async () => void svc.start());
  // tests and ops scripts reach the resolver / muxer state as app.previews
  app.decorate('previews', svc);
  app.addHook('onClose', async () => svc.stop());
  const lanOf = (req: FastifyRequest) => !deps.tunnel(req) && networkOf(deps.ip(req), cfg.lanCidrs) === 'lan';
  // the home network: up to 2160p (VP9, for a screen that shows it); a remote device stays at 1080p (PREVIEW_REMOTE_MAX_HEIGHT)
  const REMOTE_MAX = Math.min(2160, Math.max(360, Number(process.env.PREVIEW_REMOTE_MAX_HEIGHT) || 1080));
  const maxHeight = (req: FastifyRequest) => (lanOf(req) ? 2160 : REMOTE_MAX);
  const blocked = (req: FastifyRequest) => deps.tunnel(req) && cfg.tunnelStreaming === 'block';
  const KIND = /^(movie|show|tv)$/;

  /** a clip from RAM (ranges), or the running / a new mux streamed as it is made */
  const serve = async (req: FastifyRequest, reply: FastifyReply, key: string, ck: string, r: ResolvedPreview, v: PreviewVariant, full: boolean) => {
    const clip = svc.muxer.clips.get(ck);
    if (clip) return sendClip(req, reply, clip.body, (req.query as { i?: string }).i === '1' ? clip.plain : null);
    if (svc.failedRecently(ck)) return reply.code(502).header('Cache-Control', 'no-store').send({ error: 'The trailer could not be opened', code: 'preview_failed' });
    const opened = svc.muxer.open(ck, r, v, false, full);
    if (!opened) return reply.code(503).header('Retry-After', '2').header('Cache-Control', 'no-store').send({ error: 'Previews are busy' });
    const body = new PassThrough();
    let unsub: () => void = () => undefined;
    const label = opened.mux.chunks.length ? 'joined' : 'mux';
    let first: (ok: boolean) => void = () => undefined;
    const started = new Promise<boolean>((res) => (first = res));
    // the viewer moved on (or closed the page): stop ffmpeg (unless a pre-buffer keeps it for the RAM cache)
    reply.raw.on('close', () => {
      unsub();
      first(false);
      if (!body.destroyed) body.destroy();
    });
    // wait for ffmpeg's first bytes before answering: if it fails at once (an expired / refused googlevideo URL) the
    // viewer gets a clean 502 (the client falls back to the YouTube player) instead of a 200 that dies, and the stale
    // resolution is dropped so the next ask resolves the trailer again
    unsub = opened.mux.subscribe({
      chunk: (c) => {
        first(true);
        if (!body.destroyed) body.write(c);
      },
      end: (err) => {
        first(!err);
        if (body.destroyed) return;
        if (err) body.destroy();
        else body.end();
      },
    });
    if (!(await started)) {
      unsub();
      if (reply.raw.destroyed || reply.raw.writableEnded) return reply;
      svc.resolver.invalidate(key);
      return reply.code(502).header('Cache-Control', 'no-store').send({ error: 'The trailer could not be opened', code: 'preview_failed' });
    }
    return reply.code(200).header('content-type', 'video/mp4').header('cache-control', 'private, max-age=300').header('x-evsiu-preview', label).header('content-encoding', 'identity').send(body);
  };

  app.get<{ Params: { kind: string; id: string }; Querystring: { prebuffer?: string; h?: string; v?: string; n?: string } }>('/api/preview/:kind/:id/status', async (req): Promise<PreviewStatus> => {
    const s = deps.session(req);
    if (!KIND.test(req.params.kind)) return { ready: false, kind: 'none' };
    await svc.start();
    if (!pc.enabled || blocked(req) || !svc.binary.version) {
      const t = await svc.trailerOf(s, req.params.kind, req.params.id);
      return { ready: false, kind: t.kind };
    }
    return svc.status(s, req.params.kind, req.params.id, maxHeight(req), req.query.prebuffer === '1', parseWant(req.query, req.headers['user-agent']));
  });

  app.get<{ Params: { kind: string; id: string }; Querystring: { t?: string; h?: string; v?: string; n?: string } }>('/api/preview/:kind/:id', async (req, reply) => {
    const { kind, id } = req.params;
    if (!KIND.test(kind)) return reply.code(404).send({ error: 'Unknown kind' });
    let s: Session | undefined;
    if (req.query.t) {
      const tok = svc.tokens.get(req.query.t, true);
      if (!tok || tok.kind !== kind || tok.id !== id) return reply.code(401).send({ error: 'Preview link expired' });
      s = catalog.sessions.get(tok.sid);
      if (!s) return reply.code(401).send({ error: 'Preview link expired' });
    } else s = deps.session(req);
    if (blocked(req)) return reply.code(403).send({ error: 'No video through the Cloudflare tunnel' });
    if (!pc.enabled) return reply.code(404).send({ error: 'Previews are off' });
    await svc.start();
    // the same pick as the status that handed out this URL (its cache): trailerOf alone could answer another of the title's
    // videos once a peer's resolution had expired — status said VP9 2160, the clip came as another video's H.264 1080 (11 Dec)
    const t = await svc.keyOf(s, kind, id);
    if (t.kind !== 'youtube') return reply.code(404).send({ error: 'No YouTube trailer for this title', kind: t.kind });
    const r = svc.resolver.get(t.key!);
    if (!r) {
      void svc.resolver.resolve(t.key!, 'high').catch(() => null);
      return reply.code(202).header('Cache-Control', 'no-store').header('Retry-After', '2').send({ ready: false, state: svc.resolver.state(t.key!) });
    }
    const v = svc.pickVariant(r, maxHeight(req), parseWant(req.query, req.headers['user-agent']));
    const ck = clipKey(t.key!, v);
    reply.header('x-evsiu-preview-height', String(v.height)).header('x-evsiu-preview-codec', v.codec ?? 'avc1').header('x-evsiu-preview-start', String(previewStart(r.durationSec)));
    return serve(req, reply, t.key!, ck, r, v, false);
  });

  // the whole video, for the title page's trailer / clips player (see PreviewService.fullStatus)
  app.get<{ Params: { key: string }; Querystring: { h?: string; v?: string; n?: string } }>('/api/yt/:key/status', async (req): Promise<FullVideoStatus> => {
    const s = deps.session(req);
    if (!isYouTubeKey(req.params.key)) return { ready: false, state: 'failed' };
    await svc.start();
    if (!pc.enabled || blocked(req) || !svc.binary.version) return { ready: false, state: 'failed' };
    return svc.fullStatus(s, req.params.key, maxHeight(req), parseWant(req.query, req.headers['user-agent']));
  });
  app.get<{ Params: { key: string }; Querystring: { t?: string; h?: string; v?: string; n?: string } }>('/api/yt/:key', async (req, reply) => {
    const { key } = req.params;
    if (!isYouTubeKey(key)) return reply.code(404).send({ error: 'Unknown video' });
    const tok = req.query.t ? svc.tokens.get(req.query.t, true) : undefined;
    if (!tok || tok.kind !== 'yt' || tok.id !== key || !catalog.sessions.get(tok.sid)) return reply.code(401).send({ error: 'Video link expired' });
    if (blocked(req)) return reply.code(403).send({ error: 'No video through the Cloudflare tunnel' });
    if (!pc.enabled) return reply.code(404).send({ error: 'Videos are off' });
    await svc.start();
    const r = svc.resolver.get(key);
    if (!r) {
      void svc.resolver.resolve(key, 'high').catch(() => null);
      return reply.code(202).header('Cache-Control', 'no-store').header('Retry-After', '2').send({ ready: false, state: svc.resolver.state(key) });
    }
    const v = svc.pickVariant(r, maxHeight(req), parseWant(req.query, req.headers['user-agent']));
    reply.header('x-evsiu-preview-height', String(v.height)).header('x-evsiu-preview-codec', v.codec ?? 'avc1');
    return serve(req, reply, key, fullKey(key, v), r, v, true);
  });
  return svc;
}

/** a finished clip's plain form has its own address: a browser that began with the clip as it was being made must not get other bytes for it */
const plainTag = (c: Clip | undefined) => (c?.plain ? '&i=1' : '');
const fullKey = (key: string, v: PreviewVariant) => `${key}:full:${clipKey(key, v).split(':')[1]}`;

function sendClip(req: FastifyRequest, reply: FastifyReply, body: Buffer, plain?: Clip['plain']) {
  const parts = plain ? [plain.head, body.subarray(plain.from)] : [body];
  const size = parts.reduce((n, p) => n + p.length, 0);
  const r = parseRange(req.headers.range, size);
  reply.header('content-type', 'video/mp4').header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=300').header('x-evsiu-preview', 'ram').header('content-encoding', 'identity');
  if (!r) return reply.code(416).header('content-range', `bytes */${size}`).send();
  const [from, to] = req.headers.range ? [r.start, r.end + 1] : [0, size];
  if (req.headers.range) reply.code(206).header('content-range', `bytes ${r.start}-${r.end}/${size}`);
  const out: Buffer[] = [];
  let at = 0;
  for (const p of parts) {
    const cut = p.subarray(Math.max(0, from - at), Math.max(0, to - at));
    if (cut.length) out.push(cut);
    at += p.length;
  }
  return reply.header('content-length', String(to - from)).send(out.length === 1 ? out[0] : Readable.from(out, { objectMode: false }));
}
