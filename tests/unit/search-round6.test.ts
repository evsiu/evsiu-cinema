import { describe, expect, it } from 'vitest';
import { nearEntity } from '../../shared/search/entities';

describe('search round 6: a studio typed a letter off', () => {
  it('finds the entity one slip away', () => {
    expect(nearEntity('studio gibli')?.id).toBe('ghibli');
    expect(nearEntity('dremworks')?.id).toBe('dreamworks');
    expect(nearEntity('lucasflim')?.id).toBe('lucasfilm');
  });
  it('never for an exact name or a short word', () => {
    expect(nearEntity('studio ghibli')).toBeUndefined();
    expect(nearEntity('hbo')).toBeUndefined();
    expect(nearEntity('a24')).toBeUndefined();
    expect(nearEntity('bat')).toBeUndefined();
  });
});

import { seasonless } from '../../server/src/catalog/search-service';
import { SpellDict } from '../../shared/search/spell';

describe('a series with its season or country', () => {
  it('reads the series name', () => {
    expect(seasonless('stranger things 4')).toBe('stranger things');
    expect(seasonless('Stranger Things season 4')).toBe('Stranger Things');
    expect(seasonless('the office us')).toBe('the office');
    expect(seasonless('the office')).toBeNull();
    expect(seasonless('1917')).toBeNull();
  });
});

describe('initials of a well-known title', () => {
  it('got is Game of Thrones, twd The Walking Dead; obscure ones are not used', () => {
    const d = new SpellDict();
    d.add('Game of Thrones', 300);
    d.add('The Walking Dead', 150);
    d.add('Grand Old Tales', 2);
    d.add('Tiny Wee Ducks', 1);
    expect(d.acronym('got')).toBe('Game of Thrones');
    expect(d.acronym('twd')).toBe('The Walking Dead');
    expect(d.acronym('xyz')).toBeNull();
    d.add('Tiny Wee Dogs', 400);
    expect(d.acronym('twd')).toBe('Tiny Wee Dogs');
  });
});

import { leetReadings } from '../../shared/search/spell';
describe('a title with a digit for a letter', () => {
  it('se7en reads seven; "seven" proposes Se7en', () => {
    expect(leetReadings('se7en')).toContain('seven');
    expect(leetReadings('m3gan')).toContain('megan');
    const d = new SpellDict();
    d.add('Se7en', 20);
    d.add('Seven Sins', 1);
    expect(d.correct('seven')?.text).toBe('Se7en');
  });
});
