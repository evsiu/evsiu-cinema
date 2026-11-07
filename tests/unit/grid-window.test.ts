import { describe, expect, it } from "vitest";

import { extraOverscan } from '../../web/src/components/gridWindow';
describe('extraOverscan: fast scrolling mounts rows ahead', () => {
  it('nothing extra while slow or still', () => {
    expect(extraOverscan(0, 300)).toBe(0);
    expect(extraOverscan(500, 300)).toBe(0);
  });
  it('grows with speed, in either direction, and is capped', () => {
    expect(extraOverscan(6000, 300)).toBeGreaterThan(0);
    expect(extraOverscan(-6000, 300)).toBe(extraOverscan(6000, 300));
    expect(extraOverscan(1e6, 300, 6)).toBe(6);
    expect(extraOverscan(1e6, 300, 3)).toBe(3);
  });
  it('ignores bad input', () => {
    expect(extraOverscan(NaN, 300)).toBe(0);
    expect(extraOverscan(5000, 0)).toBe(0);
  });
});
