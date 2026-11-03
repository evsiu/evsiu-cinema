import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeRgba, contrastRatio, displayCap, fillFactor, groundCss, logoBackdrop, LOGO_OPTICAL, opticalSize, MIN_CONTRAST, relLuminance } from '../../shared/logo';

const lumOfHex = (h: string) => relLuminance(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16));
/** worst contrast of a logo luminance with either gradient stop, computed from the emitted hex colours */
const worst = (lum: number, g: { bg: string; bg2: string }) => Math.min(contrastRatio(lum, lumOfHex(g.bg)), contrastRatio(lum, lumOfHex(g.bg2)));

function rgba(pixels: Array<[number, number, number, number]>) {
  return Uint8ClampedArray.from(pixels.flat());
}
const fill = (n: number, p: [number, number, number, number]) => Array.from({ length: n }, () => p);

describe('logoBackdrop: representative logos', () => {
  // [name, colour of the mark, hue the sampler would report, expected tone]
  const table: Array<[string, [number, number, number], number | null, 'dark' | 'light']> = [
    ['white on transparent', [255, 255, 255], null, 'dark'],
    ['black on transparent', [0, 0, 0], null, 'light'],
    ['CNN-like red (#cc0000)', [204, 0, 0], 0, 'light'],
    ['dark blue (#0a2a6b)', [10, 42, 107], 220, 'light'],
    ['yellow (#ffd400)', [255, 212, 0], 50, 'dark'],
    ['mid grey (#808080)', [128, 128, 128], null, 'dark'],
    ['light grey (#c8c8c8)', [200, 200, 200], null, 'dark'],
    ['dark grey (#404040)', [64, 64, 64], null, 'light'],
    ['bright green (#00b050)', [0, 176, 80], 150, 'dark'],
    ['orange (#ff6600)', [255, 102, 0], 24, 'dark'],
  ];
  it.each(table)('%s: >= 3:1 against both gradient stops', (_n, rgb, hue, tone) => {
    const lum = relLuminance(...rgb);
    const g = logoBackdrop({ luminance: lum, hue });
    expect(g.tone).toBe(tone);
    expect(worst(lum, g)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(g.ratio).toBeCloseTo(worst(lum, g), 6); // the reported ratio is the real one
    expect(g.bg).toMatch(/^#[0-9a-f]{6}$/);
    expect(g.bg2).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('low alpha: a faint white mark still sits on dark (alpha only weights, it does not dim the colour)', () => {
    const px = [...fill(40, [255, 255, 255, 60]), ...fill(960, [0, 0, 0, 0])];
    const s = analyzeRgba(rgba(px as Array<[number, number, number, number]>), 40, 25);
    expect(s.luminance).toBeGreaterThan(0.95);
    expect(s.coverage).toBeCloseTo(0.04, 2);
    const g = logoBackdrop(s);
    expect(g.tone).toBe('dark');
    expect(worst(s.luminance!, g)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it('guarantees 3:1 for EVERY luminance, with and without a hue tint, on a fine sweep', () => {
    let min = Infinity;
    for (let i = 0; i <= 1000; i++) {
      const lum = i / 1000;
      for (const hue of [null, 0, 15, 45, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 359]) {
        const g = logoBackdrop({ luminance: lum, hue });
        const w = worst(lum, g);
        min = Math.min(min, w);
        expect(w).toBeGreaterThanOrEqual(MIN_CONTRAST);
      }
    }
    expect(min).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it('one palette family: tints are quantised and every ground is a dark or a light, low-chroma surface', () => {
    const grounds = new Set<string>();
    for (let h = 0; h < 360; h += 1) for (const lum of [0.02, 0.9]) grounds.add(logoBackdrop({ luminance: lum, hue: h }).bg);
    // 12 quantised hues x 2 tones (+ the neutral tint is not used for a hued logo)
    expect(grounds.size).toBeLessThanOrEqual(24);
    for (const lum of [0, 0.03, 0.1, 0.18, 0.4, 0.8, 1]) {
      for (const hue of [null, 0, 60, 120, 200, 300]) {
        const g = logoBackdrop({ luminance: lum, hue });
        for (const c of [g.bg, g.bg2]) {
          const [r, gg, b] = [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
          const chroma = (Math.max(r, gg, b) - Math.min(r, gg, b)) / 255;
          expect(chroma).toBeLessThan(0.16); // never garish
          const l = lumOfHex(c);
          expect(l < 0.03 || l > 0.6).toBe(true); // only the two anchor families, no mid-tone grounds
        }
      }
    }
  });

  it('is deterministic and tolerant of bad input', () => {
    expect(logoBackdrop({ luminance: 0.3, hue: 40 })).toEqual(logoBackdrop({ luminance: 0.3, hue: 40 }));
    expect(logoBackdrop({ luminance: 0.3, hue: 400 })).toEqual(logoBackdrop({ luminance: 0.3, hue: 40 }));
    expect(logoBackdrop({ luminance: 7, hue: null }).tone).toBe('dark'); // clamped to 1
    expect(logoBackdrop({ luminance: -2, hue: null }).tone).toBe('light'); // clamped to 0
    const none = logoBackdrop({ luminance: null, hue: 10 });
    expect(none.tone).toBe('dark'); // unmeasurable -> the guide's neutral dark surface
    expect(logoBackdrop({ luminance: NaN, hue: NaN })).toEqual(logoBackdrop({ luminance: null, hue: null }));
    expect(groundCss('#111111', '#000000')).toBe('linear-gradient(135deg, #111111, #000000)');
  });
});

describe('analyzeRgba', () => {
  it('white on transparent -> luminance ~1, neutral', () => {
    const s = analyzeRgba(rgba([...fill(20, [255, 255, 255, 255]), ...fill(80, [0, 0, 0, 0])]), 10, 10);
    expect(s.luminance).toBeCloseTo(1, 2);
    expect(s.hue).toBeNull();
    expect(s.coverage).toBeCloseTo(0.2, 2);
  });
  it('CNN-red -> luminance ~0.13 and hue ~0', () => {
    const s = analyzeRgba(rgba([...fill(30, [204, 0, 0, 255]), ...fill(70, [0, 0, 0, 0])]), 10, 10);
    expect(s.luminance).toBeCloseTo(relLuminance(204, 0, 0), 3);
    expect(s.hue === null ? NaN : Math.min(s.hue, 360 - s.hue)).toBeLessThan(2);
  });
  it('blue hue ~ 220 and the transparent pixels do not drag the colour to black', () => {
    const s = analyzeRgba(rgba([...fill(10, [10, 60, 200, 255]), ...fill(90, [0, 0, 0, 0])]), 10, 10);
    expect(s.hue!).toBeGreaterThan(210);
    expect(s.hue!).toBeLessThan(230);
    expect(s.luminance!).toBeCloseTo(relLuminance(10, 60, 200), 3);
  });
  it('an empty / fully transparent image has nothing to measure', () => {
    expect(analyzeRgba(rgba(fill(100, [0, 0, 0, 0])), 10, 10)).toMatchObject({ luminance: null, hue: null, coverage: 0 });
    expect(analyzeRgba(new Uint8ClampedArray(0), 0, 0).luminance).toBeNull();
  });
});

describe('the size cap: a raster is never shown above natural pixels / DPR', () => {
  it('caps by DPR and ignores unknown sizes', () => {
    expect(displayCap(960, 458, 1)).toEqual({ maxW: 960, maxH: 458 });
    expect(displayCap(960, 458, 2)).toEqual({ maxW: 480, maxH: 229 });
    expect(displayCap(512, 239, 3)).toEqual({ maxW: 170, maxH: 79 });
    expect(displayCap(512, 239, 0.5)).toEqual({ maxW: 512, maxH: 239 }); // DPR below 1 is treated as 1
    expect(displayCap(512, 239, NaN)).toEqual({ maxW: 512, maxH: 239 });
    expect(displayCap(undefined, 100, 1)).toBeNull();
    expect(displayCap(0, 0, 1)).toBeNull();
  });
  it('a contained image inside the capped box never exceeds natural/DPR on either axis', () => {
    for (const [nw, nh] of [[960, 458], [100, 100], [64, 300], [2000, 90]] as const) {
      for (const dpr of [1, 1.5, 2, 3]) {
        for (const [boxW, boxH] of [[400, 225], [200, 200], [1000, 600]] as const) {
          const cap = displayCap(nw, nh, dpr)!;
          const bw = Math.min(boxW, cap.maxW), bh = Math.min(boxH, cap.maxH); // the capped CSS box
          const scale = Math.min(bw / nw, bh / nh); // object-fit: contain
          expect(scale * dpr).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });
});

describe('channel-logo.css stays inside what Chromium 85 on Fire TV can do', () => {
  const css = readFileSync(new URL('../../web/src/styles/channel-logo.css', import.meta.url), 'utf8');
  const code = css.replace(/\/\*[\s\S]*?\*\//g, ''); // comments may name the banned features
  it('sizes the box from the optical size (--lw / --lh, percentages of the tile) and contains the picture', () => {
    expect(code).toMatch(/width:\s*var\(--lw/);
    expect(code).toMatch(/height:\s*var\(--lh/);
    expect(code).not.toMatch(/max-width|max-height/); // no natural-pixel cap any more: the server serves every logo at >= 256 px
    expect(code).toMatch(/object-fit:\s*contain/);
    expect(code).not.toMatch(/object-fit:\s*(cover|fill)/);
  });
  it('uses none of aspect-ratio, :has, :is, :where, container queries, dvh', () => {
    for (const bad of [/aspect-ratio/, /:has\(/, /:is\(/, /:where\(/, /@container/, /container-type/, /dvh/]) expect(code).not.toMatch(bad);
  });
  it('animates nothing but transform / opacity (here: nothing)', () => {
    expect(code).not.toMatch(/transition|animation/);
  });
  it('the component never uses Array.prototype.at', () => {
    const tsx = readFileSync(new URL('../../web/src/components/ChannelLogo.tsx', import.meta.url), 'utf8');
    expect(tsx).not.toMatch(/\.at\(/);
  });
});

describe('optical size: every mark gets one visual weight', () => {
  const B = 1.5; // a guide tile is 3:2
  const area = (r: number, fill?: number) => { const o = opticalSize(r, B, fill); return o.w * o.h; };
  it('a mark is sized by AREA at its own aspect: squares are taller, wordmarks wider, same area', () => {
    for (const r of [0.7, 1, 1.5, 2.5, 4]) expect(area(r)).toBeCloseTo(LOGO_OPTICAL.area, 3);
    expect(opticalSize(1, B).h).toBeGreaterThan(opticalSize(4, B).h);
    expect(opticalSize(4, B).w).toBeGreaterThan(opticalSize(1, B).w);
  });
  it('the displayed aspect (w*B / h) equals the mark aspect, whatever the tile', () => {
    for (const b of [1.5, 1.6, 16 / 9]) for (const r of [0.6, 1, 2, 5]) { const o = opticalSize(r, b); expect((o.w * b) / o.h).toBeCloseTo(r, 6); }
  });
  it('is bounded to 88% of the width and 72% of the height, aspect kept', () => {
    for (const r of [0.2, 0.4, 8, 12]) for (const b of [1.5, 16 / 9]) {
      const o = opticalSize(r, b);
      expect(o.w).toBeLessThanOrEqual(LOGO_OPTICAL.maxW + 1e-9);
      expect(o.h).toBeLessThanOrEqual(LOGO_OPTICAL.maxH + 1e-9);
      expect((o.w * b) / o.h).toBeCloseTo(r, 6);
    }
    expect(opticalSize(12, B).w).toBeCloseTo(0.88, 6); // an extreme wordmark is capped, so it weighs less than the rest
  });
  it('a solid plate is shown a little smaller than thin lettering of the same box; unknown fill changes nothing', () => {
    expect(fillFactor(undefined)).toBe(1);
    expect(fillFactor(NaN)).toBe(1);
    expect(fillFactor(1)).toBeCloseTo(0.78, 2);
    expect(fillFactor(0.05)).toBe(1.3);
    expect(area(2, 0.95)).toBeLessThan(area(2));
    expect(area(2, 0.3)).toBeGreaterThan(area(2));
  });
  it('junk input falls back to a sane default instead of NaN', () => {
    for (const o of [opticalSize(undefined, 1.5), opticalSize(NaN, 0), opticalSize(-3, -1)]) { expect(Number.isFinite(o.w)).toBe(true); expect(o.w).toBeGreaterThan(0); expect(o.h).toBeGreaterThan(0); }
  });
});
