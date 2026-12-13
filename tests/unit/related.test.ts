import { describe, expect, it } from 'vitest';
import { rankRelated, type RelatedInput } from '../../shared/catalog/related';
import type { Candidate } from '../../shared/catalog/merge';

let n = 100;
const C = (title: string, o: Partial<Candidate> = {}): Candidate => {
  const id = o.tmdbId ?? n++;
  return { key: `${o.kind ?? 'movie'}:${id}`, kind: 'movie', tmdbId: id, title, date: '2010-05-01', voteCount: 2000, voteAverage: 7, language: 'en', hasPoster: true, genreIds: [28, 53], ...o };
};
const base = (o: Partial<RelatedInput> = {}): RelatedInput => ({
  src: { tmdbId: 1, kind: 'movie', genreIds: [28, 53, 80], language: 'en', year: 2008 },
  recs: [], similar: [], franchise: [], keywords: [], catalogSize: 20000, people: [], sameLanguage: [], ...o,
});
const titles = (xs: Candidate[]) => xs.map((c) => c.title);

describe('rankRelated', () => {
  it('puts the franchise first in release order, drops the source itself', () => {
    const out = rankRelated(base({
      recs: [C('Self', { tmdbId: 1 }), C('Heat')],
      franchise: [C('Part Three', { date: '2012-07-20' }), C('Self', { tmdbId: 1 }), C('Part One', { date: '2005-06-15' })],
    }));
    expect(titles(out)).toEqual(['Part One', 'Part Three', 'Heat']);
  });

  it('a rare shared keyword beats a TMDB recommendation that shares nothing but a genre', () => {
    const joker = C('Joker');
    const rushHour = C('Rush Hour 2', { genreIds: [28, 35] });
    const out = rankRelated(base({
      recs: [rushHour, C('Filler', { voteCount: 3000 })],
      keywords: [{ total: 15, items: [joker] }, { total: 4000, items: [rushHour] }],
    }));
    expect(out[0]!.title).toBe('Joker');
  });

  it('never crosses animation, documentary, kids or unscripted lines', () => {
    const out = rankRelated(base({
      recs: [C('Cartoon', { genreIds: [16, 28] }), C('Doc', { genreIds: [99, 28] }), C('Family film', { genreIds: [10751, 28] }), C('Talk', { genreIds: [10767, 28] }), C('Thriller', { genreIds: [53] })],
    }));
    expect(titles(out)).toEqual(['Thriller']);
    const kids = rankRelated(base({
      src: { tmdbId: 1, kind: 'movie', genreIds: [12, 35, 10751], language: 'en' },
      recs: [C('Hobbs & Shaw', { genreIds: [28, 12, 35] }), C('Peter Rabbit', { genreIds: [12, 35, 10751] })],
    }));
    expect(titles(kids)).toEqual(['Peter Rabbit']);
  });

  it('a family title: Family alone is no shared genre, and a grown-up pick needs TMDB fans and two real genres (12 Dec live: Percy Jackson -> The Rifleman)', () => {
    const tv = (title: string, o: Partial<Candidate> = {}) => C(title, { kind: 'tv', ...o });
    const out = rankRelated(base({
      src: { tmdbId: 1, kind: 'tv', genreIds: [10759, 10765, 18, 10751], language: 'en', year: 2023 },
      recs: [
        tv('Willow', { genreIds: [10765, 10759, 18] }),
        tv('Western', { genreIds: [37, 10751] }),
        tv('Teen drama', { genreIds: [18, 9648] }),
        tv('Crime fantasy', { genreIds: [80, 10765, 10759] }),
        tv('Skeleton Crew', { genreIds: [10759, 10765, 10751] }),
      ],
      keywords: [{ total: 30, items: [tv('Grown sitcom', { genreIds: [35] })] }],
    }));
    expect(titles(out).sort()).toEqual(['Skeleton Crew', 'Willow']);
    // a children's show (Kids) never reaches for a grown-up one
    const kids = rankRelated(base({
      src: { tmdbId: 1, kind: 'tv', genreIds: [16, 35, 10751, 10762], language: 'en' },
      recs: [tv('Adult cartoon', { genreIds: [16, 35] }), tv('Preschool', { genreIds: [16, 35, 10762] })],
    }));
    expect(titles(kids)).toEqual(['Preschool']);
  });

  it('drops filler with too few votes and titles that share no genre', () => {
    const out = rankRelated(base({ recs: [C('Unknown', { voteCount: 12 }), C('Romcom', { genreIds: [10749, 35] }), C('Good', {})] }));
    expect(titles(out)).toEqual(['Good']);
  });

  it('a non-English title prefers its own language (and lets less-voted titles in that language through)', () => {
    const src = { tmdbId: 1, kind: 'tv' as const, genreIds: [80, 18], language: 'es', year: 2017 };
    const T = (title: string, o: Partial<Candidate> = {}) => C(title, { kind: 'tv', genreIds: [80, 18], ...o });
    const out = rankRelated(base({
      src,
      recs: [T('English one'), T('English two'), T('Spanish small', { language: 'es', voteCount: 30 })],
      sameLanguage: [T('Spanish big', { language: 'es', voteCount: 9000 }), T('Spanish small', { language: 'es', voteCount: 30 })],
    }));
    expect(out.slice(0, 2).map((c) => c.language)).toEqual(['es', 'es']);
    expect(titles(out)).toContain('Spanish small');
  });

  it('caps another franchise at three titles and keeps weak picks only to top up a thin row', () => {
    const out = rankRelated(base({
      keywords: [{ total: 10, items: ['Saw', 'Saw II', 'Saw III', 'Saw IV', 'Other'].map((t) => C(t)) }],
      similar: [C('Weak only')],
    }));
    expect(titles(out).filter((t) => t.startsWith('Saw'))).toHaveLength(3);
    expect(titles(out)).toContain('Weak only');
  });

  it('leaves out undated titles (announced, not out), even in the franchise', () => {
    const out = rankRelated(base({ franchise: [C('Part Four', { date: undefined })], recs: [C('Unannounced', { date: '' }), C('Heat')] }));
    expect(titles(out)).toEqual(['Heat']);
  });

  it('films and shows are not mixed', () => {
    expect(rankRelated(base({ recs: [C('A show', { kind: 'tv' })] }))).toEqual([]);
  });
});
