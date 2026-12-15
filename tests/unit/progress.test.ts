// shared/progress.ts: the bar only ever fills by a measured share; what can't be measured is shown as running, not guessed.
import { describe, expect, it } from 'vitest';
import { barFill, parseProgress } from '../../shared/progress';

describe('barFill', () => {
  it('a quick call with no progress: nothing filled, the whole track running', () => {
    expect(barFill(undefined)).toEqual({ fill: 0, run: [0, 1] });
  });
  it('a measured step fills its share of that step', () => {
    expect(barFill({ step: 3, steps: 6, frac: 0.5 }).fill).toBeCloseTo(2.5 / 6);
    expect(barFill({ step: 3, steps: 6, frac: 0.5 }).run).toBeUndefined();
    expect(barFill({ step: 1, steps: 1, frac: 0.25 })).toEqual({ fill: 0.25 });
  });
  it('an unmeasured step fills the steps done and runs over its own stretch', () => {
    const b = barFill({ step: 5, steps: 6 });
    expect(b.fill).toBeCloseTo(4 / 6);
    expect(b.run![0]).toBeCloseTo(4 / 6);
    expect(b.run![1]).toBeCloseTo(5 / 6);
  });
  it('clamps nonsense', () => {
    expect(barFill({ step: 9, steps: 3, frac: 2 }).fill).toBe(1);
    expect(barFill({ step: 0, steps: 0, frac: -1 }).fill).toBe(0);
  });
});

describe('parseProgress', () => {
  const now = 1_000_000_000;
  it('keeps a good one, frac only when it is a real share', () => {
    expect(parseProgress({ step: 2, steps: 6, label: 'Downloading', frac: 0.4, at: now }, now)).toEqual({ step: 2, steps: 6, label: 'Downloading', frac: 0.4 });
    expect(parseProgress({ step: 2, steps: 6, label: 'Downloading', frac: null, at: now }, now)).toEqual({ step: 2, steps: 6, label: 'Downloading' });
    expect(parseProgress({ step: 2, steps: 6, label: 'x', frac: 7, at: now }, now)).toEqual({ step: 2, steps: 6, label: 'x' });
  });
  it('drops stale, broken and odd ones; strips markup from the label', () => {
    expect(parseProgress({ step: 2, steps: 6, label: 'x', at: now - 21 * 60_000 }, now)).toBeUndefined();
    expect(parseProgress({ step: 7, steps: 6, label: 'x', at: now }, now)).toBeUndefined();
    expect(parseProgress({ steps: 6, label: 'x', at: now }, now)).toBeUndefined();
    expect(parseProgress('nope', now)).toBeUndefined();
    expect(parseProgress({ step: 1, steps: 1, label: '<b>Hi</b>', at: now }, now)!.label).toBe('bHib');
  });
});
