import { describe, expect, it } from 'vitest';
import { normalizeTitle, parseSpoken, pickTitle, rankTitles, spokenName, type Candidate } from '../../shared/voice-match';

const c = (id: string, kind: 'movie' | 'show', title: string, year?: number, popularity?: number, ready = true): Candidate => ({ id, kind, title, year, popularity, ready });

describe('parseSpoken', () => {
  it('strips verbs and the device phrase', () => {
    expect(parseSpoken('play Severance on the Fire TV').title).toBe('severance');
    expect(parseSpoken('Watch Dune please').title).toBe('dune');
    expect(parseSpoken('put on The Office on my tv').title).toBe('the office');
    expect(parseSpoken('I want to watch Blade Runner 2049').title).toBe('blade runner 2049');
  });
  it('keeps bare numbers in the title (1917, 2012) and takes only spoken years', () => {
    expect(parseSpoken('play 1917')).toMatchObject({ title: '1917' });
    expect(parseSpoken('play 2012').year).toBeUndefined();
    expect(parseSpoken('play dune from 1984')).toMatchObject({ title: 'dune', year: 1984 });
    expect(parseSpoken('watch the 2021 version of dune').title).toContain('dune');
  });
  it('season and episode phrases', () => {
    expect(parseSpoken('play severance season 2 episode 3')).toMatchObject({ title: 'severance', season: 2, episode: 3, mode: 'play' });
    expect(parseSpoken('watch the bear season two episode five')).toMatchObject({ title: 'the bear', season: 2, episode: 5 });
    expect(parseSpoken('play andor s1e6')).toMatchObject({ title: 'andor', season: 1, episode: 6 });
    expect(parseSpoken('play lost 3x04')).toMatchObject({ title: 'lost', season: 3, episode: 4 });
    expect(parseSpoken('play the third season of fargo')).toMatchObject({ title: 'fargo', season: 3 });
  });
  it('resume and next episode', () => {
    expect(parseSpoken('resume')).toMatchObject({ mode: 'resume', title: '' });
    expect(parseSpoken('continue watching')).toMatchObject({ mode: 'resume', title: '' });
    expect(parseSpoken('resume Severance')).toMatchObject({ mode: 'resume', title: 'severance' });
    expect(parseSpoken('play the next episode of Andor')).toMatchObject({ mode: 'next', title: 'andor' });
    expect(parseSpoken('next episode')).toMatchObject({ mode: 'next', title: '' });
    expect(parseSpoken('go back to Succession where I left off')).toMatchObject({ mode: 'resume', title: 'succession' });
  });
  it('kind hints lead or trail, never eat a title', () => {
    expect(parseSpoken('play the movie Dune')).toMatchObject({ kind: 'movie', title: 'dune' });
    expect(parseSpoken('watch Fargo the tv show')).toMatchObject({ kind: 'show', title: 'fargo' });
    expect(parseSpoken('play The Show')).toMatchObject({ title: 'the show' });
    expect(parseSpoken('play Movie')).toMatchObject({ title: 'movie' });
  });
  it('season alone means the show being watched', () => {
    expect(parseSpoken('play season 2')).toMatchObject({ mode: 'resume', season: 2, title: '' });
  });
});

describe('normalizeTitle', () => {
  it('folds case, accents, ampersands and punctuation', () => {
    expect(normalizeTitle('Amélie')).toBe('amelie');
    expect(normalizeTitle("Marvel's  Spider-Man & Friends")).toBe('marvels spider man and friends');
  });
});

describe('rankTitles / pickTitle', () => {
  const lib = [
    c('tmdb-1', 'show', 'Severance', 2022, 80),
    c('tmdb-2', 'movie', 'Dune', 2021, 120),
    c('tmdb-3', 'movie', 'Dune', 1984, 40),
    c('tmdb-4', 'movie', 'Dune: Part Two', 2024, 150),
    c('tmdb-5', 'show', 'The Office', 2005, 90),
    c('tmdb-6', 'show', 'The Office', 2001, 20),
    c('tmdb-7', 'movie', 'Star Wars: A New Hope', 1977, 60),
    c('tmdb-8', 'show', 'Star Wars: Andor', 2022, 70),
    c('tmdb-9', 'movie', 'Se7en', 1995, 50),
  ];
  it('exact beats prefix beats words beats fuzzy', () => {
    const r = rankTitles({ title: 'dune' }, lib);
    expect(r[0]!.why).toBe('exact');
    const names = r.map((x) => x.item.id);
    expect(names.indexOf('tmdb-4')).toBeGreaterThan(names.indexOf('tmdb-3'));
    expect(r.find((x) => x.item.id === 'tmdb-4')!.why).toBe('exact-base');
    expect(rankTitles({ title: 'star wars' }, lib).map((x) => x.why)).toEqual(['exact-base', 'exact-base']);
    expect(rankTitles({ title: 'new hope' }, lib)[0]!.why).toBe('words');
    expect(rankTitles({ title: 'severence' }, lib)[0]).toMatchObject({ why: 'fuzzy', item: { id: 'tmdb-1' } });
  });
  it('a unique exact title plays at once', () => {
    expect(pickTitle({ title: 'severance' }, lib)).toMatchObject({ decision: 'play', best: { item: { id: 'tmdb-1' } } });
    expect(pickTitle({ title: 'the severance' }, lib).decision).toBe('play');
  });
  it('two different titles with one name are ambiguous unless year, kind or fame decide', () => {
    const lib2 = [c('a', 'show', 'Gold', 2010, 30), c('b', 'movie', 'Gold', 2016, 30)];
    expect(pickTitle({ title: 'gold' }, lib2).decision).toBe('ambiguous');
    expect(pickTitle({ title: 'gold', kind: 'movie' }, lib2)).toMatchObject({ decision: 'play', best: { item: { id: 'b' } } });
    expect(pickTitle({ title: 'gold', year: 2010 }, lib2)).toMatchObject({ decision: 'play', best: { item: { id: 'a' } } });
    expect(pickTitle({ title: 'dune' }, lib)).toMatchObject({ decision: 'play', best: { item: { id: 'tmdb-2' } } }); // 2021 is far more popular
    expect(pickTitle({ title: 'dune', year: 1984 }, lib)).toMatchObject({ decision: 'play', best: { item: { id: 'tmdb-3' } } });
    expect(pickTitle({ title: 'the office' }, lib)).toMatchObject({ decision: 'play', best: { item: { id: 'tmdb-5' } } });
  });
  it('a season phrase prefers the show', () => {
    const lib2 = [c('a', 'show', 'Gold', 2010, 30), c('b', 'movie', 'Gold', 2016, 30)];
    expect(pickTitle({ title: 'gold', season: 1 }, lib2)).toMatchObject({ decision: 'play', best: { item: { id: 'a' } } });
  });
  it('base title beats prefix; misses are none', () => {
    expect(rankTitles({ title: 'star wars andor' }, lib)[0]?.item.id).toBe('tmdb-8');
    expect(pickTitle({ title: 'zzzz nothing' }, lib).decision).toBe('none');
    expect(pickTitle({ title: 'x' }, []).decision).toBe('none');
  });
  it('a weak fuzzy match is asked about, not played', () => {
    expect(pickTitle({ title: 'sevrance' }, lib).decision).toBe('play');
    expect(pickTitle({ title: 'offic' }, [c('o', 'show', 'Office Space', 1999)]).decision).not.toBe('play');
  });
  it('reads a title back with kind and year', () => {
    expect(spokenName(lib[1]!)).toBe('Dune, the 2021 movie');
    expect(spokenName(c('x', 'show', 'Andor'))).toBe('Andor, the series');
  });
});

describe('chooseFrom (the answer to "which one?")', () => {
  const opts = [{ kind: 'movie' as const, title: 'Dune', year: 1984 }, { kind: 'movie' as const, title: 'Dune', year: 2021 }, { kind: 'show' as const, title: 'Dune Prophecy', year: 2024 }];
  it('ordinals, numbers, year, kind', async () => {
    const { chooseFrom } = await import('../../shared/voice-match');
    expect(chooseFrom(opts, 'the first one')).toBe(0);
    expect(chooseFrom(opts, 'second')).toBe(1);
    expect(chooseFrom(opts, 'number three')).toBe(2);
    expect(chooseFrom(opts, '2021')).toBe(1);
    expect(chooseFrom(opts, 'the series')).toBe(2);
    expect(chooseFrom(opts, 'the movie')).toBe(-1); // two movies: still ambiguous
    expect(chooseFrom(opts, 'prophecy')).toBe(2);
    expect(chooseFrom(opts, 'banana')).toBe(-1);
    expect(chooseFrom(opts, '')).toBe(-1);
  });
});
