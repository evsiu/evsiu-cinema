import { describe, expect, it } from 'vitest';
import { litCount, prepareProgress, STEP_FLOOR, tileOrder } from '../../shared/prepare-progress';

describe('prepareProgress', () => {
  it('each step owns a band and never goes backwards', () => {
    const ps = [0, 1, 2, 3, 4, 5].map((stepIdx) => prepareProgress({ stepIdx }));
    expect(ps).toEqual([...STEP_FLOOR]);
    for (let i = 1; i < ps.length; i++) expect(ps[i]).toBeGreaterThan(ps[i - 1]);
  });
  it('the measured share moves the count only while the release loads (step "found")', () => {
    expect(prepareProgress({ stepIdx: 2 })).toBe(0.3);
    expect(prepareProgress({ stepIdx: 2, measured: 0 })).toBeCloseTo(0.3);
    expect(prepareProgress({ stepIdx: 2, measured: 0.5 })).toBeCloseTo(0.575);
    expect(prepareProgress({ stepIdx: 2, measured: 1 })).toBeCloseTo(0.85);
    expect(prepareProgress({ stepIdx: 2, measured: 7 })).toBeCloseTo(0.85); // clamped
    expect(prepareProgress({ stepIdx: 1, measured: 0.9 })).toBe(0.14); // a measurement from another phase is ignored
    expect(prepareProgress({ stepIdx: 3, measured: 0.2 })).toBe(0.88);
    expect(prepareProgress({ stepIdx: 2, measured: NaN })).toBe(0.3);
  });
  it('ready is 1 whatever else is said', () => {
    expect(prepareProgress({ stepIdx: 0, ready: true })).toBe(1);
  });
});

describe('litCount', () => {
  it('floors the count and never fills the wall before ready', () => {
    expect(litCount(0, 100)).toBe(0);
    expect(litCount(0.3, 100)).toBe(30);
    expect(litCount(0.955, 100)).toBe(95);
    expect(litCount(1, 100)).toBe(97);
    expect(litCount(1, 100, true)).toBe(100);
    expect(litCount(0.5, 0)).toBe(0);
    expect(litCount(-1, 100)).toBe(0);
  });
});

describe('tileOrder', () => {
  it('is a permutation of all tiles, the same for the same seed, different for another', () => {
    const a = tileOrder('tmdb-tv-284833', 16, 9);
    expect(a.length).toBe(144);
    expect(new Set(a).size).toBe(144);
    expect([...tileOrder('tmdb-tv-284833', 16, 9)]).toEqual([...a]);
    expect([...tileOrder('another-title', 16, 9)]).not.toEqual([...a]);
  });
  it('leans from the ground up but is not a sweep: the bottom rows come first on average, rows are mixed', () => {
    const cols = 16, rows = 9;
    const o = tileOrder('seed', cols, rows);
    const firstThird = [...o.slice(0, 48)].map((i) => Math.floor(i / cols));
    const lastThird = [...o.slice(96)].map((i) => Math.floor(i / cols));
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(firstThird)).toBeGreaterThan(mean(lastThird) + 1.5);
    expect(new Set(firstThird).size).toBeGreaterThan(4); // several floors at once
  });
});
