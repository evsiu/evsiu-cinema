// Search edge cases (10 Dec 2026): titles typed in their own script, sequel numbers written either way, articles and marks that people
// leave out, and typos of a country word next to a genre.
import { describe, expect, it } from 'vitest';
import { normalize } from '../../shared/search/fuzzy';
import { titleKey } from '../../shared/search/text';
import { parseIntent } from '../../shared/search/intent';

describe('normalize keeps every script', () => {
  it('Korean, Japanese, Chinese and Cyrillic titles survive; Latin accents and special letters fold', () => {
    expect(normalize('기생충')).toBe('기생충');
    expect(normalize('千と千尋の神隠し')).toBe('千と千尋の神隠し');
    expect(normalize('Бригада')).toBe('бригада');
    expect(normalize('Amélie')).toBe('amelie');
    expect(normalize('Søren Straße')).toBe('soren strasse');
    expect(normalize('Ocean’s Eleven')).toBe('oceans eleven');
  });
});

describe('titleKey: the same title however it is typed', () => {
  const same = (a: string, b: string) => expect(titleKey(a)).toBe(titleKey(b));
  it('sequel numbers, parts and chapters', () => {
    same('frozen 2', 'Frozen II');
    same('godfather 2', 'The Godfather Part II');
    same('rocky 4', 'Rocky IV');
    same('oceans 11', "Ocean's Eleven");
    same('dune part 2', 'Dune: Part Two');
  });
  it('marks, spaces and a leading article', () => {
    same('walle', 'WALL·E');
    same('x men', 'X-Men');
    same('quiet place', 'A Quiet Place');
    same('mash', 'M*A*S*H');
  });
  it('different sequels stay different', () => {
    expect(titleKey('godfather 2')).not.toBe(titleKey('The Godfather Part III'));
    expect(titleKey('Toy Story')).not.toBe(titleKey('Toy Story 2'));
  });
});

describe('a typo of a country word beside a genre', () => {
  it('"koren thrillers" is Korean thrillers; a real word is never bent ("india jones")', () => {
    expect(parseIntent('koren thrillers').origins.map((o) => o.id)).toEqual(['kr']);
    expect(parseIntent('india jones').strong).toBe(false);
    expect(parseIntent('koren').strong).toBe(false);
  });
});
