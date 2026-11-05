// Loader colours that pick up the title art without disappearing into it.
// Pure: sample a tiny RGBA grid (24x24 drawn from the art) -> dominant hue + average brightness -> a 4-colour palette
// that is the art's own hue family pushed lighter (on dark art) or darker (on light art) than the backdrop, then nudged
// until the main colour clears 3:1 contrast against the art's average colour. Greyscale art gets a cool blue tint.
export interface ArtAnalysis {
  /** dominant hue, degrees 0..360 (centre of the strongest 30-degree bin) */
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

/** @param rgba flat RGBA bytes (any length that is a multiple of 4) */
export function analyseRgba(rgba: ArrayLike<number>): ArtAnalysis {
  const bins = new Array<number>(12).fill(0);
  let sumR = 0, sumG = 0, sumB = 0, n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if ((rgba[i + 3] ?? 255) < 16) continue; // transparent pixel: not art
    const r = rgba[i]! / 255, g = rgba[i + 1]! / 255, b = rgba[i + 2]! / 255;
    sumR += r; sumG += g; sumB += b; n++;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
    if (d > 0.08) {
      let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      const s = d / (1 - Math.abs(2 * l - 1) + 1e-6);
      bins[Math.floor(h / 30) % 12]! += s * d; // saturated, contrasty pixels vote harder
    }
  }
  if (!n) return { hue: 210, gray: true, avgL: 0.1, avgHex: '#000000' };
  const avgHex = `#${hex2(sumR / n)}${hex2(sumG / n)}${hex2(sumB / n)}`;
  let best = 0;
  for (let k = 1; k < 12; k++) if (bins[k]! > bins[best]!) best = k;
  const total = bins.reduce((a, b) => a + b, 0);
  return { hue: best * 30 + 15, gray: total < n * 0.02, avgL: luminance(avgHex), avgHex };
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

/** the neutral palette used when there is no art yet */
export const DEFAULT_PALETTE = ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'];
