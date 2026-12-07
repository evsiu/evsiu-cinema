import { describe, expect, it } from 'vitest';
import { detectBars, fillTransform } from '../../shared/letterbox';

const frame = (w: number, h: number, bars: { t?: number; b?: number; l?: number; r?: number }, picture = 120) => {
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const black = y < (bars.t ?? 0) * h || y >= h - (bars.b ?? 0) * h || x < (bars.l ?? 0) * w || x >= w - (bars.r ?? 0) * w;
      px[y * w + x] = black ? 2 : picture + ((x * 7 + y * 13) % 90);
    }
  return px;
};

describe('letterbox detection', () => {
  it('finds 2.39:1 bars in a 16:9 frame and scales the picture to fill (no stretch: one scale for both axes)', () => {
    const b = detectBars(frame(64, 36, { t: 0.12, b: 0.12 }), 64, 36)!;
    expect(b.top).toBeGreaterThan(0.1);
    expect(b.left).toBe(0);
    const t = fillTransform(b)!;
    expect(t).toMatch(/^scale\(1\.3\d+\) translate\(0\.00%, -?[0-2]\.\d+%\)$/);
  });
  it('pillarbox, and uneven bars shift the picture to the middle', () => {
    expect(fillTransform(detectBars(frame(64, 36, { l: 0.15, r: 0.15 }), 64, 36)!)).toMatch(/^scale\(1\.4/);
    const t = fillTransform(detectBars(frame(64, 36, { t: 0.2, b: 0.05 }), 64, 36)!)!;
    expect(t).toMatch(/translate\(0\.00%, -?\d/);
  });
  it('a full-frame picture, or a black / fading frame, is left alone', () => {
    expect(fillTransform(detectBars(frame(64, 36, {}), 64, 36)!)).toBeUndefined();
    expect(detectBars(new Uint8Array(64 * 36), 64, 36)).toBeUndefined();
    expect(detectBars(new Uint8Array(4), 2, 2)).toBeUndefined();
  });
  it('a dark scene is not mistaken for a bar when it has detail', () => {
    const dark = new Uint8Array(64 * 36).map((_, i) => 30 + ((i * 37) % 60));
    expect(fillTransform(detectBars(dark, 64, 36)!)).toBeUndefined();
  });
  it('the zoom is capped', () => {
    expect(fillTransform({ top: 0.34, bottom: 0.34, left: 0, right: 0 })).toMatch(/^scale\(1\.5/);
  });
});

import { fillTransform as ft2 } from '../../shared/letterbox';
describe('fillTransform with the tile window', () => {
  it('zooms only as far as the bars still inside a cover-cropped tile', () => {
    const bars = { top: 0.125, bottom: 0.125, left: 0, right: 0 }; // 2.39:1 in 16:9
    expect(ft2(bars)).toContain('scale(1.333');
    expect(ft2(bars, 2.39)).toBeUndefined(); // a 2.39 tile already crops the bars away
    expect(ft2(bars, 16 / 9)).toContain('scale(1.333');
  });
});
