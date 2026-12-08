import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeSummary, normalizeStandings } from '../../server/src/sports/espn';
import { bbColumns, plusMinus, shotDiet, shotZone, splitBox, zoneSummary } from '../../shared/basketball-ui';
import { driveRows, driveStats, fieldWord, footballLeaders, scoreWord, scoringByPeriod } from '../../shared/football-ui';
import { gamesBehind, playoffPicture } from '../../shared/playoff-picture';
import { leagueById, type BoxGroup, type Drive, type ShotPoint, type StandingGroup, type StandingRow } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(`tests/fixtures/espn/${n}.json`, 'utf8'));
const sp = (x: number, y: number, made: boolean, value?: number): ShotPoint => ({ id: `${x}-${y}`, x, y, side: 'away', made, value, text: '' });

describe('basketball: shot zones', () => {
  it('threes go by their value, twos by distance from the basket (25, 5.25)', () => {
    expect(shotZone(sp(25, 6, true, 2))).toBe('ra');
    expect(shotZone(sp(25, 13, false, 2))).toBe('paint');
    expect(shotZone(sp(36, 12, true, 2))).toBe('mid');
    expect(shotZone(sp(2, 9, true, 3))).toBe('c3');
    expect(shotZone(sp(49, 14, false, 3))).toBe('c3');
    expect(shotZone(sp(25, 29, false, 3))).toBe('ab3');
    expect(shotZone(sp(4, 20, true, 3))).toBe('ab3'); // wide but above the break line (y > 14.5)
  });
  it('summary counts attempts and makes per zone; the totals match the shots given', () => {
    const z = zoneSummary([sp(25, 6, true, 2), sp(25, 6, false, 2), sp(25, 29, true, 3), sp(2, 9, false, 3), sp(36, 12, true, 2)]);
    expect(z.att).toBe(5);
    expect(z.made).toBe(3);
    expect(z.zones.find((c) => c.key === 'ra')).toMatchObject({ att: 2, made: 1, pct: 0.5 });
    expect(z.zones.find((c) => c.key === 'paint')!.pct).toBeUndefined();
    expect(shotDiet(z)).toEqual({ three: 2 / 5, rim: 2 / 5 });
    expect(shotDiet(zoneSummary([]))).toBeUndefined();
  });
  it('real NBA shots: every located shot lands in exactly one zone', () => {
    const d = normalizeSummary(fx('sum_nba_shots'), leagueById('nba')!);
    const pts = d.shots!.points;
    const z = zoneSummary(pts);
    expect(z.att).toBe(pts.length);
    expect(z.zones.reduce((a, c) => a + c.att, 0)).toBe(pts.length);
    expect(z.zones.find((c) => c.key === 'ra')!.att).toBeGreaterThan(0);
  });
});

describe('basketball: box split and columns', () => {
  it('starters by the feed flag, bench in feed order, DNP apart', () => {
    const d = normalizeSummary(fx('sum_nba_final'), leagueById('nba')!);
    const g = d.boxscore![0]!.groups[0]!;
    const s = splitBox(g);
    expect(s.starters.length).toBe(5);
    expect(s.starters.every((r) => r.starter)).toBe(true);
    expect(s.bench.length + s.starters.length + s.dnp.length).toBe(g.rows.length);
    expect(s.dnp.every((r) => r.dnp)).toBe(true);
  });
  it('with no starter flags the first five who played start', () => {
    const g: BoxGroup = { label: 'x', columns: ['MIN'], rows: Array.from({ length: 8 }, (_, i) => ({ name: `p${i}`, values: ['1'], ...(i === 0 ? { dnp: 'x' } : {}) })) };
    const s = splitBox(g);
    expect(s.starters.map((r) => r.name)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(s.dnp.length).toBe(1);
  });
  it('+/- parses signs and picks the box columns by label', () => {
    expect(plusMinus('+10')).toBe(10);
    expect(plusMinus('-4')).toBe(-4);
    expect(plusMinus('−4')).toBe(-4);
    expect(plusMinus('0')).toBe(0);
    expect(plusMinus('--')).toBeUndefined();
    const cols = ['MIN', 'PTS', 'FG', '3PT', 'FT', 'REB', 'AST', 'TO', 'STL', 'BLK', 'OREB', 'DREB', 'PF', '+/-'];
    expect(bbColumns(cols).map((i) => cols[i])).toEqual(['MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', 'TO', 'FG', '3PT', 'FT', '+/-']);
  });
});

const dr = (side: 'away' | 'home', start: number, end: number, plays: number, kind: Drive['kind'], scoring = false, yards = end - start): Drive => ({ id: `${side}${start}${kind}`, side, start, end, plays, yards, result: kind.toUpperCase(), kind, scoring });

describe('football: drive efficiency', () => {
  const drives = [dr('away', 25, 100, 8, 'td', true), dr('home', 30, 33, 3, 'punt'), dr('away', 20, 25, 3, 'punt'), dr('home', 40, 90, 9, 'fg', true), dr('away', 35, 30, 2, 'turnover')];
  it('counts drives, plays, yards, scoring drives, three-and-outs and turnovers per side', () => {
    const a = driveStats(drives, 'away'), h = driveStats(drives, 'home');
    expect(a).toMatchObject({ drives: 3, plays: 13, scoring: 1, threeAndOut: 1, turnovers: 1 });
    expect(a.scoringRate).toBeCloseTo(1 / 3);
    expect(a.avgStart).toBeCloseTo((25 + 20 + 35) / 3);
    expect(h).toMatchObject({ drives: 2, plays: 12, scoring: 1, threeAndOut: 1, turnovers: 0 });
    expect(h.yardsPerDrive).toBe((3 + 50) / 2);
    expect(driveStats([], 'away')).toMatchObject({ drives: 0, avgStart: undefined, scoringRate: 0 });
  });
  it('rows pick the leader, with lower-is-better for three-and-outs and turnovers', () => {
    const rows = driveRows(driveStats(drives, 'away'), driveStats(drives, 'home'));
    const by = (l: string) => rows.find((r) => r.label === l)!;
    expect(by('Turnovers').lead).toBe('home');
    expect(by('Three-and-outs').lead).toBeUndefined();
    expect(by('Drives').lead).toBe('away');
    expect(by('Yards per drive').hf).toBe(1);
  });
  it('field words', () => {
    expect(fieldWord(31)).toBe('own 31');
    expect(fieldWord(62)).toBe('opp 38');
    expect(fieldWord(50)).toBe('midfield');
  });
});

describe('football: leaders and scoring summary from real data', () => {
  const d = normalizeSummary(fx('sum_nfl'), leagueById('nfl')!);
  it('passing, rushing, receiving and defence leaders come from the box score groups', () => {
    const l = footballLeaders(d.boxscore);
    expect(l.map((x) => x.key)).toEqual(['passing', 'rushing', 'receiving', 'defense']);
    const pass = l[0]!;
    expect(pass.away.length + pass.home.length).toBeGreaterThan(0);
    const p = (pass.away[0] ?? pass.home[0])!;
    expect(p.line).toMatch(/comp/);
    expect(p.line).toMatch(/yds/);
    const rush = l[1]!;
    for (const side of [rush.away, rush.home]) {
      expect(side.length).toBeLessThanOrEqual(2);
      expect(side.every((x, i) => i === 0 || side[i - 1]!.key >= x.key)).toBe(true);
    }
  });
  it('no box score, no leaders', () => {
    expect(footballLeaders(undefined)).toEqual([]);
  });
  it('scoring plays group by quarter in game order and carry their kind', () => {
    const g = scoringByPeriod(d.timeline!);
    expect(g.length).toBeGreaterThan(0);
    expect(g[0]!.label).toBe('Q1');
    expect(g.flatMap((x) => x.items).length).toBe(d.timeline!.length);
    expect(scoreWord(d.timeline![0]!)).toBe('FG');
    expect(scoreWord({ kind: undefined, text: 'Jones 12 Yd pass (Touchdown)' })).toBe('TD');
  });
});

describe('playoff picture', () => {
  const row = (name: string, seed: number | undefined, w: number, l: number): StandingRow => ({ rank: seed ?? 99, seed, team: { name, short: name }, teamId: name, values: { wins: String(w), losses: String(l) } });
  const conf = (name: string, n: number): StandingGroup => ({ name, rows: Array.from({ length: n }, (_, i) => row(`${name}${i + 1}`, i + 1, 12 - i, 3 + i)) });
  it('NFL: seven seeds, then the next three below the line with games behind the last seed', () => {
    const pic = playoffPicture([conf('AFC', 16), conf('NFC', 16)], 'nfl');
    expect(pic.length).toBe(2);
    const a = pic[0]!;
    expect(a.cutAfter).toBe(7);
    expect(a.rows.length).toBe(10);
    expect(a.rows.slice(0, 7).every((r) => r.gb === 0)).toBe(true);
    expect(a.rows[0]!.zone).toBe('bye');
    expect(a.rows[6]!.zone).toBe('in');
    // seed 8 is 12-7=5 wins vs 9 -> (6-5 ... ) the 7th seed is 6-9
    expect(a.rows[7]!.gb).toBe(gamesBehind(5, 10, 6, 9));
    expect(a.rows[7]!.zone).toBe('out');
  });
  it('NBA: six seeds, four play-in, no bye', () => {
    const pic = playoffPicture([conf('East', 15)], 'nba');
    expect(pic[0]!.rows.length).toBe(10);
    expect(pic[0]!.rows[6]!.zone).toBe('extra');
    expect(pic[0]!.rows[0]!.zone).toBe('in');
  });
  it('a league with no seeds or no format yields nothing', () => {
    expect(playoffPicture([{ name: 'x', rows: [row('a', undefined, 1, 1)] }], 'nfl')).toEqual([]);
    expect(playoffPicture([conf('AFC', 16)], 'mlb')).toEqual([]);
  });
  it('standings keep the seed ESPN lists', () => {
    const st = normalizeStandings(fx('st_nba'), leagueById('nba')!);
    const seeded = st.groups.flatMap((g) => g.rows).filter((r) => r.seed);
    expect(seeded.length).toBeGreaterThan(5);
    expect(seeded.every((r) => Number.isInteger(r.seed) && r.seed! >= 1)).toBe(true);
  });
});
