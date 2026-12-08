// R2 predictions (sports audit, Dec 2026): club rugby union pre-game chances. The back-test is re-run here from the recorded results, so the
// Brier score printed on the page is reproducible and a change to the parameters that makes it worse fails.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eloRugbyPregame, RUGBY_ELO, rugbyRatings, rugbyResultsFrom, type RugbyResult } from '../../server/src/sports/models/elo';

const f = JSON.parse(readFileSync(new URL('../fixtures/models/rugby_union_results_2018_2026.json', import.meta.url), 'utf8')) as { teams: string[]; games: [string, string, number, number, number, number, number][] };
const games: RugbyResult[] = f.games.map(([id, date, h, a, hs, as, n]) => ({ id, date, home: f.teams[h]!, away: f.teams[a]!, hs, as, neutral: !!n }));

describe('rugby union Elo back-test (3,621 club games, 2018 to Dec 2026)', () => {
  it('beats the home-win base rate on the games since 1 Jul 2024, as the page says', () => {
    const { K, hfa, shrink } = RUGBY_ELO;
    const r = new Map<string, number>();
    const test: [number, number][] = [];
    let homeWins = 0, homeN = 0;
    for (const g of games) {
      const rh = r.get(g.home) ?? 1500, ra = r.get(g.away) ?? 1500;
      const e = 1 / (1 + 10 ** (-(rh + (g.neutral ? 0 : hfa) - ra) / 400));
      const o = g.hs > g.as ? 1 : g.hs < g.as ? 0 : 0.5;
      if (g.date >= '2024-07-01') test.push([0.5 + shrink * (e - 0.5), o]);
      else if (!g.neutral) { homeWins += o; homeN++; }
      r.set(g.home, rh + K * (o - e)); r.set(g.away, ra - K * (o - e));
    }
    const brier = test.reduce((s, [p, o]) => s + (p - o) ** 2, 0) / test.length;
    const base = homeWins / homeN;
    const brierBase = test.reduce((s, [, o]) => s + (base - o) ** 2, 0) / test.length;
    expect(test.length).toBe(RUGBY_ELO.backtest.n);
    expect(brier).toBeCloseTo(RUGBY_ELO.backtest.brier, 3);
    expect(brierBase).toBeCloseTo(RUGBY_ELO.backtest.brier_base_rate, 3);
    expect(1 - brier / brierBase).toBeGreaterThan(0.1);
  });
  it('the shipped ratings are those games replayed to the file date', () => {
    const r = new Map<string, number>();
    for (const g of games) {
      const rh = r.get(g.home) ?? 1500, ra = r.get(g.away) ?? 1500;
      const e = 1 / (1 + 10 ** (-(rh + (g.neutral ? 0 : RUGBY_ELO.hfa) - ra) / 400));
      const o = g.hs > g.as ? 1 : g.hs < g.as ? 0 : 0.5;
      r.set(g.home, rh + RUGBY_ELO.K * (o - e)); r.set(g.away, ra - RUGBY_ELO.K * (o - e));
    }
    for (const t of ['Leinster', 'Saracens', 'Stade Toulousain']) expect(RUGBY_ELO.ratings[t]).toBeCloseTo(r.get(t)!, 0);
  });
  it('a result after the file date moves both teams; one before it, or seen twice, does not', () => {
    const base = rugbyRatings();
    const g: RugbyResult = { id: 'x1', date: '2026-12-20T15:00Z', home: 'Saracens', away: 'Leinster', hs: 30, as: 10 };
    const after = rugbyRatings([g, { ...g }, { ...g, id: 'old', date: '2020-01-01T00:00Z', hs: 0, as: 50 }]);
    expect(after.get('Saracens')!).toBeGreaterThan(base.get('Saracens')!);
    expect(after.get('Leinster')!).toBeLessThan(base.get('Leinster')!);
    expect(after.get('Saracens')! - base.get('Saracens')!).toBeLessThan(RUGBY_ELO.K);
  });
  it('pregame chance: two known clubs give a labelled estimate between 0 and 1; an unknown club gives none', () => {
    const p = eloRugbyPregame('Saracens', 'Leinster', false)!;
    expect(p.home + p.away).toBeCloseTo(1, 9);
    expect(p.home).toBeGreaterThan(0.03); expect(p.home).toBeLessThan(0.97);
    expect(p.n).toMatch(/Brier 0\.187/);
    expect(eloRugbyPregame('Saracens', 'Made Up RFC', false)).toBeUndefined();
  });
  it('reads finals only from an ESPN scoreboard', () => {
    const j = { events: [
      { id: '1', date: '2026-12-13T15:00Z', competitions: [{ status: { type: { state: 'post' } }, competitors: [{ homeAway: 'home', score: '24', team: { displayName: 'Bath Rugby' } }, { homeAway: 'away', score: '17', team: { displayName: 'Saracens' } }] }] },
      { id: '2', date: '2026-12-14T15:00Z', competitions: [{ status: { type: { state: 'pre' } }, competitors: [{ homeAway: 'home', team: { displayName: 'A' } }, { homeAway: 'away', team: { displayName: 'B' } }] }] },
    ] };
    expect(rugbyResultsFrom(j)).toEqual([{ id: '1', date: '2026-12-13T15:00Z', home: 'Bath Rugby', away: 'Saracens', hs: 24, as: 17, neutral: false }]);
  });
});
