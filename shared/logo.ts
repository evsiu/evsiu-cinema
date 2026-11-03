// Channel-logo colour + size rules, shared by the BFF (which measures each logo once, when it is cached) and the SPA
// (which only applies the result). Pure: no DOM, no sharp, no I/O, so every rule is unit-tested (tests/unit/logo-*.test.ts).
//
// Why a ground is computed at all: a live guide is ~1500 channels whose marks are white-on-nothing, black-on-nothing,
// brand red, navy, yellow ... A single tile colour hides half of them. So each logo is measured once (average
// luminance of its opaque pixels + a muted dominant hue) and `logoBackdrop` picks a ground that is guaranteed to
// contrast with it by at least 3:1 (WCAG 2.x non-text threshold) from ONE palette family: dark neutral surfaces for
// light marks, light neutral surfaces for dark marks, each with a faint tint of the brand hue so the guide stays coherent.

/** WCAG 2.x minimum contrast for graphical objects */
export const MIN_CONTRAST = 3;

export interface LogoStats {
  /** WCAG relative luminance (0..1) of the logo's typical colour (alpha-weighted, in linear light); null when it has no visible pixels */
  luminance: number | null;
  /** dominant hue in degrees (0..359); null for a neutral (white / black / grey) mark */
  hue: number | null;
  /** share of pixels that are visibly opaque (0..1): ~1 = the logo brings its own plate, small = a mark on transparency */
  coverage: number;
}

export interface LogoGround {
  /** the two stops of the tile's 135deg gradient, as #rrggbb */
  bg: string;
  bg2: string;
  tone: 'dark' | 'light';
  /** contrast between the logo's typical colour and the WORSE of the two stops */
  ratio: number;
}

/** what the BFF attaches to a channel: the logo's real pixel size and its ground (all plain fields) */
export interface LogoFields {
  logoW?: number;
  logoH?: number;
  logoBg?: string;
  logoBg2?: string;
  /** share of the trimmed logo's box that is visible ink (0..1), see fillFactor */
  logoFill?: number;
}

// ---------- colour maths ----------
const lin = (c8: number) => {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** WCAG relative luminance of an sRGB colour (0..255 channels) */
export function relLuminance(r: number, g: number, b: number): number {
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two relative luminances (order does not matter) */
export function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

const hex = (rgb: [number, number, number]) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

// ---------- measuring a logo ----------
/** alpha below this (of 255) is not part of the mark (anti-aliasing fringe, stray pixels) */
const ALPHA_MIN = 32;
/** mean chroma (0..1) below which a mark counts as neutral: white / black / grey have no hue worth tinting with */
const NEUTRAL_CHROMA = 0.12;

/**
 * Luminance, hue and coverage of decoded RGBA pixels (sRGB, 4 bytes per pixel). Pixels are weighted by their alpha,
 * so a faint halo counts less than the mark itself; luminance is averaged in linear light (what the eye integrates).
 */
export function analyzeRgba(data: ArrayLike<number>, width: number, height: number): LogoStats {
  const n = Math.min(width * height, Math.floor(data.length / 4));
  let wSum = 0, lr = 0, lg = 0, lb = 0, vis = 0, chromaSum = 0, hx = 0, hy = 0;
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3]!;
    if (a < ALPHA_MIN) continue;
    vis++;
    const w = a / 255;
    const r = data[i * 4]!, g = data[i * 4 + 1]!, b = data[i * 4 + 2]!;
    wSum += w;
    lr += lin(r) * w;
    lg += lin(g) * w;
    lb += lin(b) * w;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const chroma = (mx - mn) / 255;
    chromaSum += chroma * w;
    if (chroma > 0) {
      const h = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
      const rad = (h * Math.PI) / 3;
      hx += Math.cos(rad) * chroma * w;
      hy += Math.sin(rad) * chroma * w;
    }
  }
  const coverage = n ? vis / n : 0;
  // fewer than ~0.2% visible pixels: nothing to measure (an empty or all-transparent image)
  if (!wSum || coverage < 0.002) return { luminance: null, hue: null, coverage };
  const luminance = 0.2126 * (lr / wSum) + 0.7152 * (lg / wSum) + 0.0722 * (lb / wSum);
  const neutral = chromaSum / wSum < NEUTRAL_CHROMA || (Math.abs(hx) < 1e-9 && Math.abs(hy) < 1e-9);
  const hue = neutral ? null : (((Math.atan2(hy, hx) * 180) / Math.PI) % 360 + 360) % 360;
  return { luminance, hue, coverage };
}

// ---------- the ground ----------
/** one palette family: hue is quantised to 30-degree steps so a guide of 1500 logos uses at most 12 tints (+ the neutral one) */
const HUE_STEP = 30;
const NEUTRAL_HUE = 220;

/** [top, bottom] stops as HSL lightness; saturation is kept almost neutral (5%): charcoal or soft grey with at most a whisper of the brand hue, so a red logo never sits on brown or pink */
const DARK_STOPS = { l1: 0.14, l2: 0.08, s: 0.05 } as const;
const LIGHT_STOPS = { l1: 0.95, l2: 0.88, s: 0.05 } as const;

function stops(tone: 'dark' | 'light', hue: number, tint: number): { bg: [number, number, number]; bg2: [number, number, number] } {
  const p = tone === 'dark' ? DARK_STOPS : LIGHT_STOPS;
  return { bg: hslToRgb(hue, p.s * tint, p.l1), bg2: hslToRgb(hue, p.s * tint, p.l2) };
}

/** contrast of a logo luminance with the worse stop of a ground */
function groundRatio(lum: number, g: { bg: [number, number, number]; bg2: [number, number, number] }): number {
  return Math.min(contrastRatio(lum, relLuminance(...g.bg)), contrastRatio(lum, relLuminance(...g.bg2)));
}

/** preferred ratio: a ground that clears this is used as is; below it the other tone is tried */
const COMFORT = 3.5;

/**
 * The tile ground for a logo. Deterministic and pure.
 *  - dark neutral-tinted surface for light marks, light neutral-tinted surface for dark marks;
 *  - white-on-transparent therefore sits on dark, black-on-transparent on light; a mid-tone mark gets whichever of the
 *    two contrasts more (never below 3:1: the two anchor surfaces cross at about 3.3:1);
 *  - the brand hue (quantised) tints the surface at low chroma; if a tint ever cost the 3:1 guarantee it is dropped for the neutral one;
 *  - an unmeasurable logo (luminance null) gets the dark neutral ground the rest of the guide uses.
 */
export function logoBackdrop(input: { luminance: number | null; hue: number | null }): LogoGround {
  const lum = input.luminance === null || !Number.isFinite(input.luminance) ? null : Math.min(1, Math.max(0, input.luminance));
  const hue = input.hue === null || !Number.isFinite(input.hue) ? null : (Math.round((((input.hue % 360) + 360) % 360) / HUE_STEP) * HUE_STEP) % 360;
  const tint = hue === null ? 0.55 : 1;
  const h = hue ?? NEUTRAL_HUE;
  if (lum === null) {
    const s = stops('dark', NEUTRAL_HUE, 0.55);
    return { bg: hex(s.bg), bg2: hex(s.bg2), tone: 'dark', ratio: NaN };
  }
  const build = (tone: 'dark' | 'light') => {
    let g = stops(tone, h, tint);
    if (groundRatio(lum, g) < MIN_CONTRAST) g = stops(tone, NEUTRAL_HUE, 0.55); // the tint cost the guarantee: neutral
    return { tone, g, ratio: groundRatio(lum, g) };
  };
  const dark = build('dark');
  const light = build('light');
  const pick = dark.ratio >= COMFORT ? dark : light.ratio >= COMFORT ? light : dark.ratio >= light.ratio ? dark : light;
  return { bg: hex(pick.g.bg), bg2: hex(pick.g.bg2), tone: pick.tone, ratio: pick.ratio };
}

/** the ground as a CSS background */
export const groundCss = (bg: string, bg2: string) => `linear-gradient(135deg, ${bg}, ${bg2})`;

// ---------- never upscale ----------
/**
 * Largest CSS size a raster may be shown at: its natural pixel size divided by the device pixel ratio, so one image pixel
 * is never stretched over more than one device pixel. null when the natural size is unknown.
 */
export function displayCap(naturalW: number | undefined, naturalH: number | undefined, dpr: number): { maxW: number; maxH: number } | null {
  if (!naturalW || !naturalH || !(naturalW > 0) || !(naturalH > 0)) return null;
  const d = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
  return { maxW: Math.max(1, Math.floor(naturalW / d)), maxH: Math.max(1, Math.floor(naturalH / d)) };
}

// ---------- optical size ----------
/**
 * One shared visual weight for every channel mark. The tile is fixed; a mark is sized by a target AREA (a fraction of the
 * tile) at its own aspect ratio, so a square or tall mark gets taller and a long wordmark does not dominate:
 *   w = sqrt(A * r / B), h = sqrt(A * B / r)   (fractions of the tile's width / height; r = mark aspect, B = tile aspect)
 * then both are scaled down together (aspect kept) until w <= maxW and h <= maxH.
 */
export const LOGO_OPTICAL = { area: 0.22, maxW: 0.88, maxH: 0.72 } as const;

/** a solid plate (fill ~1) weighs more than thin lettering (fill ~0.3) of the same box: scale the target area by sqrt(0.55 / fill), within 0.78 .. 1.3 (1 when the fill is unknown) */
export function fillFactor(fill: number | undefined): number {
  if (fill === undefined || !(fill > 0) || !Number.isFinite(fill)) return 1;
  return Math.min(1.3, Math.max(0.78, Math.sqrt(0.55 / Math.min(1, fill))));
}

export function opticalSize(markAspect: number | undefined, boxAspect: number, fill?: number, o: { area: number; maxW: number; maxH: number } = LOGO_OPTICAL): { w: number; h: number } {
  const r = markAspect && markAspect > 0 && Number.isFinite(markAspect) ? Math.min(12, Math.max(1 / 12, markAspect)) : 2.2;
  const B = boxAspect > 0 && Number.isFinite(boxAspect) ? boxAspect : 1.5;
  const A = o.area * fillFactor(fill);
  let w = Math.sqrt((A * r) / B);
  let h = Math.sqrt((A * B) / r);
  const k = Math.min(1, o.maxW / w, o.maxH / h);
  w *= k;
  h *= k;
  return { w, h };
}
