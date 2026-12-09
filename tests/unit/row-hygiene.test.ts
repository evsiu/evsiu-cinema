import { describe, expect, it } from 'vitest';
import { categoryHygiene, currentNow } from '../../shared/catalog/plan';
import { CATEGORIES } from '../../shared/catalog/services';
import type { Candidate } from '../../shared/catalog/merge';

const cat = (id: string) => CATEGORIES.find((c) => c.id === id)!;
const C = (kind: 'movie' | 'tv', genreIds: number[], o: Partial<Candidate> = {}): Candidate => ({ key: `${kind}:${genreIds.join('')}`, kind, title: 'x', hasPoster: true, genreIds, ...o });

describe('category rows show only what belongs there', () => {
  it('talk and news shows stay out of Comedy, Drama and Family', () => {
    expect(categoryHygiene(cat('comedy'))(C('tv', [35, 10767]))).toBe(false); // The Tonight Show
    expect(categoryHygiene(cat('comedy'))(C('tv', [35]))).toBe(true);
    expect(categoryHygiene(cat('reality'))(C('tv', [10764, 10767]))).toBe(true);
  });
  it('Family & Kids series: kids or family animation only, never game shows', () => {
    const fam = categoryHygiene(cat('family'));
    expect(fam(C('tv', [35, 10751]))).toBe(false); // Frasier, Bewitched
    expect(fam(C('tv', [10764, 10751]))).toBe(false); // Jeopardy!
    expect(fam(C('tv', [16, 10762]))).toBe(true); // Peppa Pig
    expect(fam(C('tv', [16, 10751]))).toBe(true);
    expect(fam(C('movie', [35, 10751]))).toBe(true); // Home Alone
  });
  it('International leaves Japanese animation to the Anime row', () => {
    expect(categoryHygiene(cat('international'))(C('tv', [16, 10759], { language: 'ja' }))).toBe(false);
    expect(categoryHygiene(cat('international'))(C('tv', [18], { language: 'ko' }))).toBe(true);
  });
});

describe('a Top 10 is what is watched now', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  it('keeps trending, charted or recent titles and drops all-time catalogue', () => {
    const ok = currentNow(now, new Set(['tv:1']), new Set(['movie:2']));
    expect(ok(C('tv', [80], { key: 'tv:1', date: '2005-09-22' }))).toBe(true); // trending this week
    expect(ok(C('movie', [18], { key: 'movie:2', date: '1946-12-20' }))).toBe(true); // on the official chart
    expect(ok(C('tv', [80], { key: 'tv:3', date: '2025-10-01' }))).toBe(true); // new
    expect(ok(C('tv', [80], { key: 'tv:4', date: '2005-09-22' }))).toBe(false); // Criminal Minds by popularity alone
  });
});
