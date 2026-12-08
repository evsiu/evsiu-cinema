// R2 predictions (sports audit, Dec 2026): top-5 league soccer pre-game chances. The back-test is re-run here from the recorded ESPN results
// (ratings as they stood on 1 Jul 2024, then every game since), so the Brier score printed on the page is reproducible.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eloSoccer1x2 } from '../../shared/models';
import { eloSoccerPregame, eloTable, SOCCER_ELO, soccerRatings, soccerReplay, soccerResultsFrom, soccerSeason, type SoccerResult } from '../../server/src/sports/models/elo';

const f = JSON.parse(readFileSync(new URL('../fixtures/models/soccer_top5_results_2024_2026.json', import.meta.url), 'utf8')) as { ratings_2024_07_01: Record<string, number>; seasons_2024_07_01: Record<string, number>; teams: string[]; games: [string, string, number, number, number, number][] };
const games: SoccerResult[] = f.games.map(([id, date, h, a, hs, as]) => ({ id, date, home: f.teams[h]!, away: f.teams[a]!, hs, as }));
const start = { ratings: f.ratings_2024_07_01, seasons: f.seasons_2024_07_01 };

describe('soccer Elo back-test (4,160 top-5 league games since 1 Jul 2024)', () => {
  it('beats the usual home / draw / away rates, as the page says, and is calibrated', () => {
    const p = SOCCER_ELO;
    let brier = 0, base = 0;
    const rates = [0.43, 0.261, 0.31]; // home / draw / away share, 2018-07 to 2024-06 (the fit window)
    // predict each game from the ratings just before it: replay game by game with the shipped code
    let r = soccerReplay(start, []);
    const seasons = { ...start.seasons };
    const cal = [0, 0, 0];
    for (const g of games) {
      const s = soccerSeason(g.date);
      const rh = (r.get(g.home) === undefined ? p.newcomer : seasons[g.home] !== s ? 1500 + (1 - p.regress) * (r.get(g.home)! - 1500) : r.get(g.home)!);
      const ra = (r.get(g.away) === undefined ? p.newcomer : seasons[g.away] !== s ? 1500 + (1 - p.regress) * (r.get(g.away)! - 1500) : r.get(g.away)!);
      const pr = eloSoccer1x2(rh + p.hfa - ra, p.scale, p.cut);
      const k = g.hs > g.as ? 0 : g.hs === g.as ? 1 : 2;
      for (let i = 0; i < 3; i++) { brier += (pr[i]! - (i === k ? 1 : 0)) ** 2; base += (rates[i]! - (i === k ? 1 : 0)) ** 2; }
      if (pr[0]! > 0.6) { cal[0] += pr[0]!; cal[1] += k === 0 ? 1 : 0; cal[2]++; }
      r = soccerReplay({ ratings: Object.fromEntries(r), seasons }, [g]);
      seasons[g.home] = s; seasons[g.away] = s;
    }
    expect(games.length).toBe(p.backtest.n);
    expect(brier / games.length).toBeCloseTo(p.backtest.brier, 3);
    expect(base / games.length).toBeCloseTo(p.backtest.brier_base_rate, 3);
    expect(1 - brier / base).toBeGreaterThan(0.08);
    // strong home favourites win about as often as it says
    expect(Math.abs(cal[0]! / cal[2]! - cal[1]! / cal[2]!)).toBeLessThan(0.03);
  });
  it('the shipped ratings are those games replayed to the file date', () => {
    const r = soccerReplay(start, games);
    for (const t of ['Arsenal', 'Barcelona', 'Bayern Munich', 'Internazionale', 'Paris Saint-Germain']) expect(SOCCER_ELO.ratings[t]).toBeCloseTo(r.get(t)!, 1);
  });
  it('a result after the file date moves both clubs; one before it, or seen twice, does not', () => {
    const base = soccerRatings();
    const g: SoccerResult = { id: 'x1', date: '2026-12-20T15:00Z', home: 'Arsenal', away: 'Chelsea', hs: 0, as: 2 };
    const after = soccerRatings([g, { ...g }, { ...g, id: 'old', date: '2020-01-01T00:00Z', hs: 9, as: 0 }]);
    expect(after.get('Arsenal')!).toBeLessThan(base.get('Arsenal')!);
    expect(after.get('Chelsea')!).toBeGreaterThan(base.get('Chelsea')!);
    expect(base.get('Arsenal')! - after.get('Arsenal')!).toBeLessThan(SOCCER_ELO.K * 3);
  });
  it('pregame: two known clubs give home + draw + away = 1 with the method and back-test; an unknown club gives none (no guessing)', () => {
    const p = eloSoccerPregame('Arsenal', 'Chelsea')!;
    expect(p.home + p.draw + p.away).toBeCloseTo(1, 9);
    expect(p.draw).toBeGreaterThan(0.15);
    expect(p.n).toMatch(/Brier 0\.589/);
    expect(eloSoccerPregame('Arsenal', 'Made Up United')).toBeUndefined();
    expect(eloSoccerPregame('Arsenal FC', 'Chelsea')).toBeUndefined();
  });
  it('a league table lists only that league\'s clubs from the latest season', () => {
    const t = eloTable('eng.1');
    expect(t.ratings.length).toBe(20);
    expect(t.ratings.map((x) => x.team)).toContain('Arsenal');
    expect(t.ratings.map((x) => x.team)).not.toContain('Barcelona');
    expect(eloTable('esp.1').ratings.length).toBe(20);
  });
  it('reads finals only from an ESPN scoreboard', () => {
    const j = { events: [
      { id: '1', date: '2026-12-13T15:00Z', competitions: [{ status: { type: { state: 'post' } }, competitors: [{ homeAway: 'home', score: '2', team: { displayName: 'Arsenal' } }, { homeAway: 'away', score: '2', team: { displayName: 'Chelsea' } }] }] },
      { id: '2', date: '2026-12-14T15:00Z', competitions: [{ status: { type: { state: 'in' } }, competitors: [{ homeAway: 'home', score: '1', team: { displayName: 'A' } }, { homeAway: 'away', score: '0', team: { displayName: 'B' } }] }] },
    ] };
    expect(soccerResultsFrom(j)).toEqual([{ id: '1', date: '2026-12-13T15:00Z', home: 'Arsenal', away: 'Chelsea', hs: 2, as: 2 }]);
  });
});
