import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { boxIou, confirmBox, detectAdBox, findBugs, type Frac, type Gray } from '../../shared/ad-box';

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
  it('a picture that moves everywhere has no window, whatever came before', () => {
    const during = [0, 1, 2, 3, 4, 5].map((t) => frame(t, { x0: 0, y0: 0, x1: W, y1: H }));
    const before = [6, 7, 8, 9].map((t) => frame(t, { x0: 16, y0: 10, x1: 96, y1: 56 }));
    expect(detectAdBox(during, before)).toBeNull();
  });
  it('a viewer who tuned in mid-break has no frames from before it: the window is still found', () => {
    const during = [0, 1, 2, 3].map((t) => frame(t, { x0: 16, y0: 10, x1: 96, y1: 56 }));
    const b = detectAdBox(during)!;
    expect(b).not.toBeNull();
    expect(b.x).toBeCloseTo(16 / W, 1);
    expect(b.w).toBeCloseTo(80 / W, 1);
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

import { suggestEveryMin } from '../../shared/ad-breaks';
describe('break spacing', () => {
  it('automatic spacing follows the running time', () => {
    expect(suggestEveryMin(22 * 60)).toBe(8);
    expect(suggestEveryMin(50 * 60)).toBe(12);
    expect(suggestEveryMin(120 * 60)).toBe(25);
  });
});

/**
 * A squeeze-back the way CNN's election-night feed really shows it (measured on the NAS from the live stream, frames of the first
 * minutes of a break): the ad plays in a window top-right, the frame around it is a grey backdrop with the show's logo in the left
 * column, a thumbnail in that column that changes, a headline crawl and a clock along the bottom. Chrome that animates must not stop the
 * window from being found, and must not widen it.
 */
function squeeze(t: number, opts: { ad?: boolean } = {}): Gray {
  const px = new Uint8ClampedArray(W * H);
  const win = { x0: 35, y0: 5, x1: 123, y1: 52 }; // 0.27..0.96 x 0.07..0.72
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 200 - ((x + y) % 7) * 3; // the grey swoosh backdrop: static
    if (x >= win.x0 && x < win.x1 && y >= win.y0 && y < win.y1) v = opts.ad === false ? 40 : ((x * 11 + y * 17 + t * 53) % 200) + 20; // the ad
    else if (x < 33 && y >= 4 && y < 22) v = x % 3 ? 250 : 20; // the show's logo: static
    else if (x < 33 && y >= 30 && y < 44) v = ((x * 5 + y * 7 + t * 61) % 180) + 30; // thumbnail that changes (animated chrome)
    else if (y >= 58 && y < 66 && x >= 20 && x < 100) v = ((x + t * 3) % 6) < 3 ? 20 : 235; // headline crawl (animated chrome)
    else if (y >= 58 && y < 66 && x >= 100) v = ((t * 7) % 3) ? 240 : 30; // clock digits
    px[y * W + x] = v;
  }
  return { w: W, h: H, px };
}
describe('ad box on a squeeze-back with animated chrome', () => {
  const during = [0, 1, 2, 3, 4, 5, 6, 7].map((t) => squeeze(t));
  it('finds the window although the frame around it moves a little (the old "outside must be still" proof rejected this)', () => {
    const b = detectAdBox(during)!;
    expect(b).not.toBeNull();
    expect(b.x).toBeCloseTo(35 / W, 1);
    expect(b.y).toBeCloseTo(5 / H, 1);
    expect(b.w).toBeCloseTo(88 / W, 1);
    expect(b.h).toBeCloseTo(47 / H, 1);
  });
  it('does not widen the window into the animated side column or the crawl under it', () => {
    const b = detectAdBox(during)!;
    expect(b.x).toBeGreaterThan(0.2);
    expect(b.y + b.h).toBeLessThan(0.78);
  });
  it('the same with frames from before the break (a full-screen programme) is no different', () => {
    const before = [8, 9, 10, 11].map((t) => frame(t, { x0: 0, y0: 0, x1: W, y1: H }));
    const a = detectAdBox(during, before)!;
    const b = detectAdBox(during)!;
    expect(boxIou(a, b)).toBeGreaterThan(0.99);
  });
});

describe('confirmBox: a window is trusted when measurements agree', () => {
  const box: Frac = { x: 0.27, y: 0.07, w: 0.68, h: 0.65 };
  const near: Frac = { x: 0.275, y: 0.075, w: 0.675, h: 0.645 };
  const wrong: Frac = { x: 0.1, y: 0.4, w: 0.3, h: 0.3 };
  it('one measurement decides nothing yet; two that agree decide', () => {
    expect(confirmBox([box])).toBeUndefined();
    const c = confirmBox([box, near])!;
    expect(boxIou(c, box)).toBeGreaterThan(0.95);
  });
  it('a fooled measurement (an ad that moved in one spot) is outvoted', () => {
    expect(confirmBox([box, wrong])).toBeUndefined();
    expect(boxIou(confirmBox([box, wrong, near])!, box)).toBeGreaterThan(0.95);
  });
  it('two measurements in a row with no window mean the whole picture', () => {
    expect(confirmBox([null, null])).toBeNull();
    expect(confirmBox([box, null])).toBeUndefined();
    expect(confirmBox([])).toBeUndefined();
  });
});

describe('real frames from CNN\'s feeds (the NAS, 2026-11-03)', () => {
  const d = JSON.parse(readFileSync(new URL('../fixtures/ad-frames/real-cnn-frames.json', import.meta.url), 'utf8')) as Record<string, string>;
  const frames = (k: string): Gray[] => {
    const b = Buffer.from(d[k]!, 'base64');
    return Array.from({ length: b.length / (W * H) }, (_v, i) => ({ w: W, h: H, px: new Uint8ClampedArray(b.subarray(i * W * H, (i + 1) * W * H)) }));
  };
  it('CNN FAST (the CloudFront feed): a 2.39:1 ad is found as its picture band between the black bars; the studio and the filler give no window', () => {
    expect(detectAdBox(frames('fast_show'), frames('fast_show'))).toBeNull();
    expect(detectAdBox(frames('fast_calm'))).toBeNull();
    const letter = detectAdBox(frames('fast_break_b'))!;
    expect(letter.x).toBeLessThan(0.02);
    expect(letter.w).toBeGreaterThan(0.97);
    expect(letter.h).toBeLessThan(0.85); // the bars above and below stay the channel's
    expect(letter.y).toBeGreaterThan(0.08);
  });
});
