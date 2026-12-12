// Loader colours that pick up the title art without disappearing into it.
// Pure: sample a tiny RGBA grid (24x24 drawn from the art) -> dominant hue + average brightness -> a 4-colour palette
// that is the art's own hue family pushed lighter (on dark art) or darker (on light art) than the backdrop, then nudged
// until the main colour clears 3:1 contrast against the art's average colour. Greyscale art gets a cool blue tint.
import type { ImageRef, TitleSummary } from '../../../shared/types';

/**
 * The ONE picture a title's colour comes from, on every page and device: its backdrop (the poster only when it has none). Posters and
 * backdrops of the same title disagree on hue for about 1 title in 4 (12 Dec audit), so reading the poster on a phone hero and the
 * backdrop on the title page gave one title two colours.
 */
export const titleColourArt = (t: Pick<TitleSummary, 'backdrop' | 'poster'> | null | undefined): ImageRef | undefined => t?.backdrop ?? t?.poster;

export interface ArtAnalysis {
  /** dominant hue, degrees 0..360 (weighted average inside the strongest 30-degree family) */
  hue: number;
  /** too little colour to have a hue (black and white, noir, snow) */
  gray: boolean;
  /** average relative luminance 0..1 */
  avgL: number;
  /** average colour as #rrggbb */
  avgHex: string;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const hex2 = (v: number) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0');

export function hsl(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100;
  const ll = clamp(l, 0, 100) / 100;
  const a = ss * Math.min(ll, 1 - ll);
  const f = (n: number) => {
    const k = (n + hh / 30) % 12;
    return ll - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return `#${hex2(f(0))}${hex2(f(8))}${hex2(f(4))}`;
}

export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const hueDist = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * THE title colour rule (12 Dec 2026, checked on 3,542 real posters/backdrops + 1,951 logos from the live library):
 * - hue: the strongest 30-degree family of the saturated pixels (saturated, contrasty pixels vote harder, so a little skin or haze
 *   doesn't outvote the picture's colour), then the weighted average hue INSIDE that family (no more 15-degree rounding: pure red
 *   used to come out orange-red)
 * - grey (no hue): only when the picture really has no colour: little colour overall AND no vivid accent. A muted colour grade (Heat's
 *   steel blue, Avatar's teal) has a hue; a small vivid accent on black and white (Alien's green egg) has one too.
 * @param rgba flat RGBA bytes (any length that is a multiple of 4)
 */
export function analyseRgba(rgba: ArrayLike<number>): ArtAnalysis {
  const bins = new Array<number>(12).fill(0);
  const voters: number[] = []; // hue, weight pairs
  let sumR = 0, sumG = 0, sumB = 0, n = 0, chroma = 0, vivid = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if ((rgba[i + 3] ?? 255) < 16) continue; // transparent pixel: not art
    const r = rgba[i]! / 255, g = rgba[i + 1]! / 255, b = rgba[i + 2]! / 255;
    sumR += r; sumG += g; sumB += b; n++;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
    chroma += d;
    if (d > 0.25) vivid++;
    if (d > 0.08) {
      let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      const w = (d / (1 - Math.abs(2 * l - 1) + 1e-6)) * d; // saturated, contrasty pixels vote harder
      bins[Math.floor(h / 30) % 12]! += w;
      voters.push(h, w);
    }
  }
  if (!n) return { hue: 210, gray: true, avgL: 0.1, avgHex: '#000000' };
  const avgHex = `#${hex2(sumR / n)}${hex2(sumG / n)}${hex2(sumB / n)}`;
  let best = 0;
  for (let k = 1; k < 12; k++) if (bins[k]! > bins[best]!) best = k;
  const total = bins.reduce((a, b) => a + b, 0);
  const centre = best * 30 + 15;
  let x = 0, y = 0;
  for (let k = 0; k < voters.length; k += 2) {
    const h = voters[k]!, w = voters[k + 1]!;
    if (hueDist(h, centre) > 30) continue;
    x += Math.cos((h * Math.PI) / 180) * w;
    y += Math.sin((h * Math.PI) / 180) * w;
  }
  const hue = x || y ? ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 : centre;
  const gray = chroma / n < 0.055 && total < n * 0.01 && vivid < n * 0.025;
  return { hue, gray, avgL: luminance(avgHex), avgHex };
}

/** push `lightness` away from the backdrop until `colour` reaches `min` contrast, or the range ends */
function lift(h: number, s: number, l: number, bg: string, min: number): string {
  const dark = luminance(bg) < 0.3;
  let ll = l;
  let c = hsl(h, s, ll);
  for (let i = 0; i < 20 && contrast(c, bg) < min; i++) {
    ll += dark ? 3 : -3;
    c = hsl(h, s, ll);
  }
  return c;
}

/** four loader colours: [main, second, third, highlight]. The first is checked against the art (>= 3:1 whenever the range allows). */
export function loaderPalette(a: ArtAnalysis, min = 3): string[] {
  const dark = a.avgL < 0.3;
  const base = dark ? 78 : a.avgL > 0.6 ? 30 : a.avgL < 0.45 ? 74 : 34;
  const s = a.gray ? 40 : 78; // no hue of its own: a cool tint, so it never reads as a grey smear
  const h = a.gray ? 210 : a.hue;
  return [
    lift(h, s, base, a.avgHex, min),
    lift(h + 25, s, base + (dark ? 6 : -4), a.avgHex, min),
    lift(h - 25, s, base + (dark ? -4 : 4), a.avgHex, min),
    lift(h, Math.max(12, s - 20), base + (dark ? 12 : -8), a.avgHex, min),
  ];
}


/**
 * What sits right behind a loader drawn over a paused frame: the patch under it (the centre of the picture), as the screen shows it
 * (the frame's own dim and the soft scrim behind the loader already applied). `hi` is the 90th-percentile luminance of that patch as a
 * grey: the bright end of what the bubbles can land on, not the average, so a bright window in a dark room still counts.
 */
export interface Behind {
  /** grey (#rrggbb) at the patch's 90th-percentile luminance */
  hi: string;
  /** the patch's colour analysis (hue for frames whose title art has none) */
  tone: ArtAnalysis;
}

/** the centre patch of a w x h RGBA sample, times `dim` (0..1, the frame dim and scrim together) */
export function behindOf(rgba: ArrayLike<number>, w: number, h: number, dim = 1, frac = 0.34): Behind {
  const x0 = Math.floor((w * (1 - frac)) / 2), x1 = Math.ceil((w * (1 + frac)) / 2);
  const y0 = Math.floor((h * (1 - frac)) / 2), y1 = Math.ceil((h * (1 + frac)) / 2);
  const patch: number[] = [];
  const lums: number[] = [];
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      const r = (rgba[i] ?? 0) * dim, g = (rgba[i + 1] ?? 0) * dim, b = (rgba[i + 2] ?? 0) * dim;
      patch.push(r, g, b, 255);
      lums.push(luminance(`#${hex2(r / 255)}${hex2(g / 255)}${hex2(b / 255)}`));
    }
  lums.sort((a, b) => a - b);
  const p90 = lums.length ? lums[Math.min(lums.length - 1, Math.floor(lums.length * 0.9))]! : 0;
  return { hi: greyOf(p90), tone: analyseRgba(patch) };
}

/** the sRGB grey whose relative luminance is `l` */
export function greyOf(l: number): string {
  const v = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  const h = hex2(v);
  return `#${h}${h}${h}`;
}

/**
 * The player's loader colours. Hue: the title's own colour (its art, the same family the Preparing screen used), else the frame's, else a
 * cool tint. Lightness: pushed until the main colour clears `min` contrast against the BRIGHT end of what is really behind the bubbles
 * (Behind.hi), so they stay visible on any frame. No frame (a first start on black): checked against black.
 */
export type LoaderTone = 'vivid' | 'soft' | 'white';
export function contentPalette(art: ArtAnalysis | null, behind: Behind | null, min = 3, tone: LoaderTone = 'vivid'): string[] {
  const hueSrc = art && !art.gray ? art : behind && !behind.tone.gray ? behind.tone : (art ?? behind?.tone ?? null);
  const bg = behind ? behind.hi : '#000000';
  const a: ArtAnalysis = { hue: hueSrc?.hue ?? 210, gray: hueSrc?.gray ?? true, avgL: luminance(bg), avgHex: bg };
  if (tone === 'soft') return loaderPalette(a, min);
  const dark = a.avgL < 0.3;
  if (tone === 'white') return [lift(a.hue, 10, dark ? 94 : 12, bg, min), lift(a.hue, 6, dark ? 88 : 18, bg, min), lift(a.hue, 14, dark ? 82 : 22, bg, min), dark ? '#ffffff' : '#0b0b0d'];
  // vivid: the strongest colour of the title's hue that still clears `min`: start at a saturated mid lightness and lift only as far as needed
  const s = a.gray ? 45 : 94;
  const base = dark ? 56 : 42;
  return [
    lift(a.hue, s, base, bg, min),
    lift(a.hue + 22, s, base + (dark ? 6 : -4), bg, min),
    lift(a.hue - 22, s, base + (dark ? 2 : -2), bg, min),
    lift(a.hue, Math.max(20, s - 30), base + (dark ? 26 : -14), bg, min),
  ];
}

/**
 * A title colour that has to read as a mark (a progress fill): the title's hue, as vivid as it can be while about as bright as the
 * app's default fill (#64d2ff, 12:1 on black; this is 11:1, so a blue still looks blue, not lavender): a blue or violet title is no longer
 * a dim bar. Cached per degree.
 */
const fills = new Map<number, string>();
export function hueFill(hue: number): string {
  const h = Math.round(((hue % 360) + 360) % 360);
  let c = fills.get(h);
  if (!c) fills.set(h, (c = lift(h, 90, 62, '#000000', 11)));
  return c;
}
