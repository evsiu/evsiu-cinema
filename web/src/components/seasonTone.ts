// Text on art with no box: how dark the tile's bottom scrim has to be so the white label stays readable on THIS art.
// The tile's text sits on the lower two thirds of the picture; the scrim there is `rgba(scrim, alpha)` eased in from above.
// This module finds the smallest alpha that still gives the label >= TARGET:1 on its own against the BRIGHTEST pixels it can land on
// (the 97th percentile of the zone: a flake of snow, a moon, a white wall), so a dark scene keeps its colours and a white one gets dark
// enough, whatever the art is. Pure maths on RGBA pixels: the browser feeds it a 128x72 canvas read (useSceneTone), the unit test feeds it a
// rasterised SVG for every theme (tests/unit/season-tile-text.test.ts).

/** the ratio the scrim ALONE is solved for (3:1 is AA for large text); the label's shadow stack adds the rest: the lab measured the pair at >= 7.5:1 (p5 of glyph pixels) on every tile, 4.5:1 is the gate */
export const TARGET = 3.4;
/** a scrim that is safe on ANY art (white included): used until the picture has been read, and when it cannot be */
export const SAFE_ALPHA = 0.5;
export const MIN_ALPHA = 0.34;
export const MAX_ALPHA = 0.9;
/** the label's zone, as fractions of the tile: from here to the bottom edge, inside the side margins */
/** the probe canvas, and the percentile of the zone's brightness the label is made to beat */
export const PROBE = { w: 128, h: 72, pct: 0.97 } as const;
export const ZONE = { top: 0.3, left: 0.06, right: 0.94 } as const;

const lin = (c: number): number => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
export const luminance = (r: number, g: number, b: number): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export const contrast = (l1: number, l2: number): number => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

export type RGB = [number, number, number];
export interface Tone {
  /** scrim opacity at the bottom of the tile, MIN_ALPHA..MAX_ALPHA */
  alpha: number;
  /** the zone's brightest-3% pixel (what the label has to beat) */
  hi: RGB;
  /** the zone's mean colour, darkened: a tinted scrim that keeps the art's hue instead of a grey cast */
  tint: RGB;
  /** the contrast white text has on `hi` once the scrim is on (>= TARGET unless even MAX_ALPHA could not get there) */
  ratio: number;
}

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** the smallest alpha at which white text beats `target` on `px` under a scrim of colour `scrim` */
export function solveAlpha(px: RGB, scrim: RGB = [0, 0, 0], target = TARGET): { alpha: number; ratio: number } {
  let ratio = 0;
  for (let a = MIN_ALPHA; a <= MAX_ALPHA + 1e-9; a += 0.01) {
    const m = mix(px, scrim, a);
    ratio = contrast(1, luminance(m[0], m[1], m[2]));
    if (ratio >= target) return { alpha: Math.round(a * 100) / 100, ratio };
  }
  return { alpha: MAX_ALPHA, ratio };
}

/** read a tile's tone from RGBA pixels of the whole picture (w x h, row-major) */
export function toneFromPixels(data: ArrayLike<number>, w: number, h: number): Tone {
  const y0 = Math.floor(h * ZONE.top);
  const x0 = Math.floor(w * ZONE.left);
  const x1 = Math.ceil(w * ZONE.right);
  const px: { l: number; c: RGB }[] = [];
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let y = y0; y < h; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      const c: RGB = [data[i]!, data[i + 1]!, data[i + 2]!];
      px.push({ l: luminance(c[0], c[1], c[2]), c });
      sr += c[0];
      sg += c[1];
      sb += c[2];
    }
  }
  px.sort((a, b) => a.l - b.l);
  const hi = px[Math.min(px.length - 1, Math.floor(px.length * PROBE.pct))]!.c;
  const n = Math.max(1, px.length);
  const tint = mix([sr / n, sg / n, sb / n], [0, 0, 0], 0.78);
  const { alpha, ratio } = solveAlpha(hi);
  return { alpha, hi, tint, ratio };
}

/** a tone read from a picture that is not there yet / cannot be read: the scrim that is safe on anything */
export const SAFE_TONE: Pick<Tone, 'alpha'> = { alpha: SAFE_ALPHA };

const cache = new Map<string, Promise<Tone | null>>();

/**
 * Read the tone of a rendered <svg> (the tile's scene): serialise it, draw it at 128x72 on a canvas, read the pixels.
 * Cached by `key` (the theme): twenty tiles of one scene cost one read. Resolves null where canvas / SVG-as-image is not available.
 */
export function readSceneTone(svg: SVGSVGElement, key: string): Promise<Tone | null> {
  const hit = cache.get(key);
  if (hit) return hit;
  const p = new Promise<Tone | null>((resolve) => {
    try {
      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(PROBE.w));
      clone.setAttribute('height', String(PROBE.h));
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
      const img = new Image();
      img.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = PROBE.w;
          cv.height = PROBE.h;
          const ctx = cv.getContext('2d');
          if (!ctx) return resolve(null);
          ctx.drawImage(img, 0, 0, PROBE.w, PROBE.h);
          resolve(toneFromPixels(ctx.getImageData(0, 0, PROBE.w, PROBE.h).data, PROBE.w, PROBE.h));
        } catch {
          resolve(null); // tainted / unreadable: keep the safe scrim
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    } catch {
      resolve(null);
    }
  });
  cache.set(key, p);
  return p;
}

/** the CSS custom properties the tile's scrim reads */
export function toneVars(t: Pick<Tone, 'alpha'> & Partial<Pick<Tone, 'tint'>>): Record<string, string> {
  const v: Record<string, string> = { '--st-a': String(t.alpha) };
  if (t.tint) v['--st-rgb'] = t.tint.map((n) => Math.round(n)).join(',');
  return v;
}
