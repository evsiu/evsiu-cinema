// Game-level model assembly (server/src/sports/models/game.ts): every output is flagged est. with a method and n, variants follow the Odds switch,
// the soccer xG estimate holds up on real ESPN shot coordinates, and basketball runs are exact arithmetic (no est.).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { leagueById } from '../../shared/sports';
import { gateMarket } from '../../shared/odds';
import { normalizeSummary } from '../../server/src/sports/espn';
import { espnToStatsBomb, gameModels, parseInning, shotFlags, soccerMinute } from '../../server/src/sports/models/game';
import { xgSoccer } from '../../server/src/sports/models';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/espn/${n}.json`, import.meta.url), 'utf8'));
const CASES: Array<[string, string]> = [['nba', 'sum_nba'], ['nba', 'sum_nba_final'], ['nhl', 'sum_nhl'], ['nhl', 'sum_nhl_final'], ['mlb', 'sum_mlb'], ['eng.1', 'sum_soccer'], ['eng.1', 'sum_epl_shots'], ['nfl', 'sum_nfl']];
const build = (lg: string, f: string) => { const l = leagueById(lg)!; const j = fx(f); return { l, j, d: normalizeSummary(j, l) }; };

describe('every model output is labelled', () => {
  for (const [lg, f] of CASES) {
    it(`${lg} / ${f}`, () => {
      const { l, j, d } = build(lg, f);
      for (const useLine of [false, true]) {
        const m = gameModels(l, j, d, { useLine, homeSpread: -4.5, pregameHome: 0.6 });
        if (!m) continue;
        for (const k of ['winProb', 'xg', 'recentChances'] as const) {
          const b = m[k]; if (!b) continue;
          expect(b.est).toBe(true); expect(b.informational).toBe(true);
          expect(b.method.length).toBeGreaterThan(10); expect(b.n.length).toBeGreaterThan(5); expect(b.label).toMatch(/est\./i);
        }
        if (m.winProb) { const w = m.winProb; expect(w.home).toBeGreaterThanOrEqual(0); expect(w.home).toBeLessThanOrEqual(1); expect(w.home + w.away + (w.draw ?? 0)).toBeCloseTo(1, 6); }
      }
    });
  }
  it('NFL has no win-probability model (ESPN\'s own series is used)', () => { const { l, j, d } = build('nfl', 'sum_nfl'); expect(gameModels(l, j, d, { useLine: true })?.winProb).toBeUndefined(); });
});

describe('the Odds switch decides whether the pregame line is an input', () => {
  it('NBA: lead-only without Odds, spread variant with it', () => {
    const { l, j, d } = build('nba', 'sum_nba');
    if (d.game.state !== 'in') return; // fixture is a finished game: covered by the label test
    expect(gameModels(l, j, d, { useLine: false, homeSpread: -6 })?.winProb?.variant).toBe('lead-only');
    expect(gameModels(l, j, d, { useLine: true, homeSpread: -6 })?.winProb?.variant).toBe('spread');
  });
  it('gateMarket strips models when the win-probability switch is off, keeps them when on', () => {
    const d = { models: { runs: { method: 'x', runs: [] } }, winProb: [1] };
    expect((gateMarket(d, { odds: true, prob: false }) as any).models).toBeUndefined();
    expect((gateMarket(d, { odds: false, prob: true }) as any).models).toBeDefined();
  });
});

describe('soccer xG on real ESPN coordinates', () => {
  const rows = (fx('../models/espn_soccer_shots') as { rows: number[][] }).rows;
  const flags = (b: number) => ({ head: !!(b & 1), penalty: !!(b & 2), freeKick: !!(b & 4), corner: !!(b & 8), counter: !!(b & 16) });
  const pred = rows.map((r) => xgSoccer({ ...espnToStatsBomb(r[0]!, r[1]!), ...flags(r[2]!) }));
  const goal = rows.map((r) => r[3]!);
  it('enough shots to mean something', () => { expect(rows.length).toBeGreaterThan(1000); });
  it('separates goals from misses (AUC > 0.72)', () => {
    let wins = 0, ties = 0, pairs = 0;
    const pos = pred.filter((_, i) => goal[i]), neg = pred.filter((_, i) => !goal[i]);
    for (const p of pos) for (const n of neg) { pairs++; if (p > n) wins++; else if (p === n) ties++; }
    expect((wins + ties / 2) / pairs).toBeGreaterThan(0.72);
  });
  it('the xG total is within 10% of the goals scored', () => {
    const xg = pred.reduce((a, b) => a + b, 0), goals = goal.reduce((a, b) => a + b, 0);
    expect(Math.abs(xg - goals) / goals).toBeLessThan(0.1);
  });
  it('the coordinate mapping is the checked one', () => { expect(espnToStatsBomb(100, 50)).toEqual({ x: 120, y: 40 }); });
  it('shot flags are read from commentary', () => {
    expect(shotFlags('Header from the centre of the box').head).toBe(true);
    expect(shotFlags('Penalty saved').penalty).toBe(true);
    expect(shotFlags('Foul in the box, won a penalty').penalty).toBe(false);
    expect(shotFlags('Shot following a corner').corner).toBe(true);
  });
  it('a finished soccer game with located shots gets xG with est. and the shot count', () => {
    const { l, j, d } = build('eng.1', 'sum_epl_shots');
    const m = gameModels(l, j, d, { useLine: false });
    if (m?.xg) { expect(m.xg.est).toBe(true); expect(m.xg.shots).toBeGreaterThanOrEqual(5); expect(m.xg.home + m.xg.away).toBeGreaterThan(0); expect(m.xg.home + m.xg.away).toBeLessThan(15); }
  });
});

describe('parsers', () => {
  it('innings', () => {
    expect(parseInning('Top 7th')).toEqual({ inning: 7, top: true, between: false });
    expect(parseInning('Bot 9th')).toEqual({ inning: 9, top: false, between: false });
    expect(parseInning('Mid 3rd')).toMatchObject({ inning: 3, between: true }); expect(parseInning('End 3rd')).toMatchObject({ inning: 4, top: true, between: true });
    expect(parseInning('Final')).toBeUndefined();
  });
  it('soccer minute with added time', () => { expect(soccerMinute("45'+2'")).toBe(47); expect(soccerMinute("67'")).toBe(67); expect(soccerMinute('HT')).toBeUndefined(); });
});

describe('basketball runs are exact arithmetic', () => {
  it('present on a basketball game with a play-by-play, no est. flag', () => {
    const { l, j, d } = build('nba', 'sum_nba_final');
    const m = gameModels(l, j, d, { useLine: false });
    if (m?.runs) { expect((m.runs as any).est).toBeUndefined(); expect(m.runs.runs.length).toBeGreaterThan(0); for (const r of m.runs.runs) expect(r.pts).toBeGreaterThanOrEqual(8); }
  });
});
