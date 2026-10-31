import { describe, expect, it } from 'vitest';
import { rankRelated } from '../../shared/catalog/related';
import type { TitleSummary } from '../../shared/types';

const T = (id: string, title: string, o: Partial<TitleSummary> = {}): TitleSummary =>
  ({ id, kind: 'movie', title, year: 2010, genres: ['Drama'], score: 7, poster: { kind: 'url', url: '/x' }, availability: { state: 'ondemand' }, ...o }) as unknown as TitleSummary;

describe('rankRelated', () => {
  it('drops the source, prefers shared genres and titles in both lists, caps a franchise at three', () => {
    const src = { id: 'tmdb-movie-1', genres: ['Animation', 'Family'], year: 2010, kind: 'movie' as const };
    const recs = [
      T('tmdb-movie-1', 'Self', { genres: ['Animation'] }),
      T('a', 'Cars One', { genres: ['Action'] }), T('b', 'Cars Two', { genres: ['Action'] }), T('c', 'Cars Three', { genres: ['Action'] }), T('d', 'Cars Four', { genres: ['Action'] }),
      T('e', 'Up', { genres: ['Animation', 'Family'], score: 8.3 }),
    ];
    const out = rankRelated(src, recs, [T('e', 'Up', { genres: ['Animation', 'Family'], score: 8.3 })]);
    expect(out.map((t) => t.id)).not.toContain('tmdb-movie-1');
    expect(out[0]!.id).toBe('e');
    expect(out.filter((t) => t.title.startsWith('Cars'))).toHaveLength(3);
  });
});
