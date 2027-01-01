import { fastMode } from '../app/fast';
import { isTvLayout } from '../app/layout';
// Round 9: which width to ask the image proxy for (pure; tests/unit/image-sizes.test.ts).
//
// Requested width ≥ rendered CSS px × devicePixelRatio × the largest scale the image is ever shown at (a focused
// poster grows to 1.10, a focused tile to 1.08, a Ken Burns backdrop to 1.06), rounded UP to one of the proxy's size
// classes (server/src/images/images.ts IMAGE_WIDTHS — the proxy renders only these). A 3440 px wide backdrop therefore asks for
// 3840, which the proxy serves from TMDB's original; a 302 px poster on a 3440×1440 screen asks for 480 instead of the
// old fixed 220 → 240 that was visibly soft there.

export const IMAGE_WIDTHS = [96, 160, 240, 320, 384, 480, 640, 800, 960, 1280, 1600, 1920, 2560, 3200, 3840] as const;

/** DPR is used as reported up to 3 (phones); beyond that the eye can't tell and the bytes add up */
const MAX_DPR = 3;

/** a card's picture on a low-end device (≤ 2 GB / ≤ 4 cores, e.g. a phone at DPR 3): 2x is plenty at poster size, and a 3x bitmap is 2.25x the decoded memory */
export const TILE_DPR_LOW_END = 2;
/** the DPR a picture is requested at: the hero / backdrops get the full DPR, tiles on low-end devices are capped at 2 */
export const dprFor = (dpr: number, tile: boolean, lowEnd: boolean): number => Math.min(tile && lowEnd ? TILE_DPR_LOW_END : MAX_DPR, Math.max(1, dpr || 1));

/** Fast mode: the banner and a title's big picture come at 1280 on a TV (under half the pixels to fetch, decode and hand to the graphics chip) and never above
 *  1920 elsewhere; everything at twice its size at most, with no allowance for the lift */
export const FAST_TV_W = 1280;
export const FAST_W = 1920;
export const FAST_DPR = 2;

export function requestWidth(cssPx: number, dpr = 1, scale = 1, maxDpr = MAX_DPR): number {
  const need = Math.ceil(Math.max(1, cssPx) * Math.min(maxDpr, Math.max(1, dpr || 1)) * Math.max(1, scale));
  return IMAGE_WIDTHS.find((x) => x >= need) ?? IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1];
}

/**
 * How many device pixels a TV page really draws per CSS px. A web view says 2 or 4 on a 4K stick and still draws at 1920 x 1080, so TVs count
 * as 1. GeckoView (the Zidoo's app) draws at the density the app gave it (GeckoPage.kt cssDensity: 2 on 4K menus, 1 on 1080p ones): its
 * pictures were asked for at half the size they are shown at, so every poster was soft there (22 Dec 2026).
 */
export function tvDpr(ua = typeof navigator === 'undefined' ? '' : navigator.userAgent, dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio): number {
  return / Gecko\/.*evsiuCinemaTV/.test(ua) ? Math.min(2, dpr || 1) : 1;
}
/** the width a TV asks for: no allowance for the lift, never more than the screen has */
export const tvWidth = (css: number, dpr = tvDpr()): number => Math.min(1920 * dpr, requestWidth(css, dpr, 1));

/** Largest on-screen scale of an image inside this element: the focus engine's lift, or the Ken Burns drift. */
export function displayScale(el: Element | null): number {
  if (!el || typeof el.closest !== 'function') return 1;
  if (el.closest('.kenburns, .hero-art, .title-backdrop')) return 1.06;
  const card = el.closest('.fx, .card');
  if (!card) return 1;
  if (card.classList.contains('land-card')) return 1.08;
  if (card.classList.contains('poster-card') || card.classList.contains('top10-card')) return 1.1;
  return 1.08; // other focusable cards (episodes, people, genres) scale ≤ 1.08
}

/** root font size → how a `w` hint written for the 16 px rem of a 1080p screen scales on this one */
let remCache: number | undefined;
const remScale = () => {
  if (typeof document === 'undefined') return 1;
  // read once: a computed-style read per picture forces a style recalculation in the middle of a scroll
  if (remCache === undefined) {
    remCache = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
    window.addEventListener('resize', () => (remCache = undefined), { passive: true });
  }
  return remCache;
};

/**
 * Width to request for an <img> (round 9): its laid-out CSS width × DPR × the largest scale it is shown at, rounded up
 * to a proxy size class. Before layout (or when hidden) the `hint` (CSS px at a 16 px rem) scaled to this screen's rem,
 * and for full-bleed art without a hint the viewport width.
 */
export function measureWidth(img: HTMLElement | null, hint?: number): number {
  const r = img ? img.getBoundingClientRect() : null;
  // laid-out size, not the transformed one: the hover panel mounts mid-"grow" animation at ~0.5× scale, and a rect
  // measured then asked for an image half as wide as the box it ends up filling (the blurry hover card)
  const lw = img?.offsetWidth ?? 0;
  const lh = img?.offsetHeight ?? 0;
  let css = lw > 1 ? lw : r && r.width > 1 ? r.width : hint ? hint * remScale() : typeof window !== 'undefined' ? window.innerWidth : 1920;
  // a 16:9 backdrop cropped to cover a taller box (phone hero / title page) shows a slice of a wider image
  // (an upright phone's hero is a 2:3 poster, not a 16:9 backdrop: counted as one it was asked for at 3840, more than twice what is shown, 27 Dec 2026)
  if (r && r.width > 1 && img?.closest('.hero-art, .title-backdrop')) css = Math.max(css, (lh > 1 ? lh : r.height) * (img.closest('.hero-poster') ? 2 / 3 : 16 / 9));
  // TV layouts (Fire TV WebView reports a DPR of 2 on a 4K stick): decode at 1x, no lift allowance, never above 1920 —
  // a 3840 px backdrop per hero is what stalls a Fire Stick's decoder and GPU upload
  const tv = isTvLayout();
  const fast = fastMode();
  if (tv) return fast ? Math.min(FAST_TV_W, tvWidth(css)) : tvWidth(css);
  if (fast) return Math.min(FAST_W, requestWidth(css, window.devicePixelRatio, 1, FAST_DPR));
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as { deviceMemory?: number; hardwareConcurrency?: number };
  const lowEnd = (nav.deviceMemory ?? 8) <= 2 || (nav.hardwareConcurrency ?? 8) <= 4;
  const tile = !!img && !!img.closest?.('.card');
  // three dots to a pixel: the banner's slow drift (6 %) is not worth a size class. An iPhone's needed 1289 px with it, 1216 without, and asked for
  // 1600: more than half as much again to wait for, for nothing anyone can see (31 Dec 2026)
  return requestWidth(css, typeof window !== 'undefined' ? window.devicePixelRatio : 1, window.devicePixelRatio >= 2.5 && img?.closest?.('.hero-art') ? 1 : displayScale(img), dprFor(MAX_DPR, tile, lowEnd));
}

