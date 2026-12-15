import { describe, expect, it } from 'vitest';
import { liftDarkLettering } from '../../web/src/components/logoLift';

/** a w x h rgba picture: paint(x, y) gives [r, g, b, a] */
const pic = (w: number, h: number, paint: (x: number, y: number) => number[]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(paint(x, y), (y * w + x) * 4);
  return d;
};
const RED = [237, 29, 36, 255], BLACK = [10, 10, 10, 255], WHITE = [255, 255, 255, 255], CLEAR = [0, 0, 0, 0];

describe('liftDarkLettering (colour logos on dark glass)', () => {
  it('Marvel Studios shape: red plate, then black lettering on transparency -> the lettering goes white, the red stays', () => {
    // left 40 px: the red plate (with white lettering inside); right: thin black strokes on transparency
    const d = pic(80, 20, (x, y) => (x < 40 ? (y > 6 && y < 13 && x % 4 === 0 ? WHITE : RED) : x % 5 < 2 && y > 4 && y < 16 ? BLACK : CLEAR));
    expect(liftDarkLettering(d, 80)).toBe(true);
    expect([...d.slice((10 * 80 + 45) * 4, (10 * 80 + 45) * 4 + 4)]).toEqual([255, 255, 255, 255]);
    expect([...d.slice((2 * 80 + 10) * 4, (2 * 80 + 10) * 4 + 4)]).toEqual(RED);
  });
  it('black detail inside a coloured plate (far from transparency) is left alone', () => {
    const d = pic(60, 30, (x, y) => (x > 20 && x < 40 && y > 10 && y < 20 ? BLACK : RED));
    expect(liftDarkLettering(d, 60)).toBe(false);
    expect([...d.slice((15 * 60 + 30) * 4, (15 * 60 + 30) * 4 + 4)]).toEqual(BLACK);
  });
  it('an all-colour logo has nothing to lift', () => {
    expect(liftDarkLettering(pic(30, 10, (x) => (x % 3 ? RED : CLEAR)), 30)).toBe(false);
  });
  it('a speck of dark outline (under the share) is not worth a new picture', () => {
    const d = pic(100, 20, (x, y) => (x === 99 && y === 0 ? BLACK : RED));
    expect(liftDarkLettering(d, 100)).toBe(false);
  });
});
