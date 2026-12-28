// Image proxy + cache for TMDB and Jellyfin artwork.
// - Only two strictly-parsed source formats are accepted (no arbitrary URLs → no SSRF):
//     tmdb:<size>:/<file>.(jpg|png|svg|webp)        jf:<itemId>:<ImageType>:<tag>:<maxWidth>        rec:<itemId>:<seconds> (recstills.ts)
// - `w` asks for an exact display width (snapped to 32 px so variants stay cacheable). TMDB: the smallest CDN size ≥ w;
//   Jellyfin: fillWidth=w. The result is re-encoded to AVIF or WebP (by Accept) with sharp and cached on disk.
// - A BlurHash of every original is computed once and attached to later API responses as an instant placeholder.
import { logoUpscale, trimMargin } from './logopick';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';
import type { Config } from '../config';
import { envNum, Inflight, limiter, withTimeout } from '../speed';
import { parseRecSource, type RecStills } from '../live/recstills';

export interface ImageResult {
  body: Buffer;
  contentType: string;
}

const TMDB_RE = /^tmdb:(w92|w154|w185|w300|w342|w500|w780|w1280|h632|original):(\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|svg|webp))$/;
const JF_RE = /^jf:([0-9a-f-]{32,36}):(Primary|Backdrop|Thumb|Logo|Banner):([A-Za-z0-9]+):(\d{2,4})$/i;
/** a live channel's logo as Jellyfin stored it: jfl:<itemId>:<tag>. Fetched WITHOUT Jellyfin's own resize (which re-encodes to a lossy JPEG / drops alpha); sharp resizes it, down only, losslessly. */
const JFL_RE = /^jfl:([0-9a-f-]{32,36}):([A-Za-z0-9]+)$/i;
/** a profile picture someone uploaded (Jellyfin user image): jfu:<userId>:<tag> */
const JFU_RE = /^jfu:([0-9a-f-]{32,36}):([A-Za-z0-9]+)$/i;
const TMDB_W = [92, 154, 185, 300, 342, 500, 780, 1280];

/** The only widths the proxy renders (so a client can't fill the cache with arbitrary variants). */
export const IMAGE_WIDTHS = [96, 160, 240, 320, 384, 480, 640, 800, 960, 1280, 1600, 1920, 2560, 3200, 3840] as const;

/**
 * Encode settings (round 9: visually lossless on a 3440×1440 / 4K screen; the result is cached on disk, so encode time
 * is paid once per image and width). Bump IMAGE_CACHE_VERSION when these change so old, softer files aren't served.
 */
export const ENCODE = { avif: { quality: 62, effort: 2 }, webp: { quality: 85, effort: 2 }, jpeg: { quality: 86, mozjpeg: true } } as const;
/**
 * AVIF only up to this width: a 2560-px AVIF takes ~1.3 s to encode (2-vCPU sandbox) against ~0.2 s for WebP at
 * q85, and a hero's first view shouldn't wait for that. Wider art goes out as WebP when the client takes WebP.
 */
const AVIF_MAX_W = Number(process.env.IMAGE_AVIF_MAX_W ?? 1280);
/** pictures this wide are never waited for on a cold miss (see ImageCache.load) */
const WIDE_PX = 1280;
/**
 * Away from home a big original is not sent while the small copy is being made (0.2-0.4 s): on a 5 Mbps line an 870 KB original takes 1.4 s, the
 * finished copy 0.3 s. At home the original is there in a few ms and goes out at once.
 */
const AWAY_WAIT_MS = 2000;
const heavy = (r: ImageResult): boolean => r.body.length > 120_000;
const IMAGE_CACHE_VERSION = 'v4'; // v4: channel logos: faint glow / shadow no longer widens the trim box, and a small raster is brought to >= 256 px (lanczos3) so every mark can be sized by optical weight. v3: trimmed of their empty border
/** a blurhash file nobody read for this long is removed at start (it is computed again the next time its picture is fetched) */
const BLURHASH_KEEP_MS = 30 * 86_400_000;

/** the kind of picture a source is: its recent display widths are learned per kind (posters 240-480 px, backdrops 1280-1920 px, logos ...) */
export function imageClass(src: string): 'poster' | 'backdrop' | 'logo' | null {
  if (JFL_RE.test(src)) return 'logo';
  let m = src.match(JF_RE);
  if (m) return m[2] === 'Backdrop' || m[2] === 'Thumb' || m[2] === 'Banner' ? 'backdrop' : m[2] === 'Logo' ? 'logo' : 'poster';
  m = src.match(TMDB_RE);
  if (m) return /\.(?:png|svg)$/.test(m[2]) ? 'logo' : m[1] === 'w1280' || m[1] === 'original' || m[1] === 'w780' ? 'backdrop' : 'poster';
  return null;
}

/** the distinct proxied sources in a JSON payload, in page order (at most `max`) */
export function imageSrcs(json: string, max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /\/api\/img\?src=([^"&]+)/g;
  for (let m = re.exec(json); m && out.length < max; m = re.exec(json)) {
    if (seen.has(m[1]!)) continue;
    seen.add(m[1]!);
    try {
      const src = decodeURIComponent(m[1]!);
      if (imageClass(src)) out.push(src);
    } catch {
      /* malformed: skip */
    }
  }
  return out;
}

/** is this source a channel logo (served lossless)? */
export const isLogoSrc = (src: string): boolean => JFL_RE.test(src);

export function snapWidth(w: number | undefined): number | undefined {
  if (!w || !Number.isFinite(w)) return undefined;
  return IMAGE_WIDTHS.find((x) => x >= w) ?? IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1];
}

export function resolveImage(src: string, cfg: Pick<Config, 'tmdbImageBase' | 'jellyfinUrl'>, w?: number): { url: string; jellyfin: boolean; logo?: boolean } | null {
  let m = src.match(JFL_RE);
  if (m) return { url: `${cfg.jellyfinUrl}/Items/${m[1]}/Images/Primary?tag=${m[2]}`, jellyfin: true, logo: true };
  m = src.match(TMDB_RE);
  if (m) {
    let size = m[1];
    if (w && size.startsWith('w')) size = `w${TMDB_W.find((x) => x >= w) ?? 1280}`;
    // a full-size source asked for small (the 96 px copy a title's colour is read from): from a copy at least twice as wide, which looks the same.
    // The whole file was fetched and, while the small one was being made, sent as it was: 874 KB to a phone for 96 pixels (27 Dec 2026)
    else if (w && size === 'original' && w * 2 <= 1280 && !m[2].endsWith('.svg')) size = `w${TMDB_W.find((x) => x >= w * 2)}`;
    if (w && w > 1280) size = 'original';
    return { url: `${cfg.tmdbImageBase}/${size}${m[2]}`, jellyfin: false };
  }
  m = src.match(JF_RE);
  if (m) {
    const width = w ?? Number(m[4]);
    // maxWidth (not fillWidth): Jellyfin scales down to the asked width but never up — the original when it is smaller
    return { url: `${cfg.jellyfinUrl}/Items/${m[1]}/Images/${m[2]}?tag=${m[3]}&maxWidth=${width}&quality=96`, jellyfin: true };
  }
  m = src.match(JFU_RE);
  if (m) return { url: `${cfg.jellyfinUrl}/UserImage?userId=${m[1]}&tag=${m[2]}&maxWidth=${w ?? 320}&quality=96`, jellyfin: true };
  return null;
}

/** `lwebp` / `png`: lossless, alpha kept - what logos are served as (a lossy AVIF / WebP smears flat colour edges, JPEG loses transparency) */
export type ImageFormat = 'avif' | 'webp' | 'jpeg' | 'orig' | 'lwebp' | 'png';

/** By Accept. The Tizen client asks explicitly (`f=webp`): Samsung's Chromium 85-based engine has no AVIF decoder. */
export function pickFormat(accept: string | undefined): ImageFormat {
  if (/image\/avif/.test(accept ?? '')) return 'avif';
  if (/image\/webp/.test(accept ?? '')) return 'webp';
  return 'orig';
}

type Sharp = typeof import('sharp').default;
let sharpMod: Promise<Sharp | null> | null = null;
let sharpError: string | undefined;
const loadSharp = () =>
  (sharpMod ??= import('sharp')
    .then((m) => {
      const sh = (m.default ?? m) as unknown as Sharp;
      // libvips threads per image: a few small images in parallel beat one image on every core (libuv pool:
      // UV_THREADPOOL_SIZE, set in server/src/env-first.ts)
      sh.concurrency(Math.max(1, Number(process.env.SHARP_CONCURRENCY ?? 1)));
      return sh;
    })
    .catch((e: Error) => {
      sharpError = e.message;
      return null;
    }));

export interface ImageSelfTest {
  sharp: boolean;
  version?: string;
  libvips?: string;
  /** formats that encoded a test image */
  formats: string[];
  error?: string;
  ms: number;
}

/**
 * Startup self-test: sharp loads (its linux-musl binary on the alpine image) and encodes AVIF, WebP and JPEG. Without
 * it the proxy serves the upstream original (no resize, no AVIF/WebP) — reported in /healthz and logged.
 */
export async function imageSelfTest(): Promise<ImageSelfTest> {
  const t0 = Date.now();
  const sharp = await loadSharp();
  if (!sharp) return { sharp: false, formats: [], error: sharpError ?? 'sharp did not load', ms: Date.now() - t0 };
  const formats: string[] = [];
  let error: string | undefined;
  const img = () => sharp({ create: { width: 64, height: 36, channels: 3, background: { r: 40, g: 90, b: 160 } } });
  for (const [f, run] of [['avif', () => img().avif(ENCODE.avif).toBuffer()], ['webp', () => img().webp(ENCODE.webp).toBuffer()], ['jpeg', () => img().jpeg(ENCODE.jpeg).toBuffer()]] as const) {
    try {
      if ((await run()).length > 0) formats.push(f);
    } catch (e) {
      error = `${f}: ${(e as Error).message}`;
    }
  }
  const v = (sharp as unknown as { versions?: Record<string, string> }).versions;
  return { sharp: true, version: v?.sharp, libvips: v?.vips, formats, error, ms: Date.now() - t0 };
}

/** why an image couldn't be served (the client then shows its procedural art) */
export type ImageFailure = 'missing' | 'timeout' | 'upstream-error' | 'not-an-image' | 'unsupported';

export interface ImageAnswer extends ImageResult {
  /** the upstream original sent as is on a cold miss (the resized / re-encoded copy is made in the background) */
  passthrough?: boolean;
}

/** one concise line per image failure (docker logs) */
export type ImageLog = (line: Record<string, unknown>) => void;

export class ImageCache {
  private mem = new Map<string, ImageResult>();
  private hashes = new Map<string, string>();
  private ready: Promise<unknown>;
  /** on-disk LRU: key → size, in least-recently-used order (Map keeps insertion order; touched keys move to the end) */
  private disk = new Map<string, number>();
  private diskBytes = 0;
  private readonly maxDiskBytes: number;
  /** a poster row asks for the same URL from several cards at once: one fetch + one encode */
  readonly inflight = new Inflight();
  /** background re-encodes (one per cache key) */
  private encoding = new Inflight();
  /** AVIF/WebP encodes at a time (libvips is multi-threaded already; this keeps a cold page from starving the API) */
  /** a quarter of the CPUs (12-thread NAS: 3; 2-vCPU box: 1) — request handling must keep cores for itself */
  private readonly encodeSlots = Math.max(1, envNum(process.env, 'IMAGE_ENCODE_CONCURRENCY', Math.floor(availableParallelism() / 4)));
  private encodeLim = limiter(this.encodeSlots);
  private encodesActive = 0;
  /** originals of misses whose encode is still running (served as is meanwhile), and that encode */
  private originals = new Map<string, { original: ImageResult; made?: Promise<ImageResult> }>();
  /**
   * Upstream fetches at a time, per source: TMDB's CDN takes a cold page's ~190 images fine at 96 in flight (a browser on HTTP/2 to image.tmdb.org opens as many streams)
   * (190 × ~0.5 s / 96 ≈ 1 s); Jellyfin resizes on the NAS CPU, so it gets fewer.
   */
  private tmdbLim = limiter(Math.max(1, envNum(process.env, 'IMAGE_TMDB_CONCURRENCY', 96)));
  private jfLim = limiter(Math.max(1, envNum(process.env, 'IMAGE_JELLYFIN_CONCURRENCY', 8)));
  private readonly fetchTimeoutMs = envNum(process.env, 'IMAGE_FETCH_TIMEOUT_MS', 8000);
  private readonly encodeWaitMs = envNum(process.env, 'IMAGE_ENCODE_WAIT_MS', 400);
  /** failed sources: 404 for 10 min, timeouts / 5xx for 30 s — answered at once instead of asked again */
  private negative = new Map<string, { until: number; reason: ImageFailure }>();
  stats = { hits: 0, disk: 0, fetched: 0, passthrough: 0, encoded: 0, failed: 0, negativeHits: 0, retries: 0 };

  constructor(private cfg: Config, private fetchImpl: typeof fetch = fetch, private authHeader?: () => string, private log: ImageLog = () => {}, private stills?: RecStills) {
    this.maxDiskBytes = (cfg.imageCacheMaxMb ?? 2048) * 1024 * 1024;
    this.ready = mkdir(cfg.cacheDir, { recursive: true })
      .then(() => this.scan())
      .catch(() => {});
  }

  /** Existing cache files, oldest first (mtime), so eviction picks up where the last run left off. */
  private async scan(): Promise<void> {
    const all = await readdir(this.cfg.cacheDir);
    const names = all.filter((n) => /^[0-9a-f]{40}$/.test(n));
    // blurhash files (<sha1 of src>.bh) are not part of the size budget and nothing deleted them: 36,697 had piled up by 8 Dec, 32,219
    // older than 30 days. One that is still read is touched on every read (load), so only unread ones age out; a missing one is just
    // computed again the next time the picture is fetched.
    const old = Date.now() - BLURHASH_KEEP_MS;
    for (const n of all.filter((x) => /^[0-9a-f]{40}\.bh$/.test(x))) {
      const s = await stat(join(this.cfg.cacheDir, n)).catch(() => null);
      if (s && s.mtimeMs < old) await unlink(join(this.cfg.cacheDir, n)).catch(() => {});
    }
    const st = await Promise.all(names.map(async (n) => ({ n, s: await stat(join(this.cfg.cacheDir, n)).catch(() => null) })));
    for (const { n, s } of st.filter((x) => x.s).sort((a, b) => a.s!.mtimeMs - b.s!.mtimeMs)) {
      this.disk.set(n, s!.size);
      this.diskBytes += s!.size;
    }
    await this.evict();
  }

  private touch(key: string, size?: number) {
    const prev = this.disk.get(key);
    if (prev !== undefined) this.disk.delete(key);
    const sz = size ?? prev ?? 0;
    if (prev === undefined) this.diskBytes += sz;
    else this.diskBytes += sz - prev;
    this.disk.set(key, sz);
  }

  private async evict(): Promise<void> {
    for (const [k, sz] of this.disk) {
      if (this.diskBytes <= this.maxDiskBytes) break;
      this.disk.delete(k);
      this.diskBytes -= sz;
      this.mem.delete(k);
      await Promise.all([unlink(join(this.cfg.cacheDir, k)), unlink(join(this.cfg.cacheDir, k + '.type'))].map((p) => p.catch(() => {})));
    }
  }

  get diskUsage(): { bytes: number; files: number } {
    return { bytes: this.diskBytes, files: this.disk.size };
  }

  blurhash(src: string): string | undefined {
    return this.hashes.get(src);
  }

  // ---- batch 9: prewarm ----
  // A picture seen for the first time went out as the upstream original (a q96 Jellyfin JPEG, or TMDB's own JPEG: 2-5x the bytes of
  // the AVIF / WebP) while the real variant was made behind it, so the first view of every new row was the heaviest one. Now the art
  // a Home answer is about to show is requested by the BFF itself, at the widths and format real clients asked for lately, as soon as the
  // answer goes out: by the time the browser asks, the variant is in memory (and its BlurHash is known for the next payload).
  private recent = new Map<string, Map<string, { w: number | undefined; format: ImageFormat; webpOk: boolean; at: number }>>();
  private prewarmed = new Set<string>();
  private prewarmRunning = false;
  prewarmStats = { queued: 0, warmed: 0, skipped: 0 };

  /** remember which (width, format) a real client asked for, per kind of picture (poster / backdrop / logo) */
  noteRequest(src: string, w: number | undefined, format: ImageFormat, webpOk: boolean): void {
    const cls = imageClass(src);
    if (!cls) return;
    const m = this.recent.get(cls) ?? new Map();
    const sw = snapWidth(w);
    m.set(`${sw ?? ''}|${format}`, { w: sw, format, webpOk, at: Date.now() });
    if (m.size > 6) m.delete([...m.entries()].sort((a, b) => a[1].at - b[1].at)[0]![0]);
    this.recent.set(cls, m);
  }

  /**
   * Warm these sources (the order is the page's: hero first). At most `perSrc` most-recent shapes per source, never while the encode pool
   * is busy, one at a time, and each shape once per boot (a snapshot rebuilt every 20 s asks again and again).
   */
  prewarm(srcs: string[], opts: { max?: number; perSrc?: number } = {}): void {
    const todo: { src: string; w: number | undefined; format: ImageFormat; webpOk: boolean; id: string }[] = [];
    for (const src of srcs.slice(0, opts.max ?? 48)) {
      const cls = imageClass(src);
      const shapes = cls ? [...(this.recent.get(cls)?.values() ?? [])].sort((a, b) => b.at - a.at).slice(0, opts.perSrc ?? 2) : [];
      for (const sh of shapes) {
        const id = `${src}|${sh.w ?? ''}|${sh.format}`;
        if (this.prewarmed.has(id)) continue;
        this.prewarmed.add(id);
        if (this.prewarmed.size > 20000) this.prewarmed.clear();
        todo.push({ src, ...sh, id });
      }
    }
    if (!todo.length) return;
    this.prewarmStats.queued += todo.length;
    void this.runPrewarm(todo);
  }

  private async runPrewarm(todo: { src: string; w: number | undefined; format: ImageFormat; webpOk: boolean; id: string }[]): Promise<void> {
    if (this.prewarmRunning) {
      // a batch is running: this one follows it (the page that asked is the newer one)
      this.pendingPrewarm.push(...todo);
      return;
    }
    this.prewarmRunning = true;
    try {
      let batch: typeof todo | undefined = todo;
      while (batch) {
        for (const t of batch) {
          // user-facing work first: wait out a busy encode pool (bounded), then go
          for (let i = 0; i < 20 && this.encodesActive >= this.encodeSlots; i++) await new Promise((r) => setTimeout(r, 100));
          const r = await this.get(t.src, { w: t.w, format: t.format, webpOk: t.webpOk }).catch(() => ({ failed: 'upstream-error' as const }));
          if ('failed' in r) this.prewarmStats.skipped++;
          else this.prewarmStats.warmed++;
        }
        batch = this.pendingPrewarm.length ? this.pendingPrewarm.splice(0, this.pendingPrewarm.length) : undefined;
      }
    } finally {
      this.prewarmRunning = false;
    }
  }
  private pendingPrewarm: { src: string; w: number | undefined; format: ImageFormat; webpOk: boolean; id: string }[] = [];

  /** the image, or why not (never throws, never waits longer than ~2 × the fetch timeout) */
  async get(src: string, opts: { w?: number; format?: ImageFormat; webpOk?: boolean; /** the client is away from home: see AWAY_WAIT_MS */ away?: boolean } = {}): Promise<ImageAnswer | { failed: ImageFailure }> {
    // a recording's still (ffmpeg frame, 640 px JPEG, cached by RecStills): no resize / re-encode here
    const rec = parseRecSource(src);
    if (rec) {
      const jpg = this.stills ? await this.stills.get(rec.id, rec.durationSec).catch(() => null) : null;
      return jpg ? { body: jpg, contentType: 'image/jpeg' } : { failed: this.stills ? 'upstream-error' : 'unsupported' };
    }
    const w = snapWidth(opts.w);
    const fmt: ImageFormat = isLogoSrc(src) ? (opts.webpOk !== false && (opts.format === 'avif' || opts.format === 'webp') ? 'lwebp' : 'png') : opts.format === 'avif' && (w ?? 0) > AVIF_MAX_W && opts.webpOk !== false ? 'webp' : (opts.format ?? 'orig');
    const target = resolveImage(src, this.cfg, w);
    if (!target) return { failed: 'unsupported' };
    const key = createHash('sha1').update(`${IMAGE_CACHE_VERSION}|${src}|${w ?? ''}|${fmt}`).digest('hex');
    const hit = this.mem.get(key);
    if (hit) {
      this.stats.hits++;
      this.touch(key);
      return hit;
    }
    return this.inflight.run(opts.away ? `${key}|away` : key, () => this.load(src, key, target, w, fmt, !!opts.away));
  }

  private async load(src: string, key: string, target: { url: string; jellyfin: boolean }, w: number | undefined, fmt: ImageFormat, away = false): Promise<ImageAnswer | { failed: ImageFailure }> {
    await this.ready;
    const file = join(this.cfg.cacheDir, key);
    try {
      const [body, meta] = await Promise.all([readFile(file), readFile(file + '.type', 'utf8')]);
      const r = { body, contentType: meta };
      this.stats.disk++;
      this.remember(key, r);
      this.touch(key, body.length);
      if (!this.hashes.has(src)) {
        const bh = join(this.cfg.cacheDir, createHash('sha1').update(src).digest('hex') + '.bh');
        void readFile(bh, 'utf8').then((h) => { this.rememberHash(src, h); const n = new Date(); void utimes(bh, n, n).catch(() => {}); }).catch(() => {});
      }
      return r;
    } catch {
      /* miss */
    }
    // encoding right now (a second card / the next page asked meanwhile): the original we already have
    const pendingOriginal = this.originals.get(key);
    if (pendingOriginal) {
      const made = away && pendingOriginal.made && heavy(pendingOriginal.original) ? await withTimeout(pendingOriginal.made.catch(() => null), AWAY_WAIT_MS, null) : null;
      if (made) return made;
      this.stats.passthrough++;
      return { ...pendingOriginal.original, passthrough: true };
    }
    const neg = this.negative.get(target.url);
    if (neg && Date.now() < neg.until) {
      this.stats.negativeHits++;
      return { failed: neg.reason };
    }
    const got = await this.fetchOriginal(src, target);
    if ('failed' in got) return got;
    const original = got;
    const svg = original.contentType.includes('svg');
    const sharp = await loadSharp();
    // SVG is never passed through (it can carry script); it is rasterised inline, or refused without sharp
    if (svg) {
      if (!sharp) return { failed: 'unsupported' };
      const out = await this.encode(src, key, file, original, w, 'webp', true).catch(() => null);
      return out ?? { failed: 'not-an-image' };
    }
    if (!sharp) return original; // nothing to resize with: the original, as is
    const wantsWork = !!w || fmt !== 'orig';
    if (!wantsWork) {
      void this.encode(src, key, file, original, w, fmt, false).catch(() => null);
      return original;
    }
    // cold miss: the resized AVIF / WebP if it's ready within IMAGE_ENCODE_WAIT_MS (a poster: ~60–90 ms), else the
    // upstream original right away (TMDB / Jellyfin already sized it ≥ the asked width) while the encode finishes in
    // the background — the next request (and every one after) gets that. A busy cold page never queues on encodes.
    // (only when the encode pool has room: on a busy cold page every miss goes out as the original at once)
    // batch 9: a wide picture (a hero / title backdrop, >= 1280 px) takes 0.3-1.3 s to encode, so waiting 400 ms for it only delayed the
    // original that was going out anyway (measured: every cold backdrop paid the full wait): it goes out at once, the variant follows
    // away from home it is the other way round: the original is what takes long
    const heavyAway = away && heavy(original);
    const waitMs = heavyAway ? AWAY_WAIT_MS : (w ?? 0) >= WIDE_PX ? 0 : this.encodeWaitMs;
    const busy = (!heavyAway && this.encodesActive >= this.encodeSlots) || waitMs <= 0;
    const pending: { original: ImageResult; made?: Promise<ImageResult> } = { original };
    this.originals.set(key, pending);
    const enc = this.encoding.run(key, () => this.encode(src, key, file, original, w, fmt, false).finally(() => this.originals.delete(key)));
    pending.made = enc;
    const done = busy ? null : await withTimeout(enc.catch(() => null), waitMs, null);
    if (done) return done;
    this.stats.passthrough++;
    return { ...original, passthrough: true };
  }

  /** fetch the upstream original: bounded concurrency, 8 s timeout, one retry with jitter on timeout / 5xx / network */
  private async fetchOriginal(src: string, target: { url: string; jellyfin: boolean }): Promise<ImageResult | { failed: ImageFailure }> {
    const lim = target.jellyfin ? this.jfLim : this.tmdbLim;
    const t0 = Date.now();
    let last: { reason: ImageFailure; status?: number; error?: string } = { reason: 'upstream-error' };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        this.stats.retries++;
        await new Promise((r) => setTimeout(r, 150 + Math.random() * 450));
      }
      try {
        const r = await lim(async () => {
          const res = await this.fetchImpl(target.url, { headers: target.jellyfin && this.authHeader ? { Authorization: this.authHeader() } : {}, signal: AbortSignal.timeout(this.fetchTimeoutMs) });
          return { res, body: res.ok ? Buffer.from(await res.arrayBuffer()) : null };
        });
        if (r.res.ok && r.body) {
          const contentType = r.res.headers.get('content-type') ?? 'image/jpeg';
          if (!contentType.startsWith('image/')) {
            last = { reason: 'not-an-image', status: r.res.status };
            break;
          }
          this.stats.fetched++;
          return { body: r.body, contentType };
        }
        last = { reason: r.res.status === 404 || r.res.status === 410 ? 'missing' : 'upstream-error', status: r.res.status };
        await r.res.body?.cancel().catch(() => {});
        if (last.reason === 'missing' || (r.res.status < 500 && r.res.status !== 429)) break;
      } catch (e) {
        const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
        last = { reason: timedOut ? 'timeout' : 'upstream-error', error: (e as Error).message };
      }
    }
    this.stats.failed++;
    this.negative.set(target.url, { until: Date.now() + (last.reason === 'missing' ? 10 * 60_000 : 30_000), reason: last.reason });
    if (this.negative.size > 5000) for (const [k, v] of this.negative) if (Date.now() >= v.until) this.negative.delete(k);
    this.log({ msg: 'image failed', src, reason: last.reason, status: last.status, error: last.error, ms: Date.now() - t0, source: target.jellyfin ? 'jellyfin' : 'tmdb' });
    return { failed: last.reason };
  }

  /** resize / re-encode on the bounded pool, remember it (memory now, disk in the background) */
  private async encode(src: string, key: string, file: string, original: ImageResult, w: number | undefined, fmt: ImageFormat, svg: boolean): Promise<ImageResult> {
    const sharp = (await loadSharp())!;
    let out: ImageResult = original;
    try {
      this.encodesActive++;
      out = await this.encodeLim(async () => {
        let img = sharp(original.body, { failOn: 'none', density: svg ? 144 : undefined, limitInputPixels: 64e6 });
        // a channel logo is centred on its CONTENT, not on its canvas: logos come with uneven transparent / flat-colour margins
        // (a mark drawn to one side of its file reads as off-centre in every tile). Trim the margin first (shared with probeLogo).
        let upscaled = false;
        if (isLogoSrc(src)) {
          const t = await trimMargin(original.body, sharp);
          if (t) img = sharp(t, { failOn: 'none', limitInputPixels: 64e6 });
          // a small raster is brought to >= 256 px on its long side, so the SPA can size every mark by optical weight instead of by how few pixels it has
          if (!svg) {
            const m = await sharp(t ?? original.body, { failOn: 'none', limitInputPixels: 64e6 }).metadata();
            const up = logoUpscale(m.width, m.height);
            if (up) {
              img = sharp(await img.resize({ width: up.width, height: up.height, kernel: 'lanczos3' }).png().toBuffer(), { failOn: 'none' });
              upscaled = true;
            }
          }
        }
        if (w && !upscaled) img = img.resize({ width: w, withoutEnlargement: !svg });
        if (fmt === 'lwebp') return { body: await img.webp({ lossless: true, effort: 4 }).toBuffer(), contentType: 'image/webp' };
        if (fmt === 'png') return { body: await img.png({ compressionLevel: 9 }).toBuffer(), contentType: 'image/png' };
        if (fmt === 'avif') return { body: await img.avif(ENCODE.avif).toBuffer(), contentType: 'image/avif' };
        if (fmt === 'webp' || svg) return { body: await img.webp(ENCODE.webp).toBuffer(), contentType: 'image/webp' };
        if (w || fmt === 'jpeg') return { body: await img.jpeg(ENCODE.jpeg).toBuffer(), contentType: 'image/jpeg' };
        return original;
      }).finally(() => this.encodesActive--);
      this.stats.encoded++;
      if (!this.hashes.has(src)) void this.computeBlurhash(src, original.body, sharp);
    } catch (e) {
      if (svg) throw e;
      this.log({ msg: 'image encode failed', src, error: (e as Error).message });
      out = original;
    }
    this.remember(key, out);
    // the disk copy (and LRU eviction) follows in the background — the memory copy serves until then
    const written = out;
    void Promise.all([writeFile(file, written.body), writeFile(file + '.type', written.contentType)])
      .then(() => {
        this.touch(key, written.body.length);
        return this.evict();
      })
      .catch(() => {});
    return out;
  }

  private async computeBlurhash(src: string, body: Buffer, sharp: Sharp) {
    try {
      const { encode } = await import('blurhash');
      const { data, info } = await sharp(body).resize(32, 32, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const h = encode(new Uint8ClampedArray(data), info.width, info.height, 4, 3);
      this.rememberHash(src, h);
      await writeFile(join(this.cfg.cacheDir, createHash('sha1').update(src).digest('hex') + '.bh'), h).catch(() => {});
    } catch {
      /* placeholder is optional */
    }
  }

  /** blurhashes by source URL, at most 20,000 (it was an unbounded Map: one entry per picture ever served) */
  private rememberHash(src: string, h: string): void {
    this.hashes.delete(src);
    this.hashes.set(src, h);
    if (this.hashes.size > 20_000) this.hashes.delete(this.hashes.keys().next().value as string);
  }

  private remember(key: string, r: ImageResult) {
    if (this.mem.size > 600) this.mem.delete(this.mem.keys().next().value as string);
    this.mem.set(key, r);
  }
}

/** Add `"blurhash":"…"` next to every proxied image URL whose hash is known. */
export function annotateBlurhash(json: string, lookup: (src: string) => string | undefined): string {
  return json.replace(/"url":"\/api\/img\?src=([^"&]+)(?:&[^"]*)?"/g, (whole, enc: string) => {
    const h = lookup(decodeURIComponent(enc));
    return h ? `${whole},"blurhash":${JSON.stringify(h)}` : whole;
  });
}
