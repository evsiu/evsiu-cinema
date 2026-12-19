// Sports v2 (19 Dec 2026): the Premier League's dark purple lion vanished on the dark league tile. A dark mark is drawn white.
import { describe, expect, it } from 'vitest';
import { isDarkMark } from '../../web/src/components/logoLift';

/** n pixels of each [r, g, b] (opaque), plus transparent ones */
const px = (parts: [number, [number, number, number]][], clear = 50) => {
  const out: number[] = [];
  for (const [n, [r, g, b]] of parts) for (let i = 0; i < n; i++) out.push(r, g, b, 255);
  for (let i = 0; i < clear; i++) out.push(0, 0, 0, 0);
  return new Uint8ClampedArray(out);
};

describe('dark league marks on the dark tile', () => {
  it('the Premier League purple (#3d195b) is dark: drawn white', () => {
    expect(isDarkMark(px([[100, [0x3d, 0x19, 0x5b]]]))).toBe(true);
    expect(isDarkMark(px([[90, [0x3d, 0x19, 0x5b]], [10, [255, 255, 255]]]))).toBe(true);
  });
  it('a mark with a light part that already reads keeps its colours (NHL: white lettering on a black shield; NFL: white, red, blue)', () => {
    expect(isDarkMark(px([[60, [0, 0, 0]], [40, [255, 255, 255]]]))).toBe(false);
    expect(isDarkMark(px([[40, [1, 51, 105]], [30, [213, 10, 10]], [30, [255, 255, 255]]]))).toBe(false);
  });
  it('a bright mark, and an empty picture, are left as they are', () => {
    expect(isDarkMark(px([[100, [230, 30, 40]]]))).toBe(false);
    expect(isDarkMark(px([]))).toBe(false);
  });
});
