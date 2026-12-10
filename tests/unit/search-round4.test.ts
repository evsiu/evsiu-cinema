// Round 4 of search accuracy: one surname, abbreviations, spelt-out titles, foreign titles, sound-alike typos, a holiday's sibling tags.
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpellDict } from '../../shared/search/spell';
import { expandAbbreviations, queryLanguage, titleKey } from '../../shared/search/text';
import { cleanTitleQuery } from '../../server/src/catalog/catalog';
import { KeywordStore, namesPerson } from '../../server/src/catalog/search-service';

describe('a person named by part of their name', () => {
  it('every typed word is (the start of) one of their names', () => {
    expect(namesPerson('nolan', 'Christopher Nolan')).toBe(true);
    expect(namesPerson('leo dicaprio', 'Leonardo DiCaprio')).toBe(true);
    expect(namesPerson('tom han', 'Tom Hanks')).toBe(true);
    expect(namesPerson('denzel', 'Denzel Washington')).toBe(true);
  });
  it('never a title that only shares a word', () => {
    expect(namesPerson('the godfather', 'Francis Ford Coppola')).toBe(false);
    expect(namesPerson('tom and jerry', 'Tom Hanks')).toBe(false);
  });
});

describe('how a title is written', () => {
  it('abbreviations spelt out ("dr strange" is Doctor Strange)', () => {
    expect(expandAbbreviations('dr strange')).toBe('doctor strange');
    expect(expandAbbreviations('Mr. Bean')).toBe('mister Bean');
    expect(titleKey('dr strange')).toBe(titleKey('Doctor Strange'));
  });
  it('letters with marks between them are one word ("m*a*s*h" is M*A*S*H)', () => {
    expect(cleanTitleQuery('m*a*s*h')).toBe('mash');
    expect(cleanTitleQuery('m.a.s.h.')).toBe('mash');
    expect(cleanTitleQuery('mash')).toBeNull();
  });
  it('the language a title is typed in, from its little words', () => {
    expect(queryLanguage('el padrino')).toBe('es-MX');
    expect(queryLanguage('les intouchables')).toBe('fr-FR');
    expect(queryLanguage('the godfather')).toBeNull();
    expect(queryLanguage('padrino')).toBeNull(); // one word says nothing
  });
});

describe('spelling: how a word sounds, and a title still being typed', () => {
  const d = new SpellDict();
  for (const [t, p] of [['Inception', 60], ['Interstellar', 80], ['Interest', 2], ['The Boys', 90], ['Boyz n the Hood', 20]] as const) d.add(t, p);
  it('a sound-alike spelling ("incepshun")', () => {
    expect(d.correct('incepshun')?.text.toLowerCase()).toBe('inception');
  });
  it('the start of a long word completes to the title, not a near word ("interste")', () => {
    expect(d.correct('interste')?.text.toLowerCase()).toBe('interstellar');
  });
});

describe('a holiday\'s sibling TMDB tags', () => {
  it('"diwali festival" joins "diwali" (Monkey Man carries only that one); "easter egg" never joins Easter', async () => {
    const store = new KeywordStore(join(mkdtempSync(join(tmpdir(), 'kw-')), 'k.json'));
    const list = async (n: string) => (n === 'diwali'
      ? [{ id: 289363, name: 'diwali' }, { id: 373142, name: 'diwali festival' }, { id: 8052, name: 'kigali' }]
      : [{ id: 1, name: 'easter' }, { id: 2, name: 'easter egg' }, { id: 3, name: 'easter sunday' }]);
    expect(await store.occasions('diwali', list)).toEqual([373142]);
    expect(await store.occasions('easter', list)).toEqual([]);
    // kept: asked once
    expect(await store.occasions('diwali', async () => { throw new Error('asked twice'); })).toEqual([373142]);
  });
});
