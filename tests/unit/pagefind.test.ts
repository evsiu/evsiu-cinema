import { describe, expect, it } from 'vitest';
import { fold, matchesAll } from '../../web/src/components/pagefind-match';

describe('page find matching', () => {
  it('ignores accents, case and punctuation', () => {
    expect(fold('Amélie')).toBe('amelie');
    expect(matchesAll('amelie', 'Amélie')).toBe(true);
    expect(matchesAll('spider man', 'Spider-Man: Homecoming')).toBe(true);
    expect(matchesAll('spider-man', 'Spider Man')).toBe(true);
    expect(matchesAll('law & order', 'Law and Order')).toBe(true);
  });
  it('every word must start a word of the title; word order does not matter', () => {
    expect(matchesAll('spid', 'Spider-Man')).toBe(true);
    expect(matchesAll('man spider', 'Spider-Man')).toBe(true);
    expect(matchesAll('pider', 'Spider-Man')).toBe(false); // mid-word is not a match (it used to be)
    expect(matchesAll('dune part', 'Dune: Part Two')).toBe(true);
    expect(matchesAll('dune batman', 'Dune: Part Two')).toBe(false);
  });
  it('an empty query matches everything', () => expect(matchesAll('  ', 'Anything')).toBe(true));
});
