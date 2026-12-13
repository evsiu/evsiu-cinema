// The ring follows its item when a position-keyed list (Channels tiles, Live now strip) reorders under it (13 Dec 2026: OK opened
// another channel after the list reordered).
import { describe, expect, it } from 'vitest';
import { followedIndex } from '../../web/src/nav/followFocus';

describe('followedIndex', () => {
  it('finds where the focused item went', () => {
    expect(followedIndex(['a', 'b', 'c', 'd'], ['c', 'a', 'b', 'd'], 2)).toBe(0); // c was starred: favourites first
    expect(followedIndex(['a', 'b', 'c'], ['b', 'c', 'a'], 0)).toBe(2);
  });
  it('stays put when the item did not move, is gone, or there was none', () => {
    expect(followedIndex(['a', 'b'], ['a', 'b'], 1)).toBe(-1);
    expect(followedIndex(['a', 'b'], ['a'], 1)).toBe(-1);
    expect(followedIndex(['a'], ['a'], 5)).toBe(-1);
  });
});
