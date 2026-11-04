import { describe, it, expect } from 'vitest';
import pct from '../fixtures/models/pct_cases.json';
import * as B from '../../shared/box-stats';
import * as P from '../../shared/percentile';
const near = (a: number | undefined, b: number, e = 1e-9) => expect(Math.abs((a as number) - b)).toBeLessThan(e);
describe('NFL passer rating (published values)', () => {
  it('Tom Brady 2016: 291/432, 3554 yds, 28 TD, 2 INT -> 112.2', () => near(B.passerRating(432, 291, 3554, 28, 2), 112.2, 0.05));
  it('Peyton Manning 2004: 336/497, 4557, 49 TD, 10 INT -> 121.1', () => near(B.passerRating(497, 336, 4557, 49, 10), 121.1, 0.05));
  it('perfect 158.3 and floor 0', () => { near(B.passerRating(20, 16, 400, 5, 0), 158.33333333333334, 1e-9); near(B.passerRating(10, 0, 0, 0, 5), 0, 1e-9); });
  it('no attempts -> undefined', () => expect(B.passerRating(0, 0, 0, 0, 0)).toBeUndefined());
});
describe('basketball', () => {
  it('TS% by hand: 30 pts, 20 FGA, 10 FTA = 30/48.8', () => near(B.trueShooting(30, 20, 10), 30 / 48.8));
  it('Curry 2015-16 per-game inputs give ~.67 (B-Ref .669; averages, not exact)', () => near(B.trueShooting(30.1, 20.2, 4.6), 0.669, 0.01));
  it('eFG% by hand', () => { near(B.effectiveFg(10, 4, 20), 0.6); expect(B.effectiveFg(1, 0, 0)).toBeUndefined(); });
  it('usage by hand: team plays 240 min; a 36-minute player taking 1/5 of the possessions per minute-share', () => {
    const t = { fga: 90, fta: 20, tov: 12, min: 240 }; const p = { fga: 18, fta: 5, tov: 2, min: 36 };
    near(B.usage(p, t), (100 * (18 + 2.2 + 2) * (240 / 5)) / (36 * (90 + 8.8 + 12)));
  });
  it('per-36 and small-sample guard', () => { near(B.perMinutes(10, 20, 36), 18); expect(B.perMinutes(3, 4, 36, 100)).toBeUndefined(); near(B.perMinutes(2, 600, 60), 0.2); });
  it('pythagorean: MLB classic 800/700 -> .5663', () => near(B.pythagorean(800, 700, 2), 640000 / 1130000, 1e-12));
  it('pythagorean symmetric', () => near(B.pythagorean(100, 100, B.PYTH_EXP.nba), 0.5));
});
describe('baseball', () => {
  it('innings are thirds', () => { expect(B.ipToOuts('6.1')).toBe(19); expect(B.ipToOuts(6.2)).toBe(20); expect(B.ipToOuts('6.3')).toBeUndefined(); expect(B.outsToIp(19)).toBe('6.1'); });
  it('ERA: 3 ER in 6.1 IP = 4.26', () => expect(B.fmt2(B.era(3, B.ipToOuts('6.1')!)!)).toBe('4.26'));
  it('ERA: 0 outs -> undefined', () => expect(B.era(2, 0)).toBeUndefined());
  it('FIP constant makes league FIP equal league ERA', () => {
    const lg = { er: 20000, outs: 3 * 43000, hr: 5500, bb: 15000, hbp: 1800, k: 40000 }; const c = B.fipConstant(lg);
    near(B.fip(lg, c), (27 * lg.er) / lg.outs, 1e-9);
  });
  it('OBP/SLG by hand', () => { near(B.obp(150, 60, 5, 500, 5), 215 / 570); near(B.slg(90, 30, 3, 27, 500), (90 + 60 + 9 + 108) / 500); });
  it('formatting: no leading zero, 3 decimals, 1.000', () => { expect(B.fmtRate3(0.3)).toBe('.300'); expect(B.fmtRate3(1)).toBe('1.000'); expect(B.fmtRate3(0.0004)).toBe('.000'); expect(B.fmtPct1(0.4567)).toBe('45.7'); expect(B.fmt2(1.005)).toBe('1.01'); });
});
describe('OPS convention', () => { it('MLB prints round(OBP)+round(SLG): .33043 + .3744 -> .704, not .705', () => { near(B.opsOfficial(0.33043, 0.3744), 0.704, 1e-12); expect(B.fmtRate3(B.opsOfficial(0.33043, 0.3744))).toBe('.704'); }); });
describe('tennis / golf / soccer', () => {
  it('return points won = opponent serve points lost', () => { near(B.tennisReturnPointsWon(80, 52), 28 / 80); near(B.tennisServePointsWon(80, 52), 0.65); });
  it('golf', () => { expect(B.toPar(272, 280)).toBe(-8); near(B.scoringAverage(2792, 40), 69.8); });
  it('goals above expected', () => near(B.goalsAboveExpected(3, 2.4), 0.6));
});
describe('percentile (matches scipy percentileofscore kind=mean on 40 random pools)', () => {
  for (const [i, c] of (pct as any[]).entries()) it(`case ${i}`, () => near(P.percentileRank(c.vals, c.v), c.mean, 1e-9));
  it('median of an odd pool is 50 and ties share the mid-rank', () => { near(P.percentileRank([1, 2, 3], 2), 50); near(P.percentileRank([1, 2, 2, 3], 2), 50); });
  it('lower-is-better flips', () => near(P.percentileRank([1, 2, 3, 4], 1, false)!, 100 - 12.5));
  it('rank labels with ties', () => { expect(P.rankLabel(P.rankOf([9, 8, 8, 5], 8)!)).toBe('T-2 of 4'); expect(P.rankLabel(P.rankOf([9, 8, 8, 5], 9)!)).toBe('1 of 4'); expect(P.rankOf([1], 2)).toBeUndefined(); });
  it('unqualified players get no bar and do not enter the pool', () => {
    const pool = [{ value: 10, sample: 500 }, { value: 20, sample: 520 }, { value: 99, sample: 10 }];
    expect(P.poolPercentile(pool, { value: 15, sample: 20 }, 100)).toBeUndefined(); near(P.poolPercentile(pool, { value: 15, sample: 500 }, 100), 50);
  });
  it('qualifier thresholds', () => { near(P.qualifier.mlbBatting(162), 502.2); near(P.qualifier.nflPassing(17), 238); });
});
