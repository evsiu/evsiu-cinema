// "casablanca 1942" found nothing (10 Dec): the year became an exact-year filter, and TMDB lists Casablanca as 1943 (its wide release).
// A title with a year is that title's search, with the films from about that year first.
import { describe, expect, it } from 'vitest';
import type { SearchPage, TitleSummary } from '../../shared/types';
import { parseQuery } from '../../shared/search/parse';
import { titleYear, yearFirst } from '../../server/src/catalog/catalog';

const t = (id: string, title: string, year: number) => ({ id, title, year, kind: 'movie' }) as unknown as TitleSummary;
const page = (items: TitleSummary[]): SearchPage => ({ query: 'q', total: items.length, page: 1, pageSize: 60, hasMore: false, counts: { all: items.length, movies: items.length, shows: 0, library: 0, available: 0 }, items, top: { type: 'title', title: items[0]! }, sources: { library: 0, obtainable: items.length, complete: true } });

describe('a title and its year', () => {
  it('reads "title YEAR" as the title search with a year hint', () => {
    expect(titleYear(parseQuery('casablanca 1942'))).toEqual({ text: 'casablanca', year: 1942 });
    expect(titleYear(parseQuery('The Matrix (1999)'))).toEqual({ text: 'The Matrix', year: 1999 });
    expect(titleYear(parseQuery('dune 2021'))).toEqual({ text: 'dune', year: 2021 });
  });
  it('leaves real filters alone', () => {
    for (const q of ['1999', 'action 1995', '90s action', 'movies from the 80s', 'comedies since 2010']) expect(titleYear(parseQuery(q))).toBeNull();
  });
  it('puts the films from about that year first, and the top hit on that film', () => {
    const pg = yearFirst(page([t('a', 'Dune', 1984), t('b', 'Dune: Part Two', 2024), t('c', 'Dune', 2021)]), 2021);
    expect(pg.items.map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(pg.top?.type === 'title' && pg.top.title.id).toBe('c');
    // one year off still counts (premiere vs wide release)
    expect(yearFirst(page([t('x', 'Other', 1990), t('c', 'Casablanca', 1943)]), 1942).items[0]!.id).toBe('c');
  });
});
