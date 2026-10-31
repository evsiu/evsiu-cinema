import { describe, expect, it } from 'vitest';
import { facetRows, poolOf } from '../../shared/catalog/facets';
import type { Row, TitleSummary } from '../../shared/types';

const T = (n: number, o: Partial<TitleSummary> = {}): TitleSummary =>
  ({ id: `t${n}`, kind: 'movie', title: `T${n}`, year: 2000 + (n % 25), genres: n % 2 ? ['Animation', 'Family'] : ['Comedy'], cert: n % 3 ? 'PG' : 'R', runtimeMin: 80 + (n % 80), score: 5 + (n % 5), popularity: n, overview: '', poster: { kind: 'none' }, backdrop: { kind: 'none' }, availability: { state: 'unknown' }, ...o }) as unknown as TitleSummary;

describe('facets', () => {
  const titles = Array.from({ length: 40 }, (_, i) => T(i));
  const base: Row = { id: 'c-pixar', title: 'Pixar', layout: 'poster', items: titles.map((title) => ({ title })) };
  it('pools unique titles and cuts shelves with enough titles each, never repeating the page', () => {
    const rows = facetRows(poolOf([base, base]), [base], 2026);
    expect(poolOf([base, base])).toHaveLength(40);
    const ids = rows.map((r) => r.id);
    expect(ids).toContain('facet-top-rated');
    expect(ids).toContain('facet-genre-animation');
    expect(ids).toContain('facet-family');
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of rows) {
      expect(r.items.length).toBeGreaterThanOrEqual(4);
      expect(r.items.length).toBeLessThanOrEqual(30);
    }
  });
  it('a tiny pool makes no shelves; Movies/Series only when both kinds have enough', () => {
    expect(facetRows(titles.slice(0, 8).map((t) => t), [])).toEqual([]);
    expect(facetRows(titles, [], 2026).some((r) => r.id === 'facet-series')).toBe(false);
    const mixed = titles.map((t, i) => (i % 2 ? { ...t, kind: 'show' as const } : t));
    expect(facetRows(mixed, [], 2026).map((r) => r.id)).toEqual(expect.arrayContaining(['facet-movies', 'facet-series']));
  });
});
