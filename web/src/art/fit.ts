// Art fitting: what shape a loaded picture really is, so CSS (styles/art-fit.css) can letterbox a picture that does not belong in its slot
// instead of cropping it to a sliver (a 2:3 poster in a 16:9 hero, a 2.39:1 banner in a 2:3 tile) or stretching it. Pure (tests/unit/art-fit.test.ts).

export type ArtShape = 'portrait' | 'square' | 'land' | 'wide';

/** natural width / height -> shape: portrait < 0.85 <= square <= 1.2 < land <= 2.0 < wide (2.0 = between 16:9 and 2.39:1: 2.39:1 is wide) */
export function artShape(w: number, h: number): ArtShape | undefined {
  if (!(w > 0) || !(h > 0)) return undefined;
  const r = w / h;
  if (r < 0.85) return 'portrait';
  if (r <= 1.2) return 'square';
  if (r <= 2.0) return 'land';
  return 'wide';
}

/** the focal point a picture may carry (0..1 from the left / top), clamped; the default favours the upper middle so a head near the top edge is not cut off */
export const DEFAULT_FOCAL = { x: 0.5, y: 0.22 } as const;
export function focalOf(f?: { x: number; y: number } | null): { x: number; y: number } | undefined {
  if (!f || !Number.isFinite(f.x) || !Number.isFinite(f.y)) return undefined;
  return { x: Math.max(0, Math.min(1, f.x)), y: Math.max(0, Math.min(1, f.y)) };
}
export const focalPos = (f?: { x: number; y: number } | null): string | undefined => {
  const c = focalOf(f);
  return c ? `${Math.round(c.x * 100)}% ${Math.round(c.y * 100)}%` : undefined;
};

/** stamp a loaded <img> with its shape (data-ar) and its own URL (--art-src, the dimmed fill behind a letterboxed picture) */
export function stampFit(im: HTMLImageElement): void {
  const s = artShape(im.naturalWidth, im.naturalHeight);
  if (s) im.dataset.ar = s;
  else delete im.dataset.ar;
  const src = im.currentSrc || im.src;
  if (src && !src.startsWith('data:')) im.style.setProperty('--art-src', `url("${src.replace(/"/g, '%22')}")`);
  else im.style.removeProperty('--art-src');
}
