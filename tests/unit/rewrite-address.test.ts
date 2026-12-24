// A page corrects its own address only while the history is still on it (web/src/nav/rewrite.ts).
import { describe, expect, it } from 'vitest';
import { sameEntry } from '../../web/src/nav/rewrite';

describe('sameEntry', () => {
  const live = { pathname: '/live/recordings', key: 'a1' };
  it('is true on the page itself, also under a base path, and without a history to ask', () => {
    expect(sameEntry(live, { pathname: '/live/recordings', key: 'a1' })).toBe(true);
    expect(sameEntry(live, { pathname: '/app/live/recordings', key: 'a1' })).toBe(true);
    expect(sameEntry(live, undefined)).toBe(true);
  });
  it('is false once Back has moved on: another page, or another visit of the same page', () => {
    expect(sameEntry(live, { pathname: '/sports', key: 'b2' })).toBe(false);
    expect(sameEntry(live, { pathname: '/live/recordings', key: 'b2' })).toBe(false);
    // entries written without a key all read "default"
    expect(sameEntry({ pathname: '/live', key: 'default' }, { pathname: '/sports', key: 'default' })).toBe(false);
  });
});
