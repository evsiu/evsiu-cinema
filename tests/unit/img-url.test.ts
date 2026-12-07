import { describe, expect, it } from 'vitest';
import { imgUrl } from '../../web/src/components/imgUrl';
import { mockScoreboard } from '../../web/src/data/mock/sportsHub';

describe('imgUrl: a picture URL or nothing, never an empty <img src>', () => {
  it('drops missing, empty and blank values', () => {
    expect(imgUrl(undefined)).toBeUndefined();
    expect(imgUrl(null)).toBeUndefined();
    expect(imgUrl('')).toBeUndefined();
    expect(imgUrl('   ')).toBeUndefined();
    expect(imgUrl(' https://a.example/x.png ')).toBe('https://a.example/x.png');
  });
  it('the mock carries both shapes of team: with a logo URL and without one', () => {
    const sides = ['nba', 'nhl', 'mlb', 'eng.1'].flatMap((l) => mockScoreboard(l, undefined, Date.UTC(2026, 10, 4, 20)).games.flatMap((g) => g.sides ?? []));
    expect(sides.some((s) => !s.logo)).toBe(true);
    expect(sides.some((s) => s.logo)).toBe(true);
  });
});
