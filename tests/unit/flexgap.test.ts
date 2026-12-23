import { describe, expect, it } from 'vitest';
import { modeFor, splitSelectors } from '../../web/src/app/flexGap';

describe('flex gap fallback (Chromium < 84, Zidoo WebView 83)', () => {
  it('splits selector lists only at top-level commas', () => {
    expect(splitSelectors('.a, .b:not(.c,.d) > e, [data-x="1,2"]')).toEqual(['.a', '.b:not(.c,.d) > e', '[data-x="1,2"]']);
    expect(splitSelectors('html.kbd .x')).toEqual(['html.kbd .x']);
  });
  it('picks the margin layout from direction, wrap and which gap is set', () => {
    expect(modeFor('row', 'nowrap', 8, 8)).toBe('r');
    expect(modeFor('row', 'nowrap', 0, 8)).toBeNull(); // a row only uses the column gap
    expect(modeFor('row-reverse', 'nowrap', 8, 0)).toBe('rr');
    expect(modeFor('column', 'nowrap', 8, 4)).toBe('c');
    expect(modeFor('column', 'nowrap', 8, 0)).toBeNull();
    expect(modeFor('column-reverse', 'nowrap', 0, 4)).toBe('cr');
    expect(modeFor('row', 'wrap', 0, 6)).toBe('w');
    expect(modeFor('row', 'wrap', 0, 0)).toBeNull();
  });
});
