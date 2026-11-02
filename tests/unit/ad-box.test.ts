import { describe, expect, it } from 'vitest';
import { detectAdBox, findBugs, type Gray } from '../../shared/ad-box';

const W = 128;
const H = 72;
function frame(t: number, win: { x0: number; y0: number; x1: number; y1: number }, bug?: { x0: number; y0: number; x1: number; y1: number }): Gray {
  const px = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inWin = x >= win.x0 && x < win.x1 && y >= win.y0 && y < win.y1;
    // frame graphics: a fixed pattern; ad window: a pattern that moves with t
    px[y * W + x] = inWin ? ((x * 7 + y * 13 + t * 41) % 200) + 20 : ((x >> 3) + (y >> 3)) % 2 ? 60 : 90;
    if (bug && x >= bug.x0 && x < bug.x1 && y >= bug.y0 && y < bug.y1) px[y * W + x] = (x + y) % 2 ? 250 : 5;
  }
  return { w: W, h: H, px };
}

describe('ad box', () => {
  it('finds the window a channel squeezes its ad into', () => {
    const win = { x0: 16, y0: 10, x1: 96, y1: 56 };
    const f = [0, 1, 2, 3, 4, 5].map((t) => frame(t, win));
    const before = [6, 7, 8, 9].map((t) => frame(t, win));
    const b = detectAdBox(f, before)!;
    expect(b).not.toBeNull();
    expect(b.x).toBeCloseTo(16 / W, 1);
    expect(b.y).toBeCloseTo(10 / H, 1);
    expect(b.w).toBeCloseTo(80 / W, 1);
    expect(b.h).toBeCloseTo(46 / H, 1);
  });
  it('a full-picture ad has no box', () => {
    const f = [0, 1, 2, 3, 4].map((t) => frame(t, { x0: 0, y0: 0, x1: W, y1: H }));
    expect(detectAdBox(f, f)).toBeNull();
  });
  it('a still picture says nothing', () => {
    const f = [0, 0, 0, 0].map((t) => frame(t, { x0: 0, y0: 0, x1: 0, y1: 0 }));
    expect(detectAdBox(f, f)).toBeNull();
  });
  it('a window whose surroundings also move is not trusted (stays full-picture)', () => {
    const win = { x0: 16, y0: 10, x1: 96, y1: 56 };
    const during = [0, 1, 2, 3, 4, 5].map((t) => frame(t, win));
    const before = [6, 7, 8, 9].map((t) => frame(t, { x0: 0, y0: 0, x1: W, y1: H })); // before the break the whole picture moved
    expect(detectAdBox(during, before)).toBeNull();
  });
  it('no frames from before the break: no box', () => {
    const during = [0, 1, 2, 3].map((t) => frame(t, { x0: 16, y0: 10, x1: 96, y1: 56 }));
    expect(detectAdBox(during)).toBeNull();
  });
  it('keeps a logo that was on the picture before the break and stays through it', () => {
    const win = { x0: 0, y0: 0, x1: W, y1: H };
    const bug = { x0: 104, y0: 6, x1: 122, y1: 16 };
    const before = [0, 1, 2, 3].map((t) => frame(t, { x0: 0, y0: 0, x1: W, y1: H }, bug));
    // programme before the break: static except the window
    const during = [4, 5, 6, 7].map((t) => frame(t, win, bug));
    // make the pre-break frames static in the bug corner (they are: the bug pattern is fixed)
    const bugs = findBugs(before, during, null);
    expect(bugs.length).toBeGreaterThan(0);
    const g = bugs[0]!;
    expect(g.x).toBeGreaterThan(0.7);
    expect(g.y).toBeLessThan(0.3);
  });
  it('a mark that only appears during the break is not kept (it is the ad\'s own)', () => {
    const win = { x0: 0, y0: 0, x1: W, y1: H };
    const before = [0, 1, 2, 3].map((t) => frame(t, win));
    const during = [4, 5, 6, 7].map((t) => frame(t, win, { x0: 104, y0: 6, x1: 122, y1: 16 }));
    expect(findBugs(before, during, null)).toEqual([]);
  });
});

import { liveBreakDue, suggestEveryMin } from '../../shared/ad-breaks';
describe('break spacing', () => {
  it('automatic spacing follows the running time', () => {
    expect(suggestEveryMin(22 * 60)).toBe(8);
    expect(suggestEveryMin(50 * 60)).toBe(12);
    expect(suggestEveryMin(120 * 60)).toBe(25);
  });
  it('a live break lands on a quarter hour once the interval has passed', () => {
    const t0 = Date.UTC(2026, 10, 1, 10, 2, 0);
    expect(liveBreakDue(Date.UTC(2026, 10, 1, 10, 15, 5), t0, 12)).toBe(true); // 13 min in, on the quarter
    expect(liveBreakDue(Date.UTC(2026, 10, 1, 10, 9, 0), t0, 12)).toBe(false); // not a quarter mark
    expect(liveBreakDue(Date.UTC(2026, 10, 1, 10, 15, 40), t0, 12)).toBe(false); // the 25 s window is over
    expect(liveBreakDue(Date.UTC(2026, 10, 1, 10, 3, 0), t0, 12)).toBe(false); // too soon after tuning in
  });
});
