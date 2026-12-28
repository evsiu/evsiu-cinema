// The banner's rules (web/src/components/heroRules.ts), rule 2: a list that changes under the banner.
import { describe, expect, it } from 'vitest';
import { followIndex, highlightPlace } from '../../web/src/components/heroRules';

const L = (...ids: string[]) => ids.map((id) => ({ id }));

describe('followIndex (the banner keeps its title when the list changes)', () => {
  it('the same list: the same place', () => expect(followIndex('b', L('a', 'b', 'c'), 1)).toBe(1));
  it('reordered: follows the title', () => expect(followIndex('b', L('c', 'a', 'b'), 1)).toBe(2));
  it('titles added before it: follows the title', () => expect(followIndex('b', L('x', 'y', 'a', 'b'), 1)).toBe(3));
  it('the title left: the one now in its place', () => expect(followIndex('b', L('a', 'c', 'd'), 1)).toBe(1));
  it('the title left from the end: never past the end (the banner used to go empty)', () => expect(followIndex('d', L('a', 'b'), 3)).toBe(1));
  it('an empty list / nothing shown yet', () => {
    expect(followIndex('a', [], 2)).toBe(0);
    expect(followIndex(undefined, L('a', 'b'), 5)).toBe(1);
  });
});

describe('highlightPlace (rule 8: when the banner is still what the person looks at)', () => {
  const row = { none: false, banner: false, pageAtTop: true, inPage: true, titleCard: false };
  it('on the banner, the top bar or nowhere: the banner', () => {
    expect(highlightPlace({ ...row, banner: true, pageAtTop: false })).toBe('banner');
    expect(highlightPlace({ ...row, none: true, inPage: false })).toBe('banner');
  });
  it('on a row under a banner that still fills the screen: the trailer plays on', () => expect(highlightPlace(row)).toBe('under'));
  it('the page moved down, a title card (it has its own preview), or a menu over the page: the banner rests', () => {
    expect(highlightPlace({ ...row, pageAtTop: false })).toBe('rows');
    expect(highlightPlace({ ...row, titleCard: true })).toBe('rows');
    expect(highlightPlace({ ...row, inPage: false })).toBe('rows');
  });
});
