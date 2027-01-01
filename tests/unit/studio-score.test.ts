// The big scores on the Sports page: only a game with a score of 100 or more gets the smaller digits on a TV (styles/sports-studio.css).
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { threeDigits } from '../../shared/sports-ui';

it('only three-digit scores ask for the smaller digits', () => {
  expect(threeDigits('108', '97')).toBe(true);
  expect(threeDigits(99, 101)).toBe(true);
  expect(threeDigits('18', '17')).toBe(false);
  expect(threeDigits(undefined, '2')).toBe(false);
});
it('on a big TV every other game keeps the full size', () => {
  const css = readFileSync('web/src/styles/sports-studio.css', 'utf8');
  expect(css).toMatch(/min-width: 1501px\) \{ html\.layout-tv \.st-sc\.wide b \{/);
  expect(css).not.toMatch(/html\.layout-tv \.st-sc b \{/);
});
