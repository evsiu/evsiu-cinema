import { describe, expect, it } from 'vitest';
import { correctQuery, editDistance, fuzzyScore, normalize } from '../../shared/search/fuzzy';
import { parseQuery } from '../../shared/search/parse';
import { rankAndGroup } from '../../shared/search/rank';
import { ALL, PEOPLE, T } from './fixtures';

const run = (q: string) => rankAndGroup({ query: q, parsed: parseQuery(q, { people: PEOPLE.map((p) => p.name) }), titles: ALL, people: PEOPLE });

describe('fuzzy', () => {
  it('normalises accents, punctuation and ampersands', () => {
    expect(normalize('Fennel & Frost!')).toBe('fennel and frost');
    expect(normalize('Café  Noir')).toBe('cafe noir');
  });
  it('edit distance counts transpositions as one', () => {
    expect(editDistance('meridian', 'meridain')).toBe(1);
    expect(editDistance('ashfall', 'ashfal')).toBe(1);
    expect(editDistance('abc', 'xyz')).toBe(3);
  });
  it('scores exact > prefix > typo > unrelated', () => {
    const exact = fuzzyScore('low tide', 'Low Tide');
    const prefix = fuzzyScore('low ti', 'Low Tide');
    const typo = fuzzyScore('lwo tide', 'Low Tide');
    const none = fuzzyScore('orbit', 'Low Tide');
    expect(exact).toBe(1);
    expect(prefix).toBeGreaterThan(typo);
    expect(typo).toBeGreaterThan(0.5);
    expect(none).toBe(0);
  });
  it('ignores leading articles', () => {
    expect(fuzzyScore('long meridian', 'The Long Meridian')).toBeGreaterThan(0.9);
  });
  it('corrects query words to the vocabulary', () => {
    expect(correctQuery('hana morikwa', ['Hana Morikawa'])).toEqual({ text: 'hana morikawa', changed: true });
    expect(correctQuery('low tide', ['Low Tide']).changed).toBe(false);
  });
});

describe('rankAndGroup', () => {
  it('exact title is the top hit', () => {
    const r = run('ashfall');
    expect(r.top).toMatchObject({ type: 'title', title: { id: 'm2' } });
    expect(r.movies.find((m) => m.id === 'm2')).toBeUndefined(); // not repeated
  });
  it('typo still finds the title', () => {
    expect(run('meridain').top).toMatchObject({ type: 'title', title: { id: 'm1' } });
  });
  it('person name → person top hit', () => {
    const r = run('hana morikawa');
    expect(r.top).toMatchObject({ type: 'person', person: { id: 'p-hana' } });
  });
  it('“movies with X” returns the filmography (movies only)', () => {
    const r = run('movies with Hana Morikawa');
    expect(r.top?.type).toBe('person');
    expect(r.movies.map((m) => m.id).sort()).toEqual(['m1', 'm2']);
    expect(r.shows).toEqual([]);
    expect(r.interpretation).toBe('Movies · With Hana Morikawa');
  });
  it('“directed by X” returns directing credits', () => {
    const r = run('directed by mara okonkwo-reyes');
    expect([...r.movies, ...(r.top?.type === 'title' ? [r.top.title] : [])].map((m) => m.id).sort()).toEqual(['m1', 'm2']);
  });
  it('“90s sci-fi” filters by decade and genre', () => {
    const r = run('90s sci-fi');
    const ids = [r.top?.type === 'title' ? r.top.title.id : '', ...r.movies.map((m) => m.id)].filter(Boolean).sort();
    expect(ids).toEqual(['m3', 'm4']);
    expect(r.genres.map((g) => g.id)).toEqual(['scifi']);
  });
  it('“short comedies” keeps comedies under 95 min', () => {
    const r = run('short comedies');
    const ids = [r.top?.type === 'title' ? r.top.title.id : '', ...r.movies.map((m) => m.id)].filter(Boolean).sort();
    expect(ids).toEqual(['m5', 'm6', 'm7']);
  });
  it('“on my nas” keeps only ready titles', () => {
    const r = run('sci-fi on my nas');
    const all = [r.top?.type === 'title' ? r.top.title : null, ...r.movies, ...r.shows].filter(Boolean);
    expect(all.every((t) => t!.availability.state === 'ready')).toBe(true);
  });
  it('groups shows separately and surfaces genres', () => {
    const r = run('drama');
    expect(r.genres[0].id).toBe('drama');
    expect(r.shows.length + (r.top?.type === 'title' && r.top.title.kind === 'show' ? 1 : 0)).toBe(2);
  });
});

import { pickNamed } from '../../server/src/catalog/catalog';
describe('pickNamed (studio / keyword match)', () => {
  const cos = [{ id: 1, name: 'Ghibli Museum Shop Limited' }, { id: 10342, name: 'Studio Ghibli' }, { id: 5, name: 'Pixar' }];
  it('finds a studio by a word of its name', () => expect(pickNamed(cos, 'ghibli', true)).toBe(10342));
  it('prefers an exact name', () => expect(pickNamed(cos, 'studio ghibli', true)).toBe(10342));
  it('keywords need an exact match', () => expect(pickNamed(cos, 'ghib')).toBeUndefined());
  // TMDB lists "mecha!" (2 titles) before "mecha" (300): punctuation must not make them the same keyword
  it('prefers the name exactly as written over a punctuation twin', () => expect(pickNamed([{ id: 384065, name: 'mecha!' }, { id: 10046, name: 'mecha' }], 'mecha')).toBe(10046));
  it('still matches through punctuation when there is no literal twin', () => expect(pickNamed([{ id: 1, name: "St. Patrick's Day" }], "st patrick's day")).toBe(1));
  it('empty query matches nothing', () => expect(pickNamed(cos, '  ', true)).toBeUndefined());
});

describe('studio catalogue leads', () => {
  const doc = { ...T.meridian, id: 'd1', title: 'The Birth of Studio Ghibli', popularity: 1 };
  const film = { ...T.ashfall, id: 'f1', title: 'Spirited Away', popularity: 90 };
  it('puts the studio films ahead of titles that only mention the word', () => {
    const r = rankAndGroup({ query: 'ghibli', parsed: parseQuery('ghibli'), titles: [doc], people: [], extraTitles: [film, doc], extraFirst: true });
    // (the top-hit card may be the documentary; the list under it starts with the studio's films)
    expect(r.movies[0]!.id).toBe('f1');
  });
});
