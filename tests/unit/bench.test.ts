import { describe, expect, it } from 'vitest';
import { ROUNDS } from '../../web/src/app/bench';

describe('the page measuring itself on a TV', () => {
  it('comes back to "as is" in the middle and at the end, so a box that slows down by itself does not name a culprit', () => {
    const plain = ROUNDS.flatMap(([n], i) => (n === 'as is' ? [i] : []));
    expect(plain.length).toBeGreaterThanOrEqual(3);
    expect(plain.at(-1)).toBe(ROUNDS.length - 1);
    expect(ROUNDS.every(([n, css]) => (css === '') === (n === 'first' || n === 'as is'))).toBe(true);
  });
  it('only draws less: a round never moves or sizes anything (that would measure another page)', () => {
    for (const [, css] of ROUNDS) expect(css).not.toMatch(/width|height|margin|padding|position|font|transform/);
  });
});
