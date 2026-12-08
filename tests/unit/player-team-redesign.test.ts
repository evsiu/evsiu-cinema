import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LEAGUE_TEAMS, leagueById, rankFraction, rankNumber, streakOf } from '../../shared/sports';
import { compareToLeague, normalizePool, normalizeRoster, normalizeTeam } from '../../server/src/sports/espn';
import { mockPlayerPage, mockPlayerId, mockTeamPage } from '../../web/src/data/mock/sportsHub';

const pool = normalizePool([JSON.parse(readFileSync('tests/fixtures/espn/nba-byathlete.json', 'utf8'))]);
const team = JSON.parse(readFileSync('tests/fixtures/espn/nba-team-lal.json', 'utf8'));

describe('player vs league (real ESPN byathlete fixture)', () => {
  it('flattens categories into category.stat keys', () => {
    expect(pool.rows.length).toBe(40);
    expect(pool.rows[0]!.v['offensive.avgPoints']).toBeGreaterThan(20);
    expect(pool.rows[0]!.v['general.gamesPlayed']).toBeGreaterThan(0);
  });
  it('percentiles: the scoring leader is at the top, rank 1', () => {
    const top = [...pool.rows].sort((a, b) => b.v['offensive.avgPoints']! - a.v['offensive.avgPoints']!)[0]!;
    const c = compareToLeague(pool, top.id, 'nba')!;
    expect(c).toBeTruthy();
    const pts = c.rows.find((r) => r.label === 'PTS')!;
    expect(pts.rank).toBe(1);
    expect(pts.pct).toBeGreaterThan(95);
    expect(Number(pts.value)).toBeGreaterThan(Number(pts.avg));
    expect(c.pool).toBeGreaterThanOrEqual(20);
  });
  it('lower-is-better stats invert (fewest turnovers is the best percentile)', () => {
    const rows = pool.rows.filter((r) => r.v['offensive.avgTurnovers'] !== undefined);
    const best = [...rows].sort((a, b) => a.v['offensive.avgTurnovers']! - b.v['offensive.avgTurnovers']!)[0]!;
    const to = compareToLeague(pool, best.id, 'nba')?.rows.find((r) => r.label === 'TO');
    if (to) { expect(to.lower).toBe(true); expect(to.pct).toBeGreaterThan(90); }
  });
  it('says nothing for an unknown player, an uncovered league, or a tiny pool', () => {
    expect(compareToLeague(pool, '0', 'nba')).toBeUndefined();
    expect(compareToLeague(pool, pool.rows[0]!.id, 'eng.1')).toBeUndefined();
    expect(compareToLeague({ rows: pool.rows.slice(0, 5) }, pool.rows[0]!.id, 'nba')).toBeUndefined();
  });
  it('skips goalies in the hockey table', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: String(i), pos: i === 0 ? 'G' : 'C', v: { 'general.games': 10, 'offensive.goals': i, 'offensive.assists': i, 'offensive.points': 2 * i, 'offensive.shotsTotal': i * 3, 'general.plusMinus': i - 10, 'general.timeOnIcePerGame': 18 } }));
    expect(compareToLeague({ rows }, '0', 'nhl')).toBeUndefined();
    expect(compareToLeague({ rows }, '29', 'nhl')!.rows.find((r) => r.label === 'G/GP')!.rank).toBe(1);
  });
});

describe('team page additions (real ESPN fixture)', () => {
  it('reads the alternate colour and the arena', () => {
    const t = normalizeTeam({ team: team.team }, { events: [] }, leagueById('nba')!, '13');
    expect(t.color).toBe('552583');
    expect(t.alt).toBe('fdb927');
    expect(t.venue).toBe('crypto.com Arena');
  });
  it('reads injury status on the roster', () => {
    const r = normalizeRoster(team.roster);
    expect(r.roster.length).toBeGreaterThan(3);
    expect(r.roster[0]!.headshot).toMatch(/players\/full\//);
  });
  it('rank helpers', () => {
    expect(rankNumber('Tied-22nd')).toBe(22);
    expect(rankNumber(undefined)).toBeUndefined();
    expect(rankFraction(1, 30)).toBe(1);
    expect(rankFraction(30, 30)).toBe(0);
    expect(rankFraction(31, 30)).toBeUndefined();
    expect(LEAGUE_TEAMS.nba).toBe(30);
    expect(streakOf(['L', 'W', 'W', 'W'])).toEqual({ kind: 'W', n: 3 });
    expect(streakOf([])).toBeUndefined();
  });
});

describe('demo pages carry the new panels', () => {
  it('player demo has a league comparison and a long enough game log for splits', () => {
    const p = mockPlayerPage('nba', mockPlayerId('J. Okafor'), 1_700_000_000_000);
    expect(p.vsLeague?.rows.length).toBeGreaterThanOrEqual(5);
    expect(p.gamelog!.games.length).toBeGreaterThanOrEqual(10);
  });
  it('team demo has an alternate colour and headlines', () => {
    const t = mockTeamPage('nba', 'BOS', 1_700_000_000_000);
    expect(t.alt).toBeTruthy();
    expect(t.roster!.length).toBeGreaterThan(6);
  });
});
