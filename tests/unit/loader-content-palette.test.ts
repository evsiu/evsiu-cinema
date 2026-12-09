import { describe, expect, it } from 'vitest';
import { analyseRgba, behindOf, contentPalette, contrast, hsl } from '../../web/src/fx/loaderPalette';

// the player's loader over a paused frame: the title's hue, always readable against the bright end of what is behind it
const W = 48, H = 27;
const DIM = (1 - 0.28) * (1 - 0.3); // Player.tsx FREEZE_DIM
function frame(px: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const a = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a.set([...px(x, y), 255], (y * W + x) * 4);
  return a;
}
const hexRgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
const solid = (h: string) => frame(() => hexRgb(h));
const art = (h: string) => analyseRgba(solid(h));
const hueOf = (hex: string) => {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255) as [number, number, number];
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

describe('contentPalette (player loader over a frame)', () => {
  const frames: Record<string, Uint8ClampedArray> = {
    black: solid('#000000'),
    white: solid('#ffffff'),
    snow: solid('#eef2f7'),
    sky: solid('#7fc4ff'),
    fire: solid('#ff7a1a'),
    forest: solid('#1f4a24'),
    // a dark room with a bright window right where the bubbles sit
    window: frame((x, y) => (Math.abs(x - W / 2) < 4 && Math.abs(y - H / 2) < 3 ? [255, 250, 235] : [18, 16, 22])),
    stripes: frame((x) => (x % 2 ? [255, 255, 255] : [0, 0, 0])),
  };
  const arts = { none: null, red: art('#c0282d'), teal: art('#1a8f8a'), gold: art('#d9a22b'), grey: art('#808080') };
  for (const [fn, f] of Object.entries(frames))
    for (const [an, a] of Object.entries(arts))
      it(`${fn} frame, ${an} art: main colour clears 3:1 against the bright end behind it`, () => {
        const b = behindOf(f, W, H, DIM);
        const p = contentPalette(a, b);
        expect(p).toHaveLength(4);
        expect(contrast(p[0]!, b.hi)).toBeGreaterThanOrEqual(3);
      });

  it('the hue follows the title art, not a fixed purple', () => {
    const b = behindOf(frames.black!, W, H, DIM);
    const red = hueOf(contentPalette(arts.red, b)[0]!);
    const teal = hueOf(contentPalette(arts.teal, b)[0]!);
    expect(Math.min(red, 360 - red)).toBeLessThan(30);
    expect(Math.abs(teal - 178)).toBeLessThan(30);
  });

  it('no colour in the art: the frame gives the hue', () => {
    const b = behindOf(frames.fire!, W, H, DIM);
    const h = hueOf(contentPalette(arts.grey, b)[0]!);
    expect(Math.abs(h - 25)).toBeLessThan(30);
  });

  it('a first start on black (no frame) is checked against black', () => {
    const p = contentPalette(arts.gold, null);
    expect(contrast(p[0]!, '#000000')).toBeGreaterThanOrEqual(3);
    expect(p[0]).not.toBe(hsl(250, 80, 75));
  });
});
