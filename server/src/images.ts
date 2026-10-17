// Image proxy + cache for TMDB and Jellyfin artwork.
// - Only two strictly-parsed source formats are accepted (no arbitrary URLs → no SSRF):
//     tmdb:<size>:/<file>.(jpg|png|svg|webp)        jf:<itemId>:<ImageType>:<tag>:<maxWidth>
// - `w` asks for an exact display width (snapped to 32 px so variants stay cacheable). TMDB: the smallest CDN size ≥ w;
//   Jellyfin: fillWidth=w. The result is re-encoded to AVIF or WebP (by Accept) with sharp and cached on disk.
// - A BlurHash of every original is computed once and attached to later API responses as an instant placeholder.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from './config';

export interface ImageResult {
  body: Buffer;
  contentType: string;
}

const TMDB_RE = /^tmdb:(w92|w154|w185|w300|w342|w500|w780|w1280|h632|original):(\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|svg|webp))$/;
const JF_RE = /^jf:([0-9a-f-]{32,36}):(Primary|Backdrop|Thumb|Logo|Banner):([A-Za-z0-9]+):(\d{2,4})$/i;
/** a profile picture someone uploaded (Jellyfin user image): jfu:<userId>:<tag> */
const JFU_RE = /^jfu:([0-9a-f-]{32,36}):([A-Za-z0-9]+)$/i;
const TMDB_W = [92, 154, 185, 300, 342, 500, 780, 1280];

/** The only widths the proxy renders (so a client can't fill the cache with arbitrary variants). */
export const IMAGE_WIDTHS = [96, 160, 240, 320, 384, 480, 640, 800, 960, 1280, 1600, 1920, 2560] as const;

export function snapWidth(w: number | undefined): number | undefined {
  if (!w || !Number.isFinite(w)) return undefined;
  return IMAGE_WIDTHS.find((x) => x >= w) ?? IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1];
}

export function resolveImage(src: string, cfg: Pick<Config, 'tmdbImageBase' | 'jellyfinUrl'>, w?: number): { url: string; jellyfin: boolean } | null {
  let m = src.match(TMDB_RE);
  if (m) {
    let size = m[1];
    if (w && size.startsWith('w')) size = `w${TMDB_W.find((x) => x >= w) ?? 1280}`;
    if (w && w > 1280) size = 'original';
    return { url: `${cfg.tmdbImageBase}/${size}${m[2]}`, jellyfin: false };
  }
  m = src.match(JF_RE);
  if (m) {
    const width = w ?? Number(m[4]);
    return { url: `${cfg.jellyfinUrl}/Items/${m[1]}/Images/${m[2]}?tag=${m[3]}&${w ? `fillWidth=${width}` : `maxWidth=${width}`}&quality=90`, jellyfin: true };
  }
  m = src.match(JFU_RE);
  if (m) return { url: `${cfg.jellyfinUrl}/UserImage?userId=${m[1]}&tag=${m[2]}&fillWidth=${w ?? 320}&quality=90`, jellyfin: true };
  return null;
}

export type ImageFormat = 'avif' | 'webp' | 'jpeg' | 'orig';

/** By Accept. The Tizen client asks explicitly (`f=webp`): Samsung's Chromium 85-based engine has no AVIF decoder. */
export function pickFormat(accept: string | undefined): ImageFormat {
  if (/image\/avif/.test(accept ?? '')) return 'avif';
  if (/image\/webp/.test(accept ?? '')) return 'webp';
  return 'orig';
}

type Sharp = typeof import('sharp').default;
let sharpMod: Promise<Sharp | null> | null = null;
const loadSharp = () => (sharpMod ??= import('sharp').then((m) => (m.default ?? m) as unknown as Sharp).catch(() => null));

export class ImageCache {
  private mem = new Map<string, ImageResult>();
  private hashes = new Map<string, string>();
  private ready: Promise<unknown>;
  /** on-disk LRU: key → size, in least-recently-used order (Map keeps insertion order; touched keys move to the end) */
  private disk = new Map<string, number>();
  private diskBytes = 0;
  private readonly maxDiskBytes: number;

  constructor(private cfg: Config, private fetchImpl: typeof fetch = fetch, private authHeader?: () => string) {
    this.maxDiskBytes = (cfg.imageCacheMaxMb ?? 2048) * 1024 * 1024;
    this.ready = mkdir(cfg.cacheDir, { recursive: true })
      .then(() => this.scan())
      .catch(() => {});
  }

  /** Existing cache files, oldest first (mtime), so eviction picks up where the last run left off. */
  private async scan(): Promise<void> {
    const names = (await readdir(this.cfg.cacheDir)).filter((n) => /^[0-9a-f]{40}$/.test(n));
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

  async get(src: string, opts: { w?: number; format?: ImageFormat } = {}): Promise<ImageResult | null> {
    const w = snapWidth(opts.w);
    const fmt = opts.format ?? 'orig';
    const target = resolveImage(src, this.cfg, w);
    if (!target) return null;
    const key = createHash('sha1').update(`${src}|${w ?? ''}|${fmt}`).digest('hex');
    const hit = this.mem.get(key);
    if (hit) {
      this.touch(key);
      return hit;
    }
    await this.ready;
    const file = join(this.cfg.cacheDir, key);
    try {
      const [body, meta] = await Promise.all([readFile(file), readFile(file + '.type', 'utf8')]);
      const r = { body, contentType: meta };
      this.remember(key, r);
      this.touch(key, body.length);
      if (!this.hashes.has(src)) void readFile(join(this.cfg.cacheDir, createHash('sha1').update(src).digest('hex') + '.bh'), 'utf8').then((h) => this.hashes.set(src, h)).catch(() => {});
      return r;
    } catch {
      /* miss */
    }
    const res = await this.fetchImpl(target.url, { headers: target.jellyfin && this.authHeader ? { Authorization: this.authHeader() } : {} });
    if (!res.ok) return null;
    const original = { body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'image/jpeg' };
    if (!original.contentType.startsWith('image/')) return null;
    let out = original;
    const svg = original.contentType.includes('svg');
    const sharp = await loadSharp();
    // SVG is never passed through (it can carry script); it is rasterised, or refused without sharp
    if (svg && !sharp) return null;
    if (sharp) {
      try {
        let img = sharp(original.body, { failOn: 'none', density: svg ? 144 : undefined, limitInputPixels: 64e6 });
        if (w) img = img.resize({ width: w, withoutEnlargement: !svg });
        if (fmt === 'avif') out = { body: await img.avif({ quality: 50, effort: 2 }).toBuffer(), contentType: 'image/avif' };
        else if (fmt === 'webp' || svg) out = { body: await img.webp({ quality: 74, effort: 3 }).toBuffer(), contentType: 'image/webp' };
        else if (w || fmt === 'jpeg') out = { body: await img.jpeg({ quality: 80, mozjpeg: true }).toBuffer(), contentType: 'image/jpeg' };
        if (!this.hashes.has(src)) void this.computeBlurhash(src, original.body, sharp);
      } catch {
        if (svg) return null;
        out = original;
      }
    }
    this.remember(key, out);
    await Promise.all([writeFile(file, out.body), writeFile(file + '.type', out.contentType)]).catch(() => {});
    this.touch(key, out.body.length);
    await this.evict();
    return out;
  }

  private async computeBlurhash(src: string, body: Buffer, sharp: Sharp) {
    try {
      const { encode } = await import('blurhash');
      const { data, info } = await sharp(body).resize(32, 32, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const h = encode(new Uint8ClampedArray(data), info.width, info.height, 4, 3);
      this.hashes.set(src, h);
      await writeFile(join(this.cfg.cacheDir, createHash('sha1').update(src).digest('hex') + '.bh'), h).catch(() => {});
    } catch {
      /* placeholder is optional */
    }
  }

  private remember(key: string, r: ImageResult) {
    if (this.mem.size > 600) this.mem.delete(this.mem.keys().next().value as string);
    this.mem.set(key, r);
  }
}

/** Add `"blurhash":"…"` next to every proxied image URL whose hash is known. */
export function annotateBlurhash(json: string, lookup: (src: string) => string | undefined): string {
  return json.replace(/"url":"\/api\/img\?src=([^"&]+)(?:&sig=[^"]*)?"/g, (whole, enc: string) => {
    const h = lookup(decodeURIComponent(enc));
    return h ? `${whole},"blurhash":${JSON.stringify(h)}` : whole;
  });
}
