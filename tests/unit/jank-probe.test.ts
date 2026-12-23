import { describe, expect, it } from 'vitest';
import { summarise, tabLine } from '../../web/src/app/jankProbe';

describe('jank probe summary', () => {
  it('reports key latency and frame pacing percentiles', () => {
    const s = summarise([40, 50, 60, 200], [16.7, 16.7, 16.6, 33.4, 60, 16.7, 16.7, 16.7, 16.7, 16.7]);
    expect(s.presses).toBe(4);
    expect(s.keyMax).toBe(200);
    expect(s.frames).toBe(10);
    expect(s.frameP50).toBeCloseTo(16.7, 1);
    expect(s.over25).toBe(20);
    expect(s.over50).toBe(10);
  });
  it('is safe with nothing recorded', () => {
    expect(summarise([], [])).toMatchObject({ presses: 0, frames: 0, over25: 0 });
  });
});

describe('tab switches', () => {
  it('reports the middle and the longest of each step, and pages that never came', () => {
    expect(tabLine([{ mark: 14, page: 420, hold: 310 }, { mark: 30, page: 610, hold: 480 }, { mark: 10, page: null, hold: 90 }])).toBe('3 mark 14 30 page 610 610 hold 310 480 late 1');
  });
  it('is empty when no tab was pressed', () => {
    expect(tabLine([])).toBe('');
  });
});
