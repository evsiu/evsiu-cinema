import { describe, it, expect } from 'vitest';
import { tierFor, dispPixels, specPixels, sdfRR, toneTable, type TierEnv } from '../../web/src/glass/lens';

const base: TierEnv = { lite: false, tv: false, reduced: false, forced: false, backdrop: true, chromium: true, urlFilter: true, forceClear: false };

describe('glass tiers', () => {
  it('lens on Chromium', () => expect(tierFor(base)).toBe('lens'));
  it('clear on Safari / Firefox', () => expect(tierFor({ ...base, chromium: false })).toBe('clear'));
  it('clear when forced and on TV', () => {
    expect(tierFor({ ...base, forceClear: true })).toBe('clear');
    expect(tierFor({ ...base, tv: true })).toBe('clear');
  });
  it('a 4K box (baked): the rim without a live filter, also with glass-lite', () => {
    expect(tierFor({ ...base, lite: true, tv: true, baked: true })).toBe('clear');
    expect(tierFor({ ...base, lite: true, tv: true, baked: true, reduced: true })).toBe('flat');
  });
  it('flat for lite, reduced, forced colours, no backdrop', () => {
    for (const k of ['lite', 'reduced', 'forced'] as const) expect(tierFor({ ...base, [k]: true })).toBe('flat');
    expect(tierFor({ ...base, backdrop: false })).toBe('flat');
  });
});

describe('glass maths', () => {
  it('sdf is negative inside, positive outside', () => {
    expect(sdfRR(0, 0, 50, 20, 10)[0]).toBeLessThan(0);
    expect(sdfRR(60, 0, 50, 20, 10)[0]).toBeGreaterThan(0);
  });
  it('displacement map is neutral in the middle and bent at the rim', () => {
    const W = 120, H = 60, d = dispPixels(W, H, 20, 12, 1.45);
    const mid = ((H >> 1) * W + (W >> 1)) * 4;
    expect([d[mid], d[mid + 1]]).toEqual([128, 128]);
    const edge = ((H >> 1) * W + 1) * 4;
    expect(d[edge]).not.toBe(128);
  });
  it('specular rim has no alpha in the interior', () => {
    const p = specPixels(120, 60, 2, 20, 1);
    expect(p.data[((p.h >> 1) * p.w + (p.w >> 1)) * 4 + 3]).toBe(0);
    expect(p.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
  });
});

describe('adaptive dimming (tone curve)', () => {
  const vals = (k: number) => toneTable(k).split(' ').map(Number);
  it('keeps black black and pulls white down by k', () => {
    const v = vals(0.35);
    expect(v).toHaveLength(9);
    expect(v[0]).toBe(0);
    expect(v[8]).toBeCloseTo(0.65, 4);
  });
  it('is monotonic (no banding or inversion) and spares the shadows', () => {
    const v = vals(0.5);
    for (let i = 1; i < v.length; i++) expect(v[i]).toBeGreaterThan(v[i - 1]);
    expect(1 - v[1] / 0.125).toBeLessThan(0.07); // a dark pixel loses under 7 %
  });
  it('k 0 is the identity', () => expect(vals(0)).toEqual([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]));
});
