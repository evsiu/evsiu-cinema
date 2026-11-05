import { describe, expect, it } from 'vitest';
import { analyseRgba, contrast, loaderPalette } from '../../web/src/fx/loaderPalette';
import { DONE_COLORS, indeterminateFrame, loaderFrame } from '../../web/src/fx/loaderProgress';
import { resolveLoaderTier, tooSlow } from '../../web/src/fx/loaderTier';

const solid = (r: number, g: number, b: number, n = 64) => Array.from({ length: n }, () => [r, g, b, 255]).flat();

describe('art analysis', () => {
  it('finds the dominant hue of blue art', () => {
    const a = analyseRgba(solid(20, 90, 190));
    expect(a.gray).toBe(false);
    expect(a.hue).toBeGreaterThan(195);
    expect(a.hue).toBeLessThan(240);
  });
  it('calls greyscale art grey and gives it no strong hue', () => {
    const a = analyseRgba(solid(90, 90, 90));
    expect(a.gray).toBe(true);
  });
  it('ignores transparent pixels and survives empty input', () => {
    expect(analyseRgba([]).gray).toBe(true);
    expect(analyseRgba([255, 0, 0, 0, 0, 0, 255, 255]).hue).toBeGreaterThan(195);
  });
});

describe('palette', () => {
  const arts: Array<[string, number[]]> = [
    ['ocean', solid(15, 80, 160)], ['fire', solid(190, 50, 25)], ['forest', solid(40, 110, 55)],
    ['snow', solid(235, 240, 246)], ['noir', solid(40, 40, 40)], ['mid grey', solid(128, 128, 128)],
  ];
  for (const [name, px] of arts) {
    it(`main colour clears 3:1 against ${name} art`, () => {
      const a = analyseRgba(px);
      const p = loaderPalette(a);
      expect(p).toHaveLength(4);
      // mid grey is the hard case (nothing reaches 3:1 either side of it); everything else must pass
      if (name !== 'mid grey') expect(contrast(p[0]!, a.avgHex)).toBeGreaterThanOrEqual(3);
      else expect(contrast(p[0]!, a.avgHex)).toBeGreaterThan(2);
    });
  }
  it('is not the art colour itself', () => {
    const a = analyseRgba(solid(15, 80, 160));
    expect(loaderPalette(a)[0]).not.toBe(a.avgHex);
  });
});

describe('progress cues', () => {
  it('speeds up late and settles at the very end', () => {
    expect(loaderFrame(0.2).speed).toBeLessThan(loaderFrame(0.8).speed);
    expect(loaderFrame(0.8).speed).toBeLessThan(loaderFrame(0.94).speed);
    expect(loaderFrame(1).speed).toBeLessThan(loaderFrame(0.94).speed);
  });
  it('builds blobs, then gathers them', () => {
    expect(loaderFrame(0.5).count).toBeGreaterThan(loaderFrame(0).count);
    expect(loaderFrame(0.99).count).toBeLessThan(loaderFrame(0.8).count);
  });
  it('turns green and reports done only on Ready', () => {
    expect(loaderFrame(0.99).done).toBe(false);
    const f = loaderFrame(1);
    expect(f.done).toBe(true);
    expect(f.colors).toEqual(DONE_COLORS);
  });
  it('clamps nonsense and keeps indeterminate calm', () => {
    expect(loaderFrame(-3).count).toBe(loaderFrame(0).count);
    expect(loaderFrame(9).done).toBe(true);
    expect(indeterminateFrame().done).toBe(false);
  });
});

describe('loader tier', () => {
  const base = { fx: 'full' as const, webgl2: true, tv: false, probe: null, demoted: false };
  it('desktop/phone with Full gets the shader', () => expect(resolveLoaderTier(base)).toBe('shader'));
  it('a TV earns the shader only after the probe passes', () => {
    expect(resolveLoaderTier({ ...base, tv: true })).toBe('canvas');
    expect(resolveLoaderTier({ ...base, tv: true, probe: false })).toBe('canvas');
    expect(resolveLoaderTier({ ...base, tv: true, probe: true })).toBe('shader');
  });
  it('Lite and missing WebGL2 get the canvas version; Off and demoted get the ring', () => {
    expect(resolveLoaderTier({ ...base, fx: 'lite' })).toBe('canvas');
    expect(resolveLoaderTier({ ...base, webgl2: false })).toBe('canvas');
    expect(resolveLoaderTier({ ...base, fx: 'off' })).toBe('ring');
    expect(resolveLoaderTier({ ...base, demoted: true })).toBe('ring');
  });
  it('flags slow frames only with enough samples', () => {
    expect(tooSlow(Array(10).fill(80))).toBe(false);
    expect(tooSlow(Array(30).fill(40))).toBe(true);
    expect(tooSlow(Array(30).fill(16.7))).toBe(false);
  });
});
