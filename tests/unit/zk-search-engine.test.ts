// Search engine (shared/search): normalisation, stemming, synonyms, prefix + fuzzy matching, theme expansion, paging-free completeness.
import { describe, expect, it } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { SearchIndex, compileQuery, suggestThemes, type SearchDoc } from '../../shared/search/engine';
import { fold, queryTerms, stem, words } from '../../shared/search/text';
import { THEMES, matchThemes, themeById, themesInSeason } from '../../shared/search/themes';

const ref = (id: string, title: string): TitleSummary => ({ id, kind: 'movie', title, year: 2000, genres: [], overview: '', poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' }, availability: { state: 'ready' } });
const doc = (id: string, title: string, o: Partial<SearchDoc> = {}): SearchDoc => ({ id, kind: 'movie', title, genres: [], year: 2000, library: true, ref: ref(id, title), ...o });

describe('text folding', () => {
  it('is case, accent and punctuation insensitive', () => {
    expect(fold('Amélie')).toBe('amelie');
    expect(fold("Schindler's List")).toBe('schindlers list');
    expect(fold('Spider-Man: Far From Home')).toBe('spider man far from home');
    expect(fold('Fast & Furious')).toBe('fast and furious');
    expect(words('Zoë')).toEqual(words('zoe'));
  });
  it('stems plurals and verb endings consistently on both sides', () => {
    expect(stem('zombies')).toBe(stem('zombie'));
    expect(stem('heists')).toBe(stem('heist'));
    expect(stem('christmases')).toBe(stem('christmas'));
    expect(stem('running')).toBe(stem('run'));
    expect(stem('kisses')).toBe(stem('kiss'));
    expect(stem('movies')).toBe(stem('movie'));
  });
  it('maps synonyms: xmas = christmas, sci-fi = science fiction, rom com = romantic comedy', () => {
    expect(words('Xmas')).toEqual(words('Christmas'));
    expect(words('sci-fi')).toEqual(words('science fiction'));
    expect(words('rom com')).toEqual(words('romantic comedy'));
    expect(words('World War 2')).toEqual(words('WWII'));
  });
  it('drops stop words from a query unless nothing else is left', () => {
    expect(queryTerms('the best christmas movies')).toEqual(['christmas']);
    expect(queryTerms('the')).toEqual(['the']);
  });
});

describe('SearchIndex: fields', () => {
  const idx = new SearchIndex([
    doc('a', 'Silent Night Talks', { overview: 'A family spends Christmas apart.' }),
    doc('b', 'The Gingerbread Pact', { tags: ['Christmas'] }),
    doc('c', 'Frost Road', { keywords: ['christmas'], genres: ['Drama'] }),
    doc('d', 'Winter Light', { tagline: 'Merry Xmas, Ebenezer' }),
    doc('e', 'Quiet Harbor', { people: ['Hana Morikawa'], studios: ['Northlight Pictures'] }),
    doc('f', 'Gift Wrapped', { genres: ['Holiday'] }),
    doc('g', 'Unrelated Heist Film', { overview: 'A crew cracks a vault.' }),
  ]);
  it('finds a word in title, overview, tags, keywords and tagline (and synonyms)', () => {
    const ids = idx.search('christmas').map((h) => h.doc.id).sort();
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'f']);
  });
  it('reports which fields matched', () => {
    const h = idx.search('christmas').find((x) => x.doc.id === 'b')!;
    expect(h.fields).toContain('tags');
    expect(idx.search('christmas').find((x) => x.doc.id === 'a')!.fields).toContain('overview');
  });
  it('finds cast and studio', () => {
    expect(idx.search('hana morikawa').map((h) => h.doc.id)).toEqual(['e']);
    expect(idx.search('northlight').map((h) => h.doc.id)).toEqual(['e']);
  });
  it('requires every word (any field) and ranks title matches first', () => {
    const r = idx.search('quiet harbor hana');
    expect(r.map((h) => h.doc.id)).toEqual(['e']);
  });
  it('prefix: "chris" finds christmas titles, "silen" the title', () => {
    expect(idx.search('silen').map((h) => h.doc.id)).toContain('a');
    expect(idx.search('chris').length).toBeGreaterThan(0);
  });
  it('typo tolerant: "chrismas", "gingerbred", "morikwa"', () => {
    expect(idx.search('gingerbred').map((h) => h.doc.id)).toContain('b');
    expect(idx.search('morikwa').map((h) => h.doc.id)).toContain('e');
    expect(idx.search('chrismas').map((h) => h.doc.id)).toContain('b');
  });
  it('plural / stem: "heists" finds a heist title, "talk" finds "Talks"', () => {
    expect(idx.search('heists').map((h) => h.doc.id)).toContain('g');
    expect(idx.search('talk').map((h) => h.doc.id)).toContain('a');
  });
  it('accent / case / punctuation insensitive on the doc side too', () => {
    const i2 = new SearchIndex([doc('x', 'Amélie'), doc('y', "Schindler's List")]);
    expect(i2.search('AMELIE').map((h) => h.doc.id)).toEqual(['x']);
    expect(i2.search('schindlers list').map((h) => h.doc.id)).toEqual(['y']);
    expect(i2.search("schindler's").map((h) => h.doc.id)).toEqual(['y']);
  });
  it('does not drop a title for lacking an image or date (year 0)', () => {
    const i2 = new SearchIndex([doc('z', 'Lost Reel', { year: 0 })]);
    expect(i2.search('lost reel')).toHaveLength(1);
  });
  it('did you mean', () => {
    expect(idx.didYouMean('gingerbread pakt')).toBe('gingerbread pact');
    expect(idx.didYouMean('gingerbread pact')).toBeNull();
  });
  it('a result list is never truncated by the engine', () => {
    const many = new SearchIndex(Array.from({ length: 500 }, (_, i) => doc(`m${i}`, `Christmas Story ${i}`)));
    expect(many.search('christmas')).toHaveLength(500);
  });
});

describe('themes', () => {
  it('ships 60+ themes with unique ids, valid relations and windows', () => {
    expect(THEMES.length).toBeGreaterThanOrEqual(60);
    const ids = new Set(THEMES.map((t) => t.id));
    expect(ids.size).toBe(THEMES.length);
    for (const t of THEMES) {
      expect(t.strong.length, t.id).toBeGreaterThan(0);
      for (const r of t.related ?? []) expect(ids.has(r), `${t.id} → ${r}`).toBe(true);
      if (t.season && 'from' in t.season) { expect(t.season.from).toMatch(/^\d\d-\d\d$/); expect(t.season.to).toMatch(/^\d\d-\d\d$/); }
      if (t.season && 'event' in t.season) expect(t.season.before + t.season.after, t.id).toBeGreaterThanOrEqual(0);
    }
    expect(themeById('christmas')!.keywordIds).toContain(207317);
  });
  it('covers the requested holidays / moods / occasions', () => {
    for (const q of ['christmas', 'halloween', 'thanksgiving', 'valentines', 'easter', 'new year', 'hanukkah', 'diwali', 'lunar new year', 'fourth of july', 'summer vacation', 'road trip', 'heist', 'time travel', 'space', 'zombie', 'cozy', 'feel good', 'date night', 'family night', 'kids', 'true crime', 'based on a true story', 'sports movies', 'coming of age', 'holiday', 'rom-com', 'cult classics', 'mind-bending', 'underdog', 'revenge', 'musicals', 'war', 'disaster', 'superhero', 'noir', 'slasher', 'whodunit']) {
      expect(matchThemes(q).length, q).toBeGreaterThan(0);
    }
  });
  it('resolves aliases, typos and prefixes to the right theme first', () => {
    expect(matchThemes('xmas')[0]!.theme.id).toBe('christmas');
    expect(matchThemes('christmas movies')[0]!.theme.id).toBe('christmas');
    expect(matchThemes('chrismas')[0]!.theme.id).toBe('christmas');
    expect(matchThemes('hallo')[0]!.theme.id).toBe('halloween');
    expect(matchThemes('4th of july')[0]!.theme.id).toBe('fourth-of-july');
    expect(matchThemes('rom com')[0]!.theme.id).toBe('romcom');
    expect(matchThemes('scifi')[0]!.theme.id).toBe('sci-fi');
    expect(matchThemes('zombies')[0]!.theme.id).toBe('zombie');
  });
  it('christmas expands to xmas, santa, nativity, tags, keywords and the Holiday genre', () => {
    const idx = new SearchIndex([
      doc('t1', 'Xmas Eve Express'), doc('t2', 'Santa vs. the Snowplow'), doc('t3', 'Bethlehem Night', { overview: 'The nativity as told by the innkeeper.' }),
      doc('t4', 'Plain Name', { tags: ['Christmas'] }), doc('t5', 'Gift Wrapped', { genres: ['Holiday'] }), doc('t6', 'Reindeer Road'), doc('t7', 'A Walk in the Snow'),
      doc('t8', 'Via TMDB', { themes: ['christmas'] }), doc('t9', 'A Long Overview', { overview: 'There was snow, and a very long winter, and a walk to town. Nothing else.' }), doc('t10', 'Tax Season'),
    ]);
    const ids = idx.search('christmas').map((h) => h.doc.id);
    for (const id of ['t1', 't2', 't3', 't4', 't5', 't6', 't8']) expect(ids, id).toContain(id);
    // weak words ("snow") do not qualify a title through its overview alone, nor a title that merely has snow in its name? title counts
    expect(ids).not.toContain('t9');
    expect(ids).not.toContain('t10');
  });
  it('a theme plus a word narrows: "christmas heist"', () => {
    const idx = new SearchIndex([doc('1', 'Xmas Heist', { overview: 'A crew robs a bank on Christmas Eve.' }), doc('2', 'Christmas Crossing'), doc('3', 'Vault Job', { overview: 'A heist.' })]);
    expect(idx.search('christmas heist').map((h) => h.doc.id)).toEqual(['1']);
  });
  it('compileQuery: unknown words are plain clauses; themes can be switched off', () => {
    expect(compileQuery('quiet harbor').clauses).toHaveLength(2);
    expect(compileQuery('christmas', { themes: false }).clauses[0]!.alts).toHaveLength(1);
  });
  it('suggests related themes for a vague query', () => {
    expect(suggestThemes('holiday cheer').map((t) => t.id)).toContain('holiday');
    expect(suggestThemes('xmas', 8, [themeById('christmas')!]).map((t) => t.id)).toContain('winter');
  });
  it('seasonal windows: Christmas from mid-November, Halloween in October, wrap-around windows', () => {
    const ids = (m: number, d: number) => themesInSeason(new Date(Date.UTC(2026, m - 1, d, 19))).map((t) => t.id); // noon in Phoenix
    expect(ids(11, 28)).toContain('christmas');
    expect(ids(11, 20)).not.toContain('christmas'); // opens 25 Nov, like the Christmas collection
    expect(ids(11, 10)).not.toContain('christmas');
    expect(ids(10, 20)).toContain('halloween');
    expect(ids(12, 28)).toContain('new-year');
    expect(ids(1, 1)).toContain('new-year');
    expect(ids(1, 2)).not.toContain('new-year'); // leaves with its card, the day after
    expect(ids(7, 3)).toContain('fourth-of-july');
    expect(themesInSeason(new Date(Date.UTC(2026, 9, 20, 19)), { kids: true }).map((t) => t.id)).toContain('halloween');
  });
});
