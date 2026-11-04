import { describe, it, expect } from 'vitest';
import fx from '../fixtures/models/mom_cases.json';
import { recentChances, scoringRuns, notableRuns, eventsFromScores, type Shot } from '../../shared/momentum';
describe('recentChances', () => {
  it('matches the python reference', () => { for (const c of (fx as any).momentum) expect(Math.abs(recentChances(c.shots.map(([minute, home, xg]: any) => ({ minute, home, xg })), c.minute) - c.expect)).toBeLessThan(1e-12); });
  const a: Shot[] = [{ minute: 40, home: true, xg: 0.3 }, { minute: 42, home: false, xg: 0.1 }];
  it('deterministic and order independent', () => { expect(recentChances(a, 45)).toBe(recentChances([...a].reverse(), 45)); expect(recentChances(a, 45)).toBe(recentChances(a, 45)); });
  it('antisymmetric when sides swap', () => { const sw = a.map((s) => ({ ...s, home: !s.home })); expect(recentChances(sw, 45)).toBeCloseTo(-recentChances(a, 45), 15); });
  it('adding a home shot never lowers it; decays to 0 outside the window', () => { expect(recentChances([...a, { minute: 44, home: true, xg: 0.2 }], 45)).toBeGreaterThan(recentChances(a, 45)); expect(recentChances(a, 60)).toBe(0); });
  it('window is (m-15, m]', () => { expect(recentChances([{ minute: 30, home: true, xg: 1 }], 45)).toBe(0); expect(recentChances([{ minute: 45, home: true, xg: 1 }], 45)).toBe(1); });
});
describe('scoringRuns', () => {
  it('matches the python reference on 20 real NBA games and the runs partition the final score', () => {
    for (const g of (fx as any).runs) { const r = scoringRuns(g.events); expect(r).toEqual(g.runs); const h = r.filter((x) => x.team === 'home').reduce((s, x) => s + x.pts, 0), aw = r.filter((x) => x.team === 'away').reduce((s, x) => s + x.pts, 0); expect([h, aw]).toEqual(g.final); }
  });
  it('hand case: 2,3,1 home then 2 away then 2,2,3,3 home = 6-0, 0-2, 10-0', () => {
    const r = scoringRuns(eventsFromScores([[2, 0], [5, 0], [6, 0], [6, 2], [8, 2], [10, 2], [13, 2], [16, 2]]));
    expect(r.map((x) => [x.team, x.pts])).toEqual([['home', 6], ['away', 2], ['home', 10]]); expect(notableRuns(r, 8).length).toBe(1);
  });
  it('a transient score drop does not double count', () => { const r = scoringRuns(eventsFromScores([[2, 0], [2, 0], [0, 0], [2, 0], [4, 0]])); expect(r.map((x) => x.pts)).toEqual([4]); });
  it('empty', () => { expect(scoringRuns([])).toEqual([]); });
});
