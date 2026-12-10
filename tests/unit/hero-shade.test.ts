import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { lumas, quantile, shadeForLuma, SHADE_MIN, sourceRect } from '../../web/src/art/heroShade';

describe('hero text shade follows the picture', () => {
  it('dark art keeps nearly all of its picture, a white sky gets the full shade', () => {
    expect(shadeForLuma(0.1)).toBe(SHADE_MIN);
    expect(shadeForLuma(0.5)).toBeGreaterThan(SHADE_MIN);
    expect(shadeForLuma(0.5)).toBeLessThan(1);
    expect(shadeForLuma(1)).toBe(1);
    expect(shadeForLuma(NaN)).toBeGreaterThan(0.5);
    for (let p = 0; p < 1; p += 0.05) expect(shadeForLuma(p + 0.05)).toBeGreaterThanOrEqual(shadeForLuma(p));
  });
  it('reads luma per pixel and skips transparent ones', () => {
    const l = lumas([255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 0]);
    expect(l.length).toBe(2);
    expect(l[0]).toBeCloseTo(1, 6);
    expect(l[1]).toBe(0);
    expect(quantile([0, 0.2, 0.9, 1], 0.85)).toBe(1);
  });
  it('maps the copy box into the picture through object-fit cover and the focal point', () => {
    // a 16:9 picture in a 16:10 box: cover crops the sides, centred
    const r = sourceRect({ w: 1920, h: 1080 }, { w: 1600, h: 1000 }, 'cover', [0.5, 0.5], { x: 0, y: 500, w: 800, h: 500 })!;
    expect(Math.round(r.y)).toBe(540);
    expect(Math.round(r.h)).toBe(540);
    expect(Math.round(r.x)).toBe(Math.round((1920 - 1600 * 1.08) / 2));
    expect(sourceRect({ w: 100, h: 100 }, { w: 100, h: 100 }, 'cover', [0.5, 0.5], { x: 200, y: 0, w: 10, h: 10 })).toBeNull();
  });
  it('only the night hero uses the measured shade; the day theme keeps its sand scrim', () => {
    const css = readFileSync('web/src/styles/zl-black-glass.css', 'utf8');
    expect(css).toMatch(/:root:not\(\[data-theme='day'\]\) \.hero \.scrim-left \{[^}]*opacity: var\(--hero-shade/);
    expect(css).toMatch(/:root:not\(\[data-theme='day'\]\) \.title-page \.title-backdrop \.scrim-left \{[^}]*opacity: var\(--hero-shade/);
  });
});
