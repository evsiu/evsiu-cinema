import { describe, expect, it } from 'vitest';
import { countdown, driverMoves, fastestLap, gapLabel, lastRound, moveLabel, nextRound, nextSession, sessionState, sessionTime, startingGrid, teamMoves } from '../../shared/f1-ui';
import { foldSeason, isoOf, sessionsOf } from '../../server/src/sports/f1';
import type { F1Driver, F1Result, F1Round, F1Session } from '../../shared/sports';

const drv = (id: string, progression: number[]): F1Driver => ({ id, code: id.toUpperCase(), name: id, team: 't', color: '#fff', points: progression[progression.length - 1] ?? 0, wins: 0, podiums: 0, progression });
const res = (code: string, grid: number, pos: number, time = '', fastest?: string, flRank?: number): F1Result => ({ pos: String(pos), grid, driver: code, code, team: 't', color: '#fff', time, fastest, flRank, points: 0, status: 'Finished', delta: grid - pos });
const rnd = (round: number, done: boolean): F1Round => ({ round, name: `R${round}`, short: `R${round}`, date: '2026-03-01', circuit: 'C', country: 'X', done });

describe('championship movement', () => {
  it('compares the table now with the table before the last round', () => {
    // before: A 25, B 18, C 15. now: A 43, C 40, B 36 -> C up 1, B down 1
    const rows = [drv('a', [25, 43]), drv('c', [15, 40]), drv('b', [18, 36])];
    const m = driverMoves(rows);
    expect(m.get('a')).toBe(0);
    expect(m.get('c')).toBe(1);
    expect(m.get('b')).toBe(-1);
  });
  it('shows no movement after a single round', () => {
    const m = driverMoves([drv('a', [25]), drv('b', [18])]);
    expect([...m.values()]).toEqual([0, 0]);
  });
  it('a driver who scored for the first time enters from the back', () => {
    const m = driverMoves([drv('a', [25, 50]), drv('b', [0, 18]), drv('c', [10, 10])]);
    expect(m.get('b')).toBe(1); // before: a 25, c 10, b 0 -> now a, b, c: b up 1, c down 1
    expect(m.get('c')).toBe(-1);
  });
  it('constructors use the same rule', () => {
    const m = teamMoves([{ name: 'X', color: '', points: 60, wins: 0, progression: [10, 60] }, { name: 'Y', color: '', points: 40, wins: 0, progression: [30, 40] }]);
    expect(m.get('X')).toBe(1);
    expect(m.get('Y')).toBe(-1);
  });
  it('labels', () => {
    expect([moveLabel(2), moveLabel(-1), moveLabel(0)]).toEqual(['▲2', '▼1', '–']);
  });
});

describe('rounds and sessions', () => {
  it('next and last round', () => {
    const r = [rnd(1, true), rnd(2, true), rnd(3, false), rnd(4, false)];
    expect(nextRound(r)!.round).toBe(3);
    expect(lastRound(r)!.round).toBe(2);
    expect(nextRound([rnd(1, true)])).toBeUndefined();
    expect(lastRound([rnd(1, false)])).toBeUndefined();
  });
  const list: F1Session[] = [{ key: 'fp1', name: 'Practice 1', start: '2026-03-13T03:30:00.000Z' }, { key: 'quali', name: 'Qualifying', start: '2026-03-14T07:00:00.000Z' }, { key: 'race', name: 'Race', start: '2026-03-15T06:00:00.000Z' }];
  const at = (iso: string) => Date.parse(iso);
  it('the next session, counting a running one until two hours after its start', () => {
    expect(nextSession(list, at('2026-03-13T00:00:00Z'))!.key).toBe('fp1');
    expect(nextSession(list, at('2026-03-13T04:00:00Z'))!.key).toBe('fp1'); // running
    expect(nextSession(list, at('2026-03-13T06:00:00Z'))!.key).toBe('quali');
    expect(nextSession(list, at('2026-03-16T00:00:00Z'))).toBeUndefined();
  });
  it('session state', () => {
    expect(sessionState(list[1]!, at('2026-03-14T06:00:00Z'))).toBe('next');
    expect(sessionState(list[1]!, at('2026-03-14T08:00:00Z'))).toBe('live');
    expect(sessionState(list[1]!, at('2026-03-14T09:30:00Z'))).toBe('done');
  });
  it('local time in a given zone', () => {
    expect(sessionTime('2026-03-14T07:00:00.000Z', 'Australia/Melbourne')).toEqual({ day: 'Sat, Mar 14', time: '6:00 PM' });
    expect(sessionTime('2026-03-14T07:00:00.000Z', 'America/Phoenix').time).toBe('12:00 AM');
  });
  it('countdown parts and clamp', () => {
    expect(countdown(Date.UTC(2026, 0, 3, 5, 30), Date.UTC(2026, 0, 1, 4, 0))).toEqual({ d: 2, h: 1, m: 30, over: false });
    expect(countdown(10, 20)).toEqual({ d: 0, h: 0, m: 0, over: true });
  });
});

describe('race helpers', () => {
  const r = [res('AAA', 3, 1, '1:30:00.000', '1:39.5', 2), res('BBB', 1, 2, '+4.2', '1:39.1', 1), res('CCC', 0, 3, '+9.1'), res('DDD', 2, 4, 'Lapped')];
  it('starting grid is in slot order, pit-lane starts last', () => {
    expect(startingGrid(r).map((x) => x.code)).toEqual(['BBB', 'DDD', 'AAA', 'CCC']);
  });
  it('fastest lap uses the feed rank, else the quickest time', () => {
    expect(fastestLap(r)!.code).toBe('BBB');
    expect(fastestLap([res('A', 1, 1, '', '1:40.2'), res('B', 2, 2, '', '1:39.9')])!.code).toBe('B');
    expect(fastestLap([res('A', 1, 1)])).toBeUndefined();
  });
  it('gap label: leader shows race time, others the gap or status', () => {
    expect(gapLabel(r[0]!, 0)).toBe('1:30:00.000');
    expect(gapLabel(r[1]!, 1)).toBe('+4.2');
    expect({ ...r[3]!, time: '' }.time).toBe('');
    expect(gapLabel({ ...r[3]!, time: '' }, 3)).toBe('Finished');
  });
});

describe('schedule folding (Jolpica)', () => {
  const row = { round: '1', raceName: 'Australian Grand Prix', date: '2026-03-15', time: '04:00:00Z', Circuit: { circuitName: 'Albert Park', Location: { lat: '-37.8497', long: '144.968', locality: 'Melbourne', country: 'Australia' } }, FirstPractice: { date: '2026-03-13', time: '01:30:00Z' }, Qualifying: { date: '2026-03-14', time: '05:00:00Z' }, Sprint: { date: '2026-03-14', time: '01:00:00Z' } };
  it('iso instants need a time', () => {
    expect(isoOf('2026-03-15', '04:00:00Z')).toBe('2026-03-15T04:00:00.000Z');
    expect(isoOf('2026-03-15', undefined)).toBeUndefined();
  });
  it('sessions come out in start order with the race last', () => {
    expect(sessionsOf(row).map((s) => s.key)).toEqual(['fp1', 'sprint', 'quali', 'race']);
    expect(sessionsOf({ date: '2026-03-15' })).toEqual([]);
  });
  it('rounds carry start, locality, coordinates and sessions; constructors carry progression', () => {
    const s = foldSeason({ MRData: { RaceTable: { season: '2026', Races: [row] } } }, { MRData: { RaceTable: { season: '2026', Races: [{ ...row, Results: [{ position: '1', positionText: '1', grid: '2', points: '25', status: 'Finished', Driver: { driverId: 'x', code: 'XXX', givenName: 'A', familyName: 'B' }, Constructor: { constructorId: 'ferrari', name: 'Ferrari' }, Time: { time: '1:30:00.000' }, FastestLap: { rank: '1', Time: { time: '1:20.0' } } }] }] } } });
    expect(s.rounds[0]).toMatchObject({ start: '2026-03-15T04:00:00.000Z', locality: 'Melbourne', lat: -37.8497, lng: 144.968, done: true });
    expect(s.rounds[0]!.sessions!.length).toBe(4);
    expect(s.constructors[0]!.progression).toEqual([25]);
    expect(s.last!.results[0]!.flRank).toBe(1);
  });
});
