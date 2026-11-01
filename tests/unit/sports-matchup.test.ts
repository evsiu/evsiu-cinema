import { describe, expect, it } from 'vitest';
import { matchupFrom } from '../../server/src/espn';
import { mlImplied, probFromMoneylines } from '../../shared/sports';

const ids = new Map<string, 'away' | 'home'>([['1', 'away'], ['2', 'home']]);

describe('moneyline probabilities', () => {
  it('converts American odds and removes the margin', () => {
    expect(mlImplied(-200)).toBeCloseTo(0.6667, 3);
    expect(mlImplied(150)).toBeCloseTo(0.4, 3);
    const p = probFromMoneylines(150, -200)!;
    expect(p.away + p.home).toBeCloseTo(1, 6);
    expect(p.home).toBeGreaterThan(p.away);
    expect(probFromMoneylines(0, -110)).toBeUndefined();
  });
});

describe('matchupFrom', () => {
  it('uses ESPN projection first, then odds', () => {
    const j = { predictor: { homeTeam: { gameProjection: '62.5' }, awayTeam: { gameProjection: '37.5' } }, pickcenter: [{ provider: { name: 'DraftKings' }, details: 'LAL -4.5', overUnder: 221.5, homeTeamOdds: { moneyLine: -190 }, awayTeamOdds: { moneyLine: 160 } }] };
    const m = matchupFrom(j, ids)!;
    expect(m.prob).toEqual({ home: 0.625, away: 0.375, source: 'projection' });
    expect(m.odds).toMatchObject({ provider: 'DraftKings', line: 'LAL -4.5', total: 221.5, mlHome: -190, mlAway: 160 });
    const noProj = matchupFrom({ pickcenter: j.pickcenter }, ids)!;
    expect(noProj.prob?.source).toBe('odds');
    expect(noProj.prob!.home).toBeGreaterThan(0.6);
  });
  it('reads last five per side oldest first and the season series', () => {
    const j = {
      lastFiveGames: [{ team: { id: '1' }, events: [{ gameResult: 'W' }, { gameResult: 'L' }, { gameResult: 'W' }] }, { team: { id: '2' }, events: [{ gameResult: 'T' }, { gameResult: 'L' }] }],
      seasonseries: [{ summary: 'Series tied 1-1', events: [{ date: '2026-01-05T00:00Z', statusType: { completed: true }, competitors: [{ homeAway: 'home', team: { abbreviation: 'LAL' }, score: '98' }, { homeAway: 'away', team: { abbreviation: 'BOS' }, score: '100' }] }, { date: '2026-03-01T00:00Z', status: 'pre', competitors: [] }] }],
    };
    const m = matchupFrom(j, ids)!;
    expect(m.form).toEqual({ away: ['W', 'L', 'W'], home: ['D', 'L'] }); // the feed is already oldest first
    expect(m.series).toEqual({ summary: 'Series tied 1-1', games: [{ date: '2026-01-05', text: 'BOS 100 – LAL 98' }] });
  });
  it('returns nothing when the feed has none of it', () => {
    expect(matchupFrom({}, ids)).toBeUndefined();
  });
});
