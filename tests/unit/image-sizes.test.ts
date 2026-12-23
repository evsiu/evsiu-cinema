// Round 9: the width the app asks the image proxy for is ≥ CSS px × DPR × the largest on-screen scale, rounded up to
// one of the proxy's size classes (which must match server/src/images/images.ts).
import { describe, expect, it, vi } from 'vitest';
import { IMAGE_WIDTHS, measureWidth, requestWidth, tvDpr, tvWidth } from '../../web/src/art/sizes';
import { readFileSync } from 'node:fs';

describe('measureWidth (hover panel mid-"grow" animation)', () => {
  it('uses the laid-out width, not the transformed rect: a panel animating from 0.5× asks for what it settles at', () => {
    vi.stubGlobal('window', { innerWidth: 1920, devicePixelRatio: 1 });
    const el = { offsetWidth: 432, offsetHeight: 243, getBoundingClientRect: () => ({ width: 216, height: 121.5 }), closest: () => null } as unknown as HTMLElement;
    expect(measureWidth(el)).toBe(480); // 432 css px at 1x; the 216 px rect would have asked for 240
    const noLayout = { offsetWidth: 0, offsetHeight: 0, getBoundingClientRect: () => ({ width: 300, height: 170 }), closest: () => null } as unknown as HTMLElement;
    expect(measureWidth(noLayout)).toBe(320); // elements without layout fall back to the rect
  });
});

describe('a TV asks for what its page really draws', () => {
  const zidoo = 'Mozilla/5.0 (Android 11; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0 evsiuCinemaTV/0.18.7 evsiuModel/Z9X_8K';
  const stick = 'Mozilla/5.0 (Linux; Android 9; AFTKA Build/PS7633; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 evsiuCinemaTV/0.18.7';
  it('the Zidoo on 4K menus: twice the pixels, up to the whole screen; on 1080p menus once', () => {
    expect(tvWidth(302, tvDpr(zidoo, 2))).toBe(640);
    expect(tvWidth(1920, tvDpr(zidoo, 2))).toBe(3840);
    expect(tvWidth(1920, tvDpr(zidoo, 1))).toBe(1920);
  });
  it('a stick says 2 or 4 and draws at 1080p: unchanged', () => {
    expect(tvDpr(stick, 4)).toBe(1);
    expect(tvWidth(302, tvDpr(stick, 2))).toBe(320);
    expect(tvWidth(2200, tvDpr(stick, 2))).toBe(1920);
  });
});

describe('requestWidth', () => {
  it('posters on a 3440×1440 screen (302 px at a 22 px rem, focus 1.10) ask for 384, not the old fixed 220', () => {
    expect(requestWidth(302.5, 1, 1.1)).toBe(384);
  });
  it('posters on a 1080p TV (221 px, focus 1.10) ask for 320', () => expect(requestWidth(221, 1, 1.1)).toBe(320));
  it('a full-bleed backdrop on 3440 px with the Ken Burns drift asks for the largest class (→ the original)', () => expect(requestWidth(3440, 1, 1.06)).toBe(3840));
  it('a phone at DPR 3 counts the DPR; beyond 3 it is capped', () => {
    expect(requestWidth(126, 3, 1.1)).toBe(480);
    expect(requestWidth(126, 4, 1.1)).toBe(480);
  });
  it('every answer is a class and is never smaller than the need (property over many sizes)', () => {
    for (let css = 1; css < 4000; css += 7)
      for (const dpr of [1, 1.25, 1.5, 2, 3])
        for (const scale of [1, 1.06, 1.08, 1.1]) {
          const w = requestWidth(css, dpr, scale);
          expect(IMAGE_WIDTHS).toContain(w);
          if (css * dpr * scale <= 3840) expect(w).toBeGreaterThanOrEqual(Math.ceil(css * dpr * scale));
        }
  });
  it('the classes match the proxy’s (server/src/images/images.ts)', () => {
    const src = readFileSync(new URL('../../server/src/images/images.ts', import.meta.url), 'utf8');
    const m = src.match(/IMAGE_WIDTHS = \[([\d,\s]+)\]/);
    expect(m).toBeTruthy();
    expect(m![1].split(',').map((x) => Number(x.trim()))).toEqual([...IMAGE_WIDTHS]);
  });
});
