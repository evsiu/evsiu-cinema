import { describe, expect, it } from 'vitest';
import { railStalled, type RailGesture } from '../../web/src/nav/railWatch';

const g = (o: Partial<RailGesture>): RailGesture => ({ x0: 300, y0: 400, x1: 0, y1: 402, left0: 100, left1: 100, max: 2000, ...o });

describe('railStalled', () => {
  it('a sideways drag that left scrollLeft where it was is a stall', () => {
    expect(railStalled(g({}))).toBe(true);
  });
  it('a rail that followed the finger is fine', () => {
    expect(railStalled(g({ left1: 380 }))).toBe(false);
  });
  it('small movement, a mostly vertical swipe, or a tap is not a stall', () => {
    expect(railStalled(g({ x1: 280 }))).toBe(false);
    expect(railStalled(g({ x1: 200, y1: 700 }))).toBe(false);
    expect(railStalled(g({ x1: 300, y1: 400 }))).toBe(false);
  });
  it('no room to scroll in that direction (rail at its end) is not a stall', () => {
    expect(railStalled(g({ left0: 1999, left1: 1999 }))).toBe(false); // dragging left at the right end
    expect(railStalled(g({ x1: 600, left0: 0, left1: 0 }))).toBe(false); // dragging right at the left end
    expect(railStalled(g({ x1: 600, left0: 500, left1: 500 }))).toBe(true);
  });
});
