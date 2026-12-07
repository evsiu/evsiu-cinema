import { describe, expect, it } from 'vitest';
import { fmtEta, measure } from '../../shared/prepare-eta';
import type { PrepareEvent } from '../../shared/types';

const dl = (left: number, extra: Partial<PrepareEvent> = {}): PrepareEvent => ({ step: 'found', stage: 'downloading', progress: 0.5, message: '', sizeBytes: 1000e6, leftBytes: left, ...extra });

describe('prepare time is measured, not made up', () => {
  it('no numbers before a release is loading', () => {
    expect(measure([{ e: { step: 'searching', stage: 'searching', progress: 0.18, message: '' }, at: 0 }])).toEqual({ measured: false, fraction: 0 });
    expect(measure([])).toEqual({ measured: false, fraction: 0 });
  });
  it('real fraction and speed from the bytes that arrived', () => {
    const m = measure([
      { e: dl(800e6), at: 0 },
      { e: dl(700e6), at: 10_000 },
      { e: dl(600e6), at: 20_000 },
    ]);
    expect(m.measured).toBe(true);
    expect(m.fraction).toBeCloseTo(0.4, 5);
    expect(m.speedBps).toBeCloseTo(10e6, 0);
    expect(m.etaSec).toBe(60);
    expect(m.etaFrom).toBe('speed');
  });
  it('first sample: falls back to the arr estimate, never invents one', () => {
    const m = measure([{ e: dl(800e6, { etaSec: 300 }), at: 0 }]);
    expect(m.speedBps).toBeUndefined();
    expect(m.etaSec).toBe(300);
    expect(m.etaFrom).toBe('arr');
    expect(measure([{ e: dl(800e6), at: 0 }]).etaSec).toBeUndefined();
  });
  it('a stalled download has no speed and so no made-up estimate', () => {
    const m = measure([{ e: dl(800e6), at: 0 }, { e: dl(800e6), at: 30_000 }]);
    expect(m.speedBps).toBeUndefined();
    expect(m.etaSec).toBeUndefined();
  });
  it('words', () => {
    expect(fmtEta(20)).toBe('under a minute');
    expect(fmtEta(600)).toBe('about 10 min');
    expect(fmtEta(5400)).toBe('about 1 h 30 min');
  });
});
