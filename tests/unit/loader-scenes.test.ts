import { describe, expect, it } from 'vitest';
import { failedFrame, indeterminateFrame, loaderFrame } from '../../web/src/fx/loaderProgress';
import { CONCEPTS, conceptById, fieldSize, renderField, rgb, sceneBalls, type LoaderState } from '../../web/src/fx/loaderScenes';

describe('loader scenes (every concept in the lab)', () => {
  const cols = ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'].map(rgb);
  const draw = (id: string, o: { t: number; p: number | null; st?: LoaderState; ts?: number; low?: boolean }) => {
    const F = o.low ? 56 : 104;
    const d = new Uint8ClampedArray(F * F * 4);
    renderField(d, F, sceneBalls(conceptById(id), { t: o.t, p: o.p, low: !!o.low, st: o.st, ts: o.ts }), cols);
    return { d, F };
  };
  /** alpha mass and the furthest visible pixel (as a share of the canvas half-width) */
  const stats = ({ d, F }: { d: Uint8ClampedArray; F: number }) => {
    let mass = 0;
    let far = 0;
    for (let y = 0; y < F; y++) {
      for (let x = 0; x < F; x++) {
        const a = d[(y * F + x) * 4 + 3]!;
        mass += a / 255;
        if (a > 20) far = Math.max(far, Math.hypot(x + 0.5 - F / 2, y + 0.5 - F / 2) / (F / 2));
      }
    }
    return { mass, far };
  };

  it('has at least 14 concepts with unique ids', () => {
    expect(CONCEPTS.length).toBeGreaterThanOrEqual(14);
    expect(new Set(CONCEPTS.map((c) => c.id)).size).toBe(CONCEPTS.length);
  });
  for (const c of CONCEPTS) {
    it(`${c.id}: never reaches the mask edge (no clipping), in any state, full and lowCost`, () => {
      let far = 0;
      for (const low of [false, true]) {
        for (let i = 0; i < 24; i++) {
          const t = i * 0.37;
          const p = i % 3 === 0 ? null : (i % 8) / 7;
          far = Math.max(far, stats(draw(c.id, { t, p, low })).far);
          far = Math.max(far, stats(draw(c.id, { t: t + 2, p: 1, st: 'ready', ts: (i % 12) * 0.12, low })).far);
          far = Math.max(far, stats(draw(c.id, { t: t + 2, p: 0.6, st: 'failed', ts: (i % 12) * 0.2, low })).far);
        }
      }
      expect(far).toBeLessThan(0.86); // the app's mask is fully opaque to 86% of the radius
    });
  }

  describe('the shipped scene (bead ring)', () => {
    it('shows progress: more lit mass at 80% than at 20%', () => {
      expect(stats(draw('beads', { t: 3, p: 0.8 })).mass).toBeGreaterThan(stats(draw('beads', { t: 3, p: 0.2 })).mass * 1.5);
    });
    it('with progress unknown it is a short run, not empty and not the full ring', () => {
      const m = stats(draw('beads', { t: 3, p: null })).mass;
      expect(m).toBeGreaterThan(20);
      expect(m).toBeLessThan(stats(draw('beads', { t: 3, p: 1 })).mass);
    });
    it('Ready merges to one centred blob, then settles still', () => {
      const a = draw('beads', { t: 5, p: 1, st: 'ready', ts: 2 });
      const b = draw('beads', { t: 9, p: 1, st: 'ready', ts: 6 });
      expect([...a.d]).toEqual([...b.d]); // settled: identical frames
      const mid = (a.F / 2) | 0;
      expect(a.d[(mid * a.F + mid) * 4 + 3]).toBe(255); // solid in the middle (the ring had a hole)
      expect(stats(a).far).toBeLessThan(0.6);
    });
    it('Failed separates the beads into dim blobs', () => {
      const run = draw('beads', { t: 4, p: 0.6 });
      const bad = draw('beads', { t: 8, p: 0.6, st: 'failed', ts: 2 });
      const mid = (bad.F / 2) | 0;
      expect(bad.d[(mid * bad.F + mid) * 4 + 3]).toBe(0); // nothing in the middle: the blobs sit apart on a ring
      expect(stats(bad).mass).toBeLessThan(stats(run).mass);
    });
    it('lowCost draws no more beads than full, and never more than 13 balls', () => {
      const n = (low: boolean) => sceneBalls(conceptById('beads'), { t: 1, p: 0.5, low }).length;
      expect(n(true)).toBeLessThanOrEqual(n(false));
      expect(n(false)).toBeLessThanOrEqual(13);
    });
  });

  it('field size keeps the 56 px lowCost field and the 104 px cap', () => {
    expect(fieldSize(150, 1, true)).toBe(56);
    expect(fieldSize(150, 2, false)).toBe(104);
    expect(fieldSize(150, 1, false)).toBe(75);
  });
  it('frames carry progress and state for the canvas', () => {
    expect(indeterminateFrame().progress).toBeNull();
    expect(loaderFrame(0.4).progress).toBeCloseTo(0.4);
    expect(loaderFrame(1).state).toBe('ready');
    expect(failedFrame(0.4).state).toBe('failed');
    expect(failedFrame(null).progress).toBeNull();
  });
});
