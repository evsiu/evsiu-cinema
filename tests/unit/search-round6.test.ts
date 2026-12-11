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

describe("a service's list keeps its own order across library and obtainable", async () => {
  const { buildSearchPage, docFromSummary } = await import('../../shared/search/page');
  const mk = (id: string, title: string, library: boolean) => ({
    id, kind: 'show', title, year: 2016, genres: [], overview: '', popularity: 10,
    poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' },
    availability: { state: library ? 'ready' : 'available' }, library,
  });
  it('Stranger Things (first of the list) leads a library copy further down it', () => {
    const lib = { doc: docFromSummary(mk('a', 'Godzilla Minus One', true) as never), score: 100.9, fields: ['title'] };
    const st = { doc: docFromSummary(mk('b', 'Stranger Things', false) as never), score: 101, fields: ['title'] };
    const other = { doc: docFromSummary(mk('c', 'Raw', false) as never), score: 100.5, fields: ['title'] };
    const pg = buildSearchPage({ query: { q: 'netflix' }, text: 'netflix', themes: [], libHits: [lib as never], remoteHits: [other as never, st as never], upstreamMore: false, mixed: true });
    expect(pg.items.map((i) => i.title)).toEqual(['Stranger Things', 'Godzilla Minus One', 'Raw']);
  });
});

describe('round 7: numbers as words, musicals', async () => {
  const { numberWordsToDigits } = await import('../../server/src/catalog/search-service');
  const { parseIntent } = await import('../../shared/search/intent');
  it('number words become digits, other words stay', () => {
    expect(numberWordsToDigits('thirteen going on thirty')).toBe('13 going on 30');
    expect(numberWordsToDigits('twenty one pilots')).toBe('21 pilots');
    expect(numberWordsToDigits('someone like you')).toBe('someone like you');
  });
  it('musicals lead with TMDB\'s musical tag, not the Music genre alone', () => {
    const i = parseIntent('musicals');
    expect(i.leadKeyword).toBe('musical');
    expect(i.genres).not.toContain('music');
  });
});
