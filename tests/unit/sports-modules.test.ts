import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ballSpot, baseSituation, footballDrives, soccerShots } from '../../server/src/sports/espn-modules';
import { normalizeSummary } from '../../server/src/sports/espn';
import { parChip, setMargins } from '../../shared/sports-ui';
import { driveBar, driveTally, driveX, layoutStats, pitchPos, shotBins, shotTally, sogByPeriod, statValue } from '../../shared/sports-game-ui';
import { leagueById, type ShotPoint, type SoccerShot, type StatPair } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/espn/${n}.json`, import.meta.url), 'utf8'));
const stat = (label: string, away: string, home: string): StatPair => ({ label, away, home, awayN: statValue(away), homeN: statValue(home) });

describe('baseSituation (MLB diamond)', () => {
  it('reads outs, count, runners and who is up', () => {
    const b = baseSituation({ outs: 1, balls: 2, strikes: 1, onFirst: { id: 1 }, onThird: { id: 3 }, batter: { athlete: { displayName: 'R. Alvarado' } }, pitcher: { athlete: { displayName: 'L. Hendricks' } } }, 'away')!;
    expect(b.bases).toEqual([true, false, true]);
    expect([b.outs, b.balls, b.strikes]).toEqual([1, 2, 1]);
    expect(b.batter).toBe('R. Alvarado');
    expect(b.side).toBe('away');
  });
  it('is absent without a count, and refuses impossible counts', () => {
    expect(baseSituation(undefined)).toBeUndefined();
    expect(baseSituation({ outs: 1 })).toBeUndefined();
    expect(baseSituation({ outs: 4, balls: 0, strikes: 0 })).toBeUndefined();
    expect(baseSituation({ outs: 0, balls: 5, strikes: 0 })).toBeUndefined();
  });
});

describe('footballDrives (real ESPN drives fixture)', () => {
  const j = fx('sum_nfl_drives');
  const ids = new Map<string, 'away' | 'home'>([['33', 'away'], ['2', 'home']]);
  const abbr = { away: 'BAL', home: 'BUF' };
  const d = footballDrives(j.drives, ids, abbr);
  it('turns "BUF 40" into yards from the offence own goal line', () => {
    expect(d[0]).toMatchObject({ side: 'home', start: 40, end: 100, kind: 'td', scoring: true, result: 'TD', yards: 60 });
    // BAL drive starts on its own 29 ("BAL 29"), BAL being the other team: 29 from its goal
    expect(d[1]).toMatchObject({ side: 'away', start: 29, end: 29, kind: 'punt' });
  });
  it('a field goal drive ends in the opponent half', () => {
    expect(d[2]).toMatchObject({ side: 'home', kind: 'fg', start: 43, end: 62 });
  });
  it('skips drives whose spot cannot be read or whose team is unknown', () => {
    expect(footballDrives({ previous: [{ id: 'x', team: { id: '99' }, start: { text: 'BUF 40' }, end: { text: 'BUF 50' } }] }, ids, abbr)).toEqual([]);
    expect(footballDrives({ previous: [{ id: 'x', team: { id: '2' }, start: { text: 'XYZ 40' }, end: { text: 'BUF 50' }, shortDisplayResult: 'PUNT' }] }, ids, abbr)).toEqual([]);
    expect(footballDrives(undefined, ids, abbr)).toEqual([]);
  });
  it('maps bars so away attacks right and home left', () => {
    expect(driveX('away', 30)).toBe(30);
    expect(driveX('home', 30)).toBe(70);
    expect(driveBar({ side: 'home', start: 40, end: 100 })).toEqual({ x: 0, w: 60 });
    expect(driveBar({ side: 'away', start: 29, end: 29 }).w).toBeGreaterThan(0);
    const t = driveTally(d);
    expect(t.home.drives + t.away.drives).toBe(d.length);
  });
  it('ball spot: possession side and distance from its own goal', () => {
    expect(ballSpot({ possession: '2', yardsToEndzone: 31, down: 2, distance: 7, downDistanceText: '2nd & 7 at BAL 31' }, ids)).toEqual({ side: 'home', progress: 69, down: 2, distance: 7, text: '2nd & 7 at BAL 31' });
    expect(ballSpot({ possession: '77', yardsToEndzone: 31 }, ids)).toBeUndefined();
    expect(ballSpot({ possession: '2' }, ids)).toBeUndefined();
  });
  it('flows through normalizeSummary: drives for football, none for other sports', () => {
    const out = normalizeSummary(j, leagueById('nfl')!);
    expect(out.drives?.length).toBeGreaterThanOrEqual(2);
    expect(normalizeSummary(j, leagueById('nba')!).drives).toBeUndefined();
  });
});

describe('soccerShots (real ESPN commentary fixture)', () => {
  const j = fx('sum_epl_shots');
  const out = normalizeSummary(j, leagueById('eng.1')!);
  it('keeps only located shots, with a result and a minute', () => {
    const s = out.soccerShots!;
    expect(s.length).toBeGreaterThanOrEqual(25);
    expect(s.every((q) => q.x >= 0 && q.x <= 100 && q.y >= 0 && q.y <= 100)).toBe(true);
    expect(s.filter((q) => q.result === 'goal').length).toBe(2); // the goal and the scored penalty
    expect(s[0]).toMatchObject({ side: 'home', clock: "8'" }); // Chelsea is the home side in this feed
  });
  it('is absent for a pre-game, a non-soccer league, or fewer than five located shots', () => {
    expect(soccerShots([], new Map())).toBeUndefined();
    const few = [{ sequence: 1, play: { id: '1', type: { text: 'Shot On Target' }, team: { displayName: 'A' }, clock: { value: 60, displayValue: "1'" }, fieldPositionX: 80, fieldPositionY: 40 } }];
    expect(soccerShots(few, new Map([['A', 'away']]))).toBeUndefined();
    const pre = { ...j, header: { ...j.header, competitions: [{ ...j.header.competitions[0], status: { type: { state: 'pre' } } }] } };
    expect(normalizeSummary(pre, leagueById('eng.1')!).soccerShots).toBeUndefined();
    expect(normalizeSummary(j, leagueById('nba')!).soccerShots).toBeUndefined();
  });
  it('a shot without a position or with an unknown team is dropped', () => {
    const mk = (x: unknown, team = 'A') => ({ sequence: 1, play: { id: String(Math.random()), type: { text: 'Shot Off Target' }, team: { displayName: team }, clock: { value: 600, displayValue: "10'" }, fieldPositionX: x, fieldPositionY: 30 } });
    const list = [mk(80), mk(81), mk(82), mk(83), mk(84), mk(undefined), mk(150), mk(80, 'Nobody')];
    expect(soccerShots(list, new Map([['A', 'away']]))!.length).toBe(5);
  });
  it('geometry: home shots turn round, bins count per quarter hour', () => {
    expect(pitchPos({ side: 'away', x: 90, y: 30 })).toEqual({ x: 90, y: 30 });
    expect(pitchPos({ side: 'home', x: 90, y: 30 })).toEqual({ x: 10, y: 70 });
    const shots: SoccerShot[] = [
      { id: '1', side: 'away', result: 'goal', minute: 3, clock: "3'", x: 90, y: 50 }, { id: '2', side: 'home', result: 'off', minute: 14, clock: "14'", x: 80, y: 50 },
      { id: '3', side: 'home', result: 'on', minute: 47, clock: "47'", x: 80, y: 50 }, { id: '4', side: 'away', result: 'block', minute: 94, clock: "90'+4'", x: 80, y: 50 },
    ];
    const b = shotBins(shots);
    expect(b.length).toBe(6);
    expect(b[0]).toMatchObject({ away: 1, home: 1, goals: 1 });
    expect(b[3]!.home).toBe(1);
    expect(b[5]!.away).toBe(1); // stoppage time stays in the last slice
    expect(shotTally(shots, 'home')).toEqual({ total: 2, on: 1, goals: 0, blocked: 0, off: 1 });
  });
});

describe('sogByPeriod (hockey)', () => {
  const p = (id: string, side: 'away' | 'home', result: ShotPoint['result'], period?: string): ShotPoint => ({ id, x: 50, y: 0, side, made: result === 'goal', result, text: '', period });
  it('counts goals and saves only, per period, with OT labelled', () => {
    const r = sogByPeriod([p('1', 'away', 'goal', '1'), p('2', 'away', 'save', '1'), p('3', 'home', 'miss', '1'), p('4', 'home', 'save', '2'), p('5', 'away', 'block', '2'), p('6', 'home', 'goal', '4')])!;
    expect(r.labels).toEqual(['P1', 'P2', 'OT']);
    expect(r.away).toEqual([2, 0, 0]);
    expect(r.home).toEqual([0, 1, 1]);
  });
  it('is absent without periods or without any shot on goal', () => {
    expect(sogByPeriod([p('1', 'away', 'goal')])).toBeUndefined();
    expect(sogByPeriod([p('1', 'away', 'miss', '1')])).toBeUndefined();
  });
});

describe('layoutStats (per-sport team stat bars)', () => {
  it('soccer: possession first as a split, shots before fouls, percent not relative', () => {
    const r = layoutStats('soccer', [stat('Fouls', '8', '11'), stat('Shots', '18', '9'), stat('Possession', '58.7%', '41.3%'), stat('Pass %', '90%', '80%')]);
    expect(r.map((x) => x.pair.label)).toEqual(['Possession', 'Shots', 'Pass %', 'Fouls']);
    expect(r[0]!.kind).toBe('split');
    expect(r[0]!.af + r[0]!.hf).toBeCloseTo(1);
    expect(r[2]).toMatchObject({ kind: 'pct', af: 0.9, hf: 0.8 });
    expect(r[1]).toMatchObject({ kind: 'count', af: 1 });
  });
  it('lower-is-better stats are flagged; time of possession reads minutes and seconds', () => {
    const r = layoutStats('football', [stat('Turnovers', '2', '1'), stat('Possession', '30:12', '29:48'), stat('Total Yards', '350', '300')]);
    expect(r.map((x) => x.pair.label)).toEqual(['Total Yards', 'Turnovers', 'Possession']);
    expect(r[1]!.lowerBetter).toBe(true);
    expect(r[2]!.a).toBe(1812);
    expect(statValue('5-12')).toBe(5);
  });
  it('caps at the limit, keeps unknown stats after the sport ones, never invents', () => {
    const many = Array.from({ length: 20 }, (_, i) => stat(`Stat ${i}`, '1', '2'));
    expect(layoutStats('hockey', many, 6)).toHaveLength(6);
    expect(layoutStats('hockey', [stat('Zzz', '1', '2'), stat('Hits', '10', '12')]).map((x) => x.pair.label)).toEqual(['Hits', 'Zzz']);
    expect(layoutStats('soccer', [])).toEqual([]);
    const zero = layoutStats('soccer', [stat('Possession', '0', '0')]);
    expect(zero[0]!.kind).toBe('count');
  });
});

describe('tennis sets and golf chips', () => {
  it('setMargins pairs the sets and says who led each', () => {
    expect(setMargins(['6', '3', '7'], ['4', '6', '5'])).toEqual([{ a: 6, h: 4, lead: 'away' }, { a: 3, h: 6, lead: 'home' }, { a: 7, h: 5, lead: 'away' }]);
    expect(setMargins(['6'], ['4', '6'])).toBeUndefined();
    expect(setMargins(['x'], ['4'])).toBeUndefined();
    expect(setMargins(undefined, undefined)).toBeUndefined();
  });
  it('parChip: under par, even, over, other text', () => {
    expect(parChip('-16')).toEqual({ text: '−16', tone: 'under' });
    expect(parChip('−8')).toEqual({ text: '−8', tone: 'under' });
    expect(parChip('+3')).toEqual({ text: '+3', tone: 'over' });
    expect(parChip('E')).toEqual({ text: 'E', tone: 'even' });
    expect(parChip('CUT')).toEqual({ text: 'CUT', tone: 'none' });
    expect(parChip(undefined).tone).toBe('none');
  });
});
