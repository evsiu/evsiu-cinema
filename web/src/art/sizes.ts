// Round 9: which width to ask the image proxy for (pure; tests/unit/r9-image-sizes.test.ts).
//
// Requested width ≥ rendered CSS px × devicePixelRatio × the largest scale the image is ever shown at (a focused
// poster grows to 1.10, a focused tile to 1.08, a Ken Burns backdrop to 1.06), rounded UP to one of the proxy's size
// classes (server/src/images.ts IMAGE_WIDTHS — the proxy renders only these). A 3440 px wide backdrop therefore asks for
// 3840, which the proxy serves from TMDB's original; a 302 px poster on a 3440×1440 screen asks for 480 instead of the
// old fixed 220 → 240 that was visibly soft there.

export const IMAGE_WIDTHS = [96, 160, 240, 320, 384, 480, 640, 800, 960, 1280, 1600, 1920, 2560, 3200, 3840] as const;

/** DPR is used as reported up to 3 (phones); beyond that the eye can't tell and the bytes add up */
export const MAX_DPR = 3;

export function requestWidth(cssPx: number, dpr = 1, scale = 1): number {
  const need = Math.ceil(Math.max(1, cssPx) * Math.min(MAX_DPR, Math.max(1, dpr || 1)) * Math.max(1, scale));
  return IMAGE_WIDTHS.find((x) => x >= need) ?? IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1];
}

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
