import { describe, it, expect } from 'vitest';
import fx from '../fixtures/models/model_cases.json';
import * as M from '../../server/src/sports/models';
const near = (a: number, b: number, e = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(e);
const F = fx as any;
describe('normCdf vs scipy', () => { for (const c of F.cdf) it(`x=${c.x.toFixed(2)}`, () => near(M.normCdf(c.x), c.p, 1e-13)); });
describe('python/TS equivalence', () => {
  F.nba.forEach((c: any, i: number) => it(`nba ${i}`, () => near(M.wpNba(c.diff, c.t, c.sp ?? undefined), c.p, 1e-10)));
  F.nfl.forEach((c: any, i: number) => it(`nfl ${i}`, () => near(M.wpNfl(c.s), c.p, 1e-12)));
  F.nhl.forEach((c: any, i: number) => it(`nhl ${i}`, () => near(M.wpNhl(c.diff, c.m, c.pre ?? undefined), c.p, 1e-9)));
  F.mlb.forEach((c: any, i: number) => it(`mlb ${i}`, () => near(M.wpMlb(c.inn, c.top, c.outs, c.bases, c.diff), c.p, 1e-12)));
  F.soccer.forEach((c: any, i: number) => it(`soccer ${i}`, () => { const r = M.wpSoccer(c.m, c.diff); c.p.forEach((v: number, j: number) => near(r[j]!, v, 1e-9)); near(r[0] + r[1] + r[2], 1, 1e-9); }));
  F.xgs.forEach((c: any, i: number) => it(`xg soccer ${i}`, () => near(M.xgSoccer(c.s), c.p, 1e-12)));
  F.xgn.forEach((c: any, i: number) => it(`xg nhl ${i}`, () => near(M.xgNhl(c.s), c.p, 1e-12)));
});
describe('behavioural properties (what a user would notice)', () => {
  it('NBA: more lead -> higher; less time with a lead -> higher; symmetric tie near 50%', () => {
    expect(M.wpNba(10, 24)).toBeGreaterThan(M.wpNba(5, 24)); expect(M.wpNba(5, 2)).toBeGreaterThan(M.wpNba(5, 24)); expect(Math.abs(M.wpNba(0, 24, 0) - 0.5)).toBeLessThan(0.1);
    expect(M.wpNba(0, 0, undefined)).toBeGreaterThan(0.4); expect(M.wpNba(15, 0.5)).toBeGreaterThan(0.99);
  });
  it('NBA: a home favourite is more likely to win at tip-off than an underdog', () => expect(M.wpNba(0, 48, -8)).toBeGreaterThan(M.wpNba(0, 48, 8)));
  it('NHL: terminal states', () => { expect(M.wpNhl(1, 0)).toBe(1); expect(M.wpNhl(-1, 0)).toBe(0); expect(M.wpNhl(0, 0)).toBeGreaterThan(0.3); expect(M.wpNhl(0, 0)).toBeLessThan(0.7); });
  it('MLB: bottom 9th home leads -> game over-ish; bases loaded helps the batting team', () => {
    expect(M.wpMlb(9, false, 2, 0, 3)).toBeGreaterThan(0.95); expect(M.wpMlb(9, false, 0, 7, 0)).toBeGreaterThan(M.wpMlb(9, false, 2, 0, 0));
    expect(M.wpMlb(9, true, 0, 7, 0)).toBeLessThan(M.wpMlb(9, true, 2, 0, 0));
  });
  it('soccer: 1-0 at 85 min is much better than at 10 min; level at 90 -> mostly a draw', () => { expect(M.wpSoccer(85, 1)[0]).toBeGreaterThan(M.wpSoccer(10, 1)[0]); expect(M.wpSoccer(89.9, 0)[1]).toBeGreaterThan(0.8); expect(M.wpSoccer(90, 1)[0]).toBeGreaterThan(0.9); });
  it('soccer: sums to 1 across minute/diff grid', () => { for (let m = 0; m <= 95; m += 5) for (let d = -4; d <= 4; d++) { const r = M.wpSoccer(m, d); near(r[0] + r[1] + r[2], 1, 1e-9); r.forEach((v) => { expect(v).toBeGreaterThanOrEqual(-1e-12); expect(v).toBeLessThanOrEqual(1 + 1e-12); }); } });
  it('xG: closer and central is better; header worse; penalty fixed', () => {
    const base = { head: false, penalty: false, freeKick: false, corner: false, counter: false };
    expect(M.xgSoccer({ x: 110, y: 40, ...base })).toBeGreaterThan(M.xgSoccer({ x: 90, y: 40, ...base })); expect(M.xgSoccer({ x: 110, y: 40, ...base })).toBeGreaterThan(M.xgSoccer({ x: 110, y: 60, ...base }));
    expect(M.xgSoccer({ x: 110, y: 40, ...base, head: true })).toBeLessThan(M.xgSoccer({ x: 110, y: 40, ...base })); expect(M.xgSoccer({ x: 108, y: 40, ...base, penalty: true })).toBeGreaterThan(0.7);
    const nb = { attackRight: true, shotType: 'wrist', powerPlay: false, shortHanded: false, rebound: false }; expect(M.xgNhl({ x: 80, y: 0, ...nb })).toBeGreaterThan(M.xgNhl({ x: 40, y: 0, ...nb }));
  });
});
describe('Elo', () => {
  it('equal teams: home expected 50% at diff 0, ~64% at +100 hfa', () => { near(M.eloExpected(0), 0.5); near(M.eloExpected(100), 0.6401, 1e-4); });
  it('zero-sum update, home win by 10 vs by 1 (538 MOV): bigger win moves more', () => {
    const o = { K: 20, hfa: 48, mov: '538' as const }; const [a, b] = M.eloUpdate(1500, 1500, 24, 14, o); const [c, d] = M.eloUpdate(1500, 1500, 15, 14, o); near(a + b, 3000, 1e-9); expect(a - 1500).toBeGreaterThan(c - 1500);
  });
  it('display never shows 0% or 100% for an undecided game', () => { expect(M.showPct(0.9996)).toBe('99%'); expect(M.showPct(0.0001)).toBe('1%'); expect(M.showPct(1, true)).toBe('100%'); });
});
describe('runtime (target < 5 ms/update on a NAS; budget check on this box)', () => {
  it('every model evaluates 10000 states in well under 5 ms each', () => {
    const t0 = performance.now(); let s = 0;
    for (let i = 0; i < 10000; i++) { s += M.wpNba(i % 20, i % 48, -3) + M.wpNhl(i % 3, (i % 60) + 1, 0.55) + M.wpMlb(1 + (i % 9), i % 2 === 0, i % 3, i % 8, (i % 7) - 3) + M.wpSoccer(i % 90, (i % 5) - 2)[0]; }
    const per = (performance.now() - t0) / 10000; console.log(`mean ${per.toFixed(4)} ms per (NBA+NHL+MLB+soccer) update`); expect(per).toBeLessThan(1); expect(s).toBeGreaterThan(0);
  });
});
