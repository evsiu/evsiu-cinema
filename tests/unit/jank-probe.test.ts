import { describe, expect, it } from 'vitest';
import { summarise } from '../../web/src/app/jankProbe';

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
