// Round 5 (live eval after PR 152): regional dramas never list variety shows or cartoons, romcoms lead with TMDB's own tag.
import { describe, expect, it } from 'vitest';
import { parseIntent, satisfies } from '../../shared/search/intent';
import { matchEntity } from '../../shared/search/entities';

describe('a regional drama is scripted, dramas first', () => {
  it('kdrama never lists Running Man (Comedy + Reality) or an anime; Reply 1988 (Comedy) stays', () => {
    const kd = parseIntent('kdrama');
    expect(kd.leadGenre).toBeUndefined();
    expect(kd.preferKind).toBe('show');
    expect(satisfies({ kind: 'show', year: 2010, genres: ['Comedy', 'Reality'], language: 'ko' }, kd)).toBe(false);
    expect(satisfies({ kind: 'show', year: 2010, genres: ['Comedy', 'Talk'], language: 'ko' }, kd)).toBe(false);
    expect(satisfies({ kind: 'show', year: 2010, genres: ['Animation', 'Comedy'], language: 'ja' }, parseIntent('jdrama'))).toBe(false);
    expect(satisfies({ kind: 'show', year: 2015, genres: ['Comedy'], language: 'ko' }, kd)).toBe(true);
  });
  it('dizi and lakorn read the same way', () => {
    for (const q of ['dizi', 'lakorn', 'turkish drama']) expect(parseIntent(q).notTvGenres, q).toContain(10764);
  });
});

describe('romcom', () => {
  it('films first, never a cartoon or an action film (Shrek 2, The Mask)', () => {
    for (const q of ['romcom', 'romantic comedies', 'rom com']) {
      const i = parseIntent(q);
      expect(i.preferKind, q).toBe('movie');
      expect(satisfies({ kind: 'movie', year: 2004, genres: ['Animation', 'Comedy', 'Romance'] }, i), q).toBe(false);
      expect(satisfies({ kind: 'movie', year: 2018, genres: ['Comedy', 'Romance'] }, i), q).toBe(true);
    }
  });
});

describe('a studio brand reads what it released too', () => {
  it('A24 is a studio (Wikidata adds Hereditary and Midsommar, which it distributed)', () => {
    expect(matchEntity('a24')?.studio).toBe(true);
    expect(matchEntity('star wars')?.studio).toBeFalsy();
  });
});
