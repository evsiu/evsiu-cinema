// Which of a channel's logos to use, and what to know about the one that was cached.
//
// iptv-org's logos.json lists several files per channel with their real pixel size, format and tags. The old pick
// (logoScore) gave size at most +10 points while "transparent", "horizontal" and "wordmark proportions" gave +65, so a
// 100-px wide wordmark beat a 2000-px one, and every SVG was ranked last (-100). pickBestLogo ranks by what the picture
// can actually show on a 4K screen: vector first, then real pixel area.
import { analyzeRgba, logoBackdrop, type LogoFields } from '../../../shared/logo';

export interface LogoCandidate { url: string; in_use?: boolean; tags?: string[]; width?: number; height?: number; format?: string | null }

/** a raster whose short side is under this many pixels is not shown (the channel keeps its name instead of a blur) */
export const MIN_SHORT_SIDE = 48;
/** pixel area beyond this earns nothing more: it is only bytes (the image proxy never shows more than a 4K tile) */
const AREA_CAP = 2048 * 2048;
/** a logo this wide or this tall is a banner / sliver, not a mark that fits a tile */
const ASPECT_MIN = 0.4;
const ASPECT_MAX = 8;
/** same families as iptvorg.ts BAD_URL: anything but public http(s) (localhost, private networks) is never fetched */
const BAD_LOGO_URL = /^(?!https?:\/\/)|localhost|127\.0\.0\.1|\/\/10\.|\/\/192\.168\./i;

const isSvg = (c: LogoCandidate) => (c.format ?? '').toUpperCase() === 'SVG' || /\.svg(\?|$)/i.test(c.url);

/** the picture's pixel size when iptv-org states it */
function sizeOf(c: LogoCandidate): { w: number; h: number } | null {
  return c.width && c.height && c.width > 0 && c.height > 0 ? { w: c.width, h: c.height } : null;
}

export function logoUsable(c: LogoCandidate): boolean {
  if (!c.url || BAD_LOGO_URL.test(c.url)) return false;
  const s = sizeOf(c);
  if (s) {
    const r = s.w / s.h;
    if (r < ASPECT_MIN || r > ASPECT_MAX) return false;
    if (!isSvg(c) && Math.min(s.w, s.h) < MIN_SHORT_SIDE) return false; // a vector scales; a raster this small cannot
  }
  return true;
}

/**
 * Higher is better. Vector beats every raster; among rasters log2(pixel area) decides (so doubling the area is worth
 * one point), PNG / WebP / transparent beat JPEG / GIF at a moderate exchange rate, and a logo iptv-org no longer uses is demoted.
 */
export function logoRank(c: LogoCandidate): number {
  const fmt = (c.format ?? '').toUpperCase();
  const s = sizeOf(c);
  let sc = isSvg(c) ? 1000 : 0;
  if (!isSvg(c)) {
    // unknown size: assumed small, so any logo with a stated real size beats it
    const area = s ? Math.min(s.w * s.h, AREA_CAP) : 128 * 128;
    sc += Math.log2(area);
  }
  if (fmt === 'JPEG' || fmt === 'JPG' || fmt === 'GIF') sc -= 1.5; // a solid plate behind the mark, lossy edges
  else if (fmt === 'PNG' || fmt === 'WEBP') sc += 0.5;
  if ((c.tags ?? []).includes('transparent')) sc += 1;
  if (c.in_use === false) sc -= 2;
  return sc;
}

/** every usable candidate, best first (stable: iptv-org's own order breaks ties) */
export function rankLogos<T extends LogoCandidate>(candidates: readonly T[]): T[] {
  return candidates
    .filter(logoUsable)
    .map((c, i) => ({ c, i, sc: logoRank(c) }))
    .sort((a, b) => b.sc - a.sc || a.i - b.i)
    .map((x) => x.c);
}

/** the best logo, or undefined when none is usable (the channel then shows its name) */
export function pickBestLogo<T extends LogoCandidate>(candidates: readonly T[]): T | undefined {
  return rankLogos(candidates)[0];
}

/** best raster (non-vector) candidate: what stands in when the vector cannot be rendered */
export function bestRaster<T extends LogoCandidate>(candidates: readonly T[]): T | undefined {
  return rankLogos(candidates.filter((c) => !isSvg(c)))[0];
}

/** is this pick clearly below what a curated transparent PNG (tv-logo/tv-logos, ~512 px) would show? Then that one replaces it. */
export function logoIsWeak(c: LogoCandidate | undefined): boolean {
  if (!c) return true;
  if (isSvg(c)) return false;
  const f = (c.format ?? '').toUpperCase();
  if (f === 'JPEG' || f === 'JPG' || f === 'GIF') return true;
  const s = sizeOf(c);
  return !s || s.w * s.h < 512 * 200;
}

// ---------- measuring the cached file ----------
export interface LogoMeta extends Required<LogoFields> { tone: 'dark' | 'light' }

type SharpFn = typeof import('sharp').default;

/**
 * Real pixel size + the tile ground for decoded bytes (done once, when the logo is cached; the guide only reads the result).
 * Samples a 64-px copy; returns null if the bytes cannot be decoded.
 */
/**
 * The logo with its empty margin removed (transparent border, or a flat-colour border the same as the corner pixel), so the
 * visible mark is centred in its file. null = nothing to trim / could not (the original is used). Never trims below 8 px a side.
 */
/** alpha below this (of 255) is a faint glow / drop shadow / fringe, not ink: it never widens the box */
const TRIM_ALPHA = 40;
/** a logo is brought to at least this many pixels on its long side (lanczos3), so a 90-px mark is not a blur and not tiny */
export const LOGO_MIN_LONG = 256;
/** ... but never enlarged more than this (a 48-px raster would otherwise be a smear) */
const LOGO_MAX_UPSCALE = 6;

/**
 * Size to bring a logo to so its long side is at least LOGO_MIN_LONG; null when it is already that big (or unmeasurable).
 * Pure; the aspect ratio is kept to within a pixel.
 */
export function logoUpscale(w: number | undefined, h: number | undefined): { width: number; height: number } | null {
  if (!w || !h || !(w > 0) || !(h > 0)) return null;
  const long = Math.max(w, h);
  if (long >= LOGO_MIN_LONG) return null;
  const k = Math.min(LOGO_MIN_LONG / long, LOGO_MAX_UPSCALE);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/**
 * The logo with its empty margin removed, so the visible mark is centred in its file and its size is the mark's size.
 * A logo on transparency is trimmed to the box of pixels with alpha >= TRIM_ALPHA (a soft glow or shadow around the mark
 * does not count). A logo on a flat plate (opaque corners) is trimmed by colour.
 * null = nothing to trim / could not (the original is used). Never trims below 8 px a side.
 */
export async function trimMargin(body: Buffer, sharp: SharpFn): Promise<Buffer | null> {
  try {
    const { data, info } = await sharp(body, { failOn: 'none', limitInputPixels: 64e6 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = info.width, H = info.height;
    if (!W || !H) return null;
    const cornerA = Math.max(data[3]!, data[(W - 1) * 4 + 3]!, data[((H - 1) * W) * 4 + 3]!, data[((H - 1) * W + W - 1) * 4 + 3]!);
    let l = 0, t = 0, w = W, h = H;
    if (cornerA < 200) {
      let x0 = W, x1 = -1, y0 = H, y1 = -1;
      for (let y = 0; y < H; y++) {
        const row = y * W * 4 + 3;
        for (let x = 0; x < W; x++) {
          if (data[row + x * 4]! >= TRIM_ALPHA) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            y1 = y;
          }
        }
      }
      if (x1 < 0) return null; // nothing visible
      l = x0;
      t = y0;
      w = x1 - x0 + 1;
      h = y1 - y0 + 1;
    } else {
      const tr = await sharp(body, { failOn: 'none', limitInputPixels: 64e6 }).ensureAlpha().trim({ threshold: 12 }).png().toBuffer({ resolveWithObject: true });
      if (tr.info.width < 8 || tr.info.height < 8) return null;
      if (tr.info.width === W && tr.info.height === H) return null;
      return tr.data;
    }
    if (w < 8 || h < 8) return null;
    if (w === W && h === H) return null;
    return await sharp(body, { failOn: 'none', limitInputPixels: 64e6 }).ensureAlpha().extract({ left: l, top: t, width: w, height: h }).png().toBuffer();
  } catch {
    return null;
  }
}

export async function probeLogo(body0: Buffer, sharp: SharpFn): Promise<LogoMeta | null> {
  const body = (await trimMargin(body0, sharp)) ?? body0;
  try {
    const meta = await sharp(body, { failOn: 'none', limitInputPixels: 64e6 }).metadata();
    if (!meta.width || !meta.height) return null;
    const { data, info } = await sharp(body, { failOn: 'none', limitInputPixels: 64e6 }).resize(64, 64, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const stats = analyzeRgba(data, info.width, info.height);
    const g = logoBackdrop(stats);
    return { logoW: meta.width, logoH: meta.height, logoBg: g.bg, logoBg2: g.bg2, logoFill: Math.round(stats.coverage * 100) / 100, tone: g.tone };
  } catch {
    return null;
  }
}
