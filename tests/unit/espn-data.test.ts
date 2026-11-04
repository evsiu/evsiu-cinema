// Batch 1, step 2: ESPN data fixes on real payloads (tests/fixtures/espn2/, trimmed from live ESPN on 2026-11-04).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as D from '../../server/src/espn-data';
import { EspnSports, normalizeScoreboard, normalizeStandings, normalizeTeam, normalizeSummary, winProbMarks } from '../../server/src/espn';
import { leagueById } from '../../shared/sports';
import { SwrCache } from '../../shared/swr';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/espn2/${n}.json`, import.meta.url), 'utf8'));
const nba = leagueById('nba')!;

describe('seasons', () => {
  const t = (iso: string) => Date.parse(iso);
  it('names the season the way the core API does', () => {
    expect(D.seasonYear(nba, t('2026-11-04'))).toBe(2027);
    expect(D.seasonYear(nba, t('2027-04-01'))).toBe(2027);
    expect(D.seasonYear(leagueById('nhl')!, t('2026-11-04'))).toBe(2027);
    expect(D.seasonYear(leagueById('nfl')!, t('2026-11-04'))).toBe(2026);
    expect(D.seasonYear(leagueById('nfl')!, t('2027-01-20'))).toBe(2026);
    expect(D.seasonYear(leagueById('mlb')!, t('2026-07-01'))).toBe(2026);
    expect(D.seasonYear(leagueById('eng.1')!, t('2026-11-04'))).toBe(2026);
    expect(D.seasonYear(leagueById('eng.1')!, t('2027-03-04'))).toBe(2026);
    expect(D.seasonYear(leagueById('usa.1')!, t('2026-11-04'))).toBe(2026);
  });
});

describe('core team statistics: ranks are populated (2a)', () => {
  it('NBA: ranked stats carry rank and rankText; per-game values are rebuilt from the number', () => {
    const c = D.normalizeCoreTeamStats(fx('core_team_nba'), nba);
    const pts = c.headline.find((s) => s.name === 'points')!;
    expect(pts.rank).toBe(1);
    expect(pts.rankText).toBe('1st');
    expect(pts.perGame).toBe('122.5');
    const blk = c.headline.find((s) => s.name === 'blocks')!;
    expect(blk.perGame).toBe('6.38'); // the feed's own display says "6" (51 blocks in 8 games)
    expect(c.all.map((g) => g.key).sort()).toEqual(['defensive', 'general', 'offensive']);
    expect(c.all.flatMap((g) => g.stats).filter((s) => s.rank !== undefined).length).toBeGreaterThan(25);
  });
  it('NHL, MLB, NFL are ranked too', () => {
    for (const [f, l, name] of [['core_team_nhl', 'nhl', 'goalsAgainst'], ['core_team_mlb', 'mlb', 'ERA'], ['core_team_nfl', 'nfl', 'rushingYardsPerGame']] as const) {
      const c = D.normalizeCoreTeamStats(fx(f), leagueById(l)!);
      const s = c.headline.find((x) => x.name === name)!;
      expect(s, `${l} ${name}`).toBeTruthy();
      expect(s.rank).toBeGreaterThan(0);
    }
  });
  it('MLB headline OPS is round(OBP,3)+round(SLG,3) (2d)', () => {
    const c = D.normalizeCoreTeamStats(fx('core_team_mlb'), leagueById('mlb')!);
    const v = (n: string) => Number(c.headline.find((s) => s.name === n)!.value);
    expect(v('OPS')).toBeCloseTo(v('onBasePct') + v('slugAvg'), 9);
  });
  it('soccer (2b): about 120 stats, a headline set with ratios as percentages, xG against, the rest under all', () => {
    const c = D.normalizeCoreTeamStats(fx('core_team_epl'), leagueById('eng.1')!);
    const n = c.all.reduce((a, g) => a + g.stats.length, 0);
    expect(n).toBeGreaterThan(100);
    const by = new Map(c.headline.map((s) => [s.name, s.value]));
    expect(by.get('possessionPct')).toBe('46.8%');
    expect(by.get('passPct')).toBe('83.2%'); // the feed's display says "0.8"
    expect(by.get('duelWinPct')).toBe('54.2%');
    expect(by.get('avgExpectedGoalsConceded')).toBe('1.44');
    expect(by.has('totalShots')).toBe(true);
    expect(c.all.map((g) => g.key)).toEqual(expect.arrayContaining(['offensive', 'defensive', 'general', 'goalKeeping']));
    expect(c.headline.length).toBeLessThan(n / 4);
  });
  it('an empty answer gives an empty headline (the caller falls back to the site endpoint)', () => {
    expect(D.normalizeCoreTeamStats({}, nba)).toEqual({ headline: [], all: [] });
  });
});

describe('statistics/byteam: the whole league in one call', () => {
  const b = D.normalizeByTeam(fx('byteam_nba'), 'nba', '2027', 5, ['avgPoints', 'fieldGoalPct', 'avgPointsDifferential']);
  it('one row per team with own value, rank, opponent value and opponent rank', () => {
    expect(b.teams).toHaveLength(3);
    expect(b.columns.map((c) => c.key)).toEqual(['avgPoints', 'fieldGoalPct', 'avgPointsDifferential']);
    const lal = b.teams.find((t) => t.short === 'LAL')!;
    expect(lal.values.fieldGoalPct).toMatchObject({ v: '52.0', rank: 1, opp: '46.0', oppRank: 5 });
    expect(lal.values.avgPoints!.v).toBe('122.5');
    expect(b.asOf).toBe(5);
  });
});

describe('player endpoints we never used (2e)', () => {
  it('career by year: one table per category, rows by season with team and position', () => {
    const c = D.normalizeAthleteStats(fx('ath_stats_nba'), 'nba', '3945274', 1);
    expect(c.tables.map((t) => t.key)).toEqual(expect.arrayContaining(['averages', 'totals', 'miscellaneous']));
    const avg = c.tables.find((t) => t.key === 'averages')!;
    expect(avg.columns).toEqual(['GP', 'GS', 'MIN', 'FG', 'FG%', '3PT', '3P%', 'FT', 'FT%', 'OR', 'DR', 'REB', 'AST', 'BLK', 'STL', 'PF', 'TO', 'PTS']);
    expect(avg.rows[0]!.values).toHaveLength(avg.columns.length);
    expect(avg.rows[0]!.pos).toBeTruthy();
  });
  it('MLB career: OPS cell equals the sum of the printed OBP and SLG (convention)', () => {
    const c = D.normalizeAthleteStats(fx('ath_stats_mlb'), 'mlb', '33192', 1);
    const t = c.tables.find((x) => x.key === 'career-batting')!;
    const [o, s, p] = ['OBP', 'SLG', 'OPS'].map((k) => t.columns.indexOf(k)) as [number, number, number];
    for (const r of t.rows) expect(Number(r.values[p])).toBeCloseTo(Number(r.values[o]) + Number(r.values[s]), 9);
    expect(t.rows[0]!.values[p]).toBe('1.019');
  });
  it('NHL and NFL career tables normalise with their own column sets', () => {
    expect(D.normalizeAthleteStats(fx('ath_stats_nhl'), 'nhl', '1', 1).tables.length).toBeGreaterThan(0);
    const nfl = D.normalizeAthleteStats(fx('ath_stats_nfl'), 'nfl', '1', 1);
    expect(nfl.tables.some((t) => t.columns.includes('YDS'))).toBe(true);
  });
  it('splits: groups with labelled rows and the season', () => {
    const sp = D.normalizeSplits(fx('ath_splits_nba'), 'nba', '3945274', 1);
    expect(sp.season).toBe('2026-27');
    expect(sp.groups.map((g) => g.key)).toEqual(expect.arrayContaining(['split', 'byMonth', 'byResult', 'byOpponent']));
    expect(sp.groups[0]!.rows[0]!.values).toHaveLength(sp.columns.length);
    const mlb = D.normalizeSplits(fx('ath_splits_mlb'), 'mlb', '1', 1);
    expect(mlb.groups.map((g) => g.key)).toEqual(expect.arrayContaining(['bySituation', 'byBreakdown']));
    const rows = mlb.groups.flatMap((g) => g.rows).filter((r) => r.values.length === mlb.columns.length);
    const [o, s, p] = ['OBP', 'SLG', 'OPS'].map((k) => mlb.columns.indexOf(k)) as [number, number, number];
    for (const r of rows.slice(0, 20)) expect(Number(r.values[p])).toBeCloseTo(Number(r.values[o]) + Number(r.values[s]), 9);
  });
  it('game log: regular season and preseason types, newest first, averages and totals rows', () => {
    const g = D.normalizeGameLogs(fx('ath_gamelog_nba'), 'nba', '3945274', 2026, 1);
    expect(g.types.map((t) => t.key)).toEqual(['regular', 'pre']);
    expect(g.seasons).toEqual(expect.arrayContaining([2027, 2026, 2025]));
    const reg = g.types[0]!;
    expect(reg.games[0]!.date >= reg.games[reg.games.length - 1]!.date).toBe(true);
    expect(reg.games[0]!.values).toHaveLength(g.columns.length);
    expect(reg.totals).toBeTruthy();
  });
});

describe('injuries: the league feed is parsed once and sliced per team (2f)', () => {
  it('NFL feed: a slice per team with dates and comments, newest first', () => {
    const m = D.sliceInjuries(fx('injuries_nfl'));
    expect(m.size).toBe(2);
    const first = [...m.values()][0]!;
    expect(first[0]).toMatchObject({ name: expect.any(String), status: expect.any(String), date: expect.stringMatching(/^2026-/) });
    expect(first.some((i) => i.comment)).toBe(true);
    expect(first.every((i, k) => k === 0 || String(first[k - 1]!.date) >= String(i.date))).toBe(true);
    expect(JSON.stringify(first)).not.toContain('espn.com'); // no links are copied
  });
  it('NBA feed', () => {
    const m = D.sliceInjuries(fx('injuries_nba'));
    expect(m.get('1')!.length).toBeGreaterThan(0);
    expect(m.get('1')![0]!.athleteId).toBeTruthy();
  });
});

describe('depth charts', () => {
  it('NBA positions in order with athletes', () => {
    const f = D.normalizeDepth(fx('depth_nba'));
    expect(f).toHaveLength(1);
    expect(f[0]!.positions[0]).toMatchObject({ key: 'pg', label: 'PG' });
    expect(f[0]!.positions[0]!.athletes[0]!.name).toBeTruthy();
  });
  it('NFL has several formations', () => {
    expect(D.normalizeDepth(fx('depth_nfl'))[0]!.positions.length).toBeGreaterThan(2);
  });
});

describe('schedule results with margins', () => {
  const team = normalizeTeam({ team: { id: '13', displayName: 'Lakers' } }, fx('schedule_nba'), nba, '13');
  it('margin, streak, home / away split', () => {
    const r = D.teamResults(team.games, '13')!;
    expect(r.items[0]).toMatchObject({ opp: 'GS', home: true, result: 'W', score: '127–105', margin: 22 });
    expect(r.streak).toEqual({ kind: 'W', n: 2 });
    expect(r.home).toBe('4-1');
    expect(r.away).toBe('2-1');
    expect(r.avgMargin).toBe(7.3);
  });
  it('broadcasts come with the games', () => {
    expect(team.games[0]!.broadcasts).toEqual([{ market: 'national', names: ['ESPN'] }]);
  });
});

describe('standings: extra columns', () => {
  it('NBA: points for / against, home, road, vs division, last ten', () => {
    const raw = fx('standings_nba');
    const st = D.withExtraColumns(normalizeStandings(raw, nba), raw, nba);
    expect(st.moreColumns!.map((c) => c.label)).toEqual(expect.arrayContaining(['PF', 'PA', 'Home', 'Road', 'Div', 'Conf', 'L10']));
    const row = st.groups[0]!.rows[0]!;
    expect(row.more!.Home).toMatch(/^\d+-\d+$/);
    expect(Object.keys(st.groups[0]!.rows[0]!.values).length).toBeLessThan(10);
  });
});

describe('venue, weather block, broadcasts, officials', () => {
  it('NFL scoreboard: national broadcast and ESPN weather (the AccuWeather link is dropped)', () => {
    const sb = normalizeScoreboard(fx('sb_nfl_weather'), leagueById('nfl')!, '2026-11-04');
    expect(sb.games[0]!.broadcasts![0]!.names).toEqual(['Prime Video']);
    const w = D.espnWeather(fx('sb_nfl_weather').events[0].weather);
    expect(w).toEqual({ text: 'Cloudy', tempF: 67 });
  });
  it('venueInfoOf: name, city, indoor, attendance, officials', () => {
    const v = D.venueInfoOf({ fullName: 'Soldier Field', address: { city: 'Chicago', state: 'IL' }, grass: true, indoor: false }, { attendance: 60520, officials: [{ displayName: 'Alan Eck', position: { displayName: 'Referee' } }] })!;
    expect(v).toMatchObject({ name: 'Soldier Field', city: 'Chicago', grass: true, indoor: false, attendance: 60520, officials: [{ role: 'Referee', name: 'Alan Eck' }] });
    expect(D.venueInfoOf(undefined)).toBeUndefined();
  });
  it('game summary carries venue info and broadcasts', () => {
    const j = JSON.parse(readFileSync(new URL('../fixtures/espn/sum_nfl.json', import.meta.url), 'utf8'));
    const d = normalizeSummary(j, leagueById('nfl')!);
    expect(d.venue).toMatchObject({ name: 'Soldier Field', grass: true });
    expect(d.venue!.officials!.some((o) => o.role === 'Referee')).toBe(true);
    expect(d.venue!.weather).toBeUndefined(); // attached by the route, only for outdoor venues and a live source
  });
});

describe('play-by-play running score and clocks (2c)', () => {
  it('a score that drops back never lowers the running maximum', () => {
    const rm = D.runningMax([{ awayScore: 10, homeScore: 12 }, { awayScore: 10, homeScore: 11 }, { awayScore: 12, homeScore: 12 }, { awayScore: 11, homeScore: 14 }]);
    expect(rm).toEqual([{ away: 10, home: 12 }, { away: 10, home: 12 }, { away: 12, home: 12 }, { away: 12, home: 14 }]);
  });
  it('winProbMarks print the running maximum', () => {
    const wp = [{ playId: 'a', homeWinPercentage: 0.5 }, { playId: 'b', homeWinPercentage: 0.6 }, { playId: 'c', homeWinPercentage: 0.4 }, { playId: 'd', homeWinPercentage: 0.7 }];
    const plays = [
      { id: 'a', text: 'x', scoringPlay: true, team: { id: '1' }, awayScore: 0, homeScore: 3 },
      { id: 'b', text: 'y', scoringPlay: true, team: { id: '1' }, awayScore: 0, homeScore: 5 },
      { id: 'c', text: 'z', scoringPlay: true, team: { id: '2' }, awayScore: 2, homeScore: 4 },
      { id: 'd', text: 'w', scoringPlay: true, team: { id: '1' }, awayScore: 2, homeScore: 7 },
    ];
    const marks = winProbMarks(wp, plays, new Map([['1', 'home'], ['2', 'away']]));
    expect(marks.map((m) => m.score)).toEqual(['0–3', '0–5', '2–5', '2–7']);
  });
  it('NHL clocks count UP, NBA clocks count DOWN', () => {
    expect(D.secondsLeftInPeriod('hockey', '0:03', 1)).toBe(1197);
    expect(D.secondsLeftInPeriod('hockey', '19:50', 2)).toBe(10);
    expect(D.secondsLeftInPeriod('hockey', '1:30', 4)).toBe(210);
    expect(D.secondsLeftInPeriod('basketball', '11:15', 1)).toBe(675);
    expect(D.secondsLeftInPeriod('basketball', '0:03', 4)).toBe(3);
    expect(D.secondsLeftInPeriod('basketball', 'x', 4)).toBeUndefined();
  });
  it('the real NBA fixture: the displayed all-plays scores never decrease', () => {
    const j = JSON.parse(readFileSync(new URL('../fixtures/espn/sum_nba_final.json', import.meta.url), 'utf8'));
    const d = normalizeSummary(j, nba);
    let a = 0, h = 0;
    for (const p of d.allPlays ?? []) {
      if (!p.score) continue;
      const [pa, ph] = p.score.split('–').map(Number) as [number, number];
      expect(pa).toBeGreaterThanOrEqual(a);
      expect(ph).toBeGreaterThanOrEqual(h);
      a = pa; h = ph;
    }
  });
});

describe('EspnSports with the new endpoints (stub fetch)', () => {
  const calls: string[] = [];
  const stub = (async (url: string) => {
    calls.push(url);
    const u = String(url);
    const pick = u.includes('/teams/13/statistics') && u.includes('core.api') ? 'core_team_nba' : u.includes('/injuries') ? 'injuries_nba' : u.includes('/depthcharts') ? 'depth_nba' : u.includes('/schedule') ? 'schedule_nba' : u.includes('/athletes/3945274/stats') ? 'ath_stats_nba' : u.includes('/splits') ? 'ath_splits_nba' : u.includes('/gamelog') ? 'ath_gamelog_nba' : u.includes('byteam') ? 'byteam_nba' : null;
    if (!pick) return { ok: true, status: 200, headers: new Headers(), json: async () => ({ team: { id: '13', displayName: 'Lakers' } }) } as unknown as Response;
    return { ok: true, status: 200, headers: new Headers(), json: async () => fx(pick) } as unknown as Response;
  }) as unknown as typeof fetch;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const e = new EspnSports(new SwrCache(() => now), stub, () => now);
  it('team page: core stats with ranks, injuries, results', async () => {
    const t = await e.team('nba', '13');
    expect(t.teamStatsSource).toBe('core');
    expect(t.teamStats!.find((s) => s.name === 'points')).toMatchObject({ rank: '1st', rankNum: 1, value: '122.5' });
    expect(t.teamStatsAll!.length).toBe(3);
    expect(t.results!.streak).toBeTruthy();
    expect(calls.some((c) => c.includes('seasons/2027/types/2/teams/13/statistics'))).toBe(true);
  });
  it('player career / splits / game log use the season key and cache', async () => {
    const c = await e.playerCareer('nba', '3945274');
    expect(c.tables.length).toBeGreaterThan(0);
    const g = await e.playerGameLog('nba', '3945274', 2026);
    expect(g.season).toBe(2026);
    expect(calls.some((x) => x.includes('/gamelog?season=2026'))).toBe(true);
    await e.playerSplits('nba', '3945274');
    const n = calls.length;
    await e.playerSplits('nba', '3945274');
    expect(calls.length).toBe(n);
    await expect(e.playerCareer('nba', 'abc')).rejects.toThrow();
  });
  it('depth + injuries + league table', async () => {
    expect((await e.depth('nba', '13')).formations[0]!.positions.length).toBeGreaterThan(3);
    expect((await e.teamInjuries('nba', '1')).items.length).toBeGreaterThan(0);
    expect((await e.leagueTeamStats('nba'))!.teams.length).toBe(3);
  });
});
