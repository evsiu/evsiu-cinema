import { describe, expect, it } from 'vitest';
import { FIT, fitLabel, fitPx, longestLine } from '../../web/src/components/seasonFit';

const NAMES = ['Halloween', 'Thanksgiving', 'Christmas', 'Native American Heritage Month', 'Lunar New Year', 'Fourth of July Weekend', 'Black History Month', 'Fall', 'Ramadan & Eid'];

describe('season tile name fit', () => {
  it('breaks a name into balanced lines at word boundaries', () => {
    expect(longestLine('Native American Heritage Month', 1)).toBe(30);
    expect(longestLine('Native American Heritage Month', 2)).toBe(15);
    expect(longestLine('Halloween', 2)).toBe(9); // one word: no second line
  });
  it('a short name is set larger than a long one (monotone in length)', () => {
    const r = (s: string) => fitLabel(s).ratio;
    expect(r('Halloween')).toBeGreaterThan(r('Black History Month'));
    expect(r('Black History Month')).toBeGreaterThan(r('Native American Heritage Month'));
    expect(r('Fall')).toBeLessThanOrEqual(FIT.maxRatio);
  });
  it('never exceeds the cap, and two lines never take more than the 35% height budget', () => {
    const budget = FIT.maxShare / FIT.aspect - FIT.padBottom;
    for (const n of NAMES) {
      const f = fitLabel(n);
      expect(f.ratio).toBeLessThanOrEqual(FIT.maxRatio + 1e-9);
      expect(f.ratio * FIT.lineH * f.lines).toBeLessThanOrEqual(budget + 1e-9);
      expect(f.ratio * FIT.glyph * longestLine(n, f.lines)).toBeLessThanOrEqual(1 - 2 * FIT.padX + 1e-9);
    }
  });
  it('a long name goes to two lines, a short one stays on one', () => {
    expect(fitLabel('Native American Heritage Month').lines).toBe(2);
    expect(fitLabel('Halloween').lines).toBe(1);
  });
  it('a very long name is set at the budget size (the CSS floor then decides) and the floor wins in px', () => {
    const long = 'The Extraordinarily Long Seasonal Observance Of Everything Weekend';
    expect(fitLabel(long).ratio).toBeGreaterThan(0);
    expect(fitPx(long, 100, 22)).toBe(22);
    expect(fitPx('Halloween', 300, 22)).toBeCloseTo(fitLabel('Halloween').ratio * 300, 5);
  });
  it('the TV tile (312 px wide) fits a two-line 22 px name inside 35% of its height', () => {
    const W = 19.5 * 16;
    const H = W / 1.7778;
    const f = fitLabel('Native American Heritage Month');
    const px = Math.max(22, f.ratio * W);
    expect(px * FIT.lineH * 2 + FIT.padBottom * W).toBeLessThanOrEqual(H * 0.35 + 1);
  });
});
