import { describe, it, expect } from 'vitest';
import pct from '../fixtures/models/pct_cases.json';
import * as B from '../../shared/box-stats';
import * as P from '../../shared/percentile';
const near = (a: number | undefined, b: number, e = 1e-9) => expect(Math.abs((a as number) - b)).toBeLessThan(e);
describe('OPS convention', () => { it('MLB prints round(OBP)+round(SLG): .33043 + .3744 -> .704, not .705', () => { near(B.opsOfficial(0.33043, 0.3744), 0.704, 1e-12); }); });
describe('percentile (matches scipy percentileofscore kind=mean on 40 random pools)', () => {
  for (const [i, c] of (pct as any[]).entries()) it(`case ${i}`, () => near(P.percentileRank(c.vals, c.v), c.mean, 1e-9));
  it('median of an odd pool is 50 and ties share the mid-rank', () => { near(P.percentileRank([1, 2, 3], 2), 50); near(P.percentileRank([1, 2, 2, 3], 2), 50); });
  it('lower-is-better flips', () => near(P.percentileRank([1, 2, 3, 4], 1, false)!, 100 - 12.5));
  it('competition rank with ties', () => { expect(P.rankOf([9, 8, 8, 5], 8)).toEqual({ rank: 2, tied: true, of: 4 }); expect(P.rankOf([9, 8, 8, 5], 9)).toEqual({ rank: 1, tied: false, of: 4 }); expect(P.rankOf([1, 2, 3], 1, false)!.rank).toBe(1); expect(P.rankOf([1], 2)).toBeUndefined(); });
});
