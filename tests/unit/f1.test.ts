import { describe, expect, it } from 'vitest';
import { foldSeason } from '../../server/src/sports/f1';

const driver = (id: string, g: string, f: string, code: string) => ({ driverId: id, givenName: g, familyName: f, code });
const res = (position: number, grid: number, d: ReturnType<typeof driver>, team: string, points: number, time?: string) => ({ position: String(position), positionText: String(position), grid: String(grid), points: String(points), status: 'Finished', Driver: d, Constructor: { constructorId: team, name: team }, ...(time ? { Time: { time }, FastestLap: { Time: { time: '1:39.0' } } } : {}) });
const A = driver('ant', 'Kimi', 'Antonelli', 'ANT');
const L = driver('lec', 'Charles', 'Leclerc', 'LEC');

const sched = { MRData: { RaceTable: { season: '2026', Races: [1, 2, 3].map((r) => ({ round: String(r), raceName: `Test ${r} Grand Prix`, date: `2026-0${r}-01`, Circuit: { circuitName: 'C', Location: { country: 'X', locality: 'Y' } } })) } } };
const results = {
  MRData: { RaceTable: { season: '2026', Races: [
    { round: '1', raceName: 'Test 1 Grand Prix', date: '2026-01-01', Circuit: { circuitName: 'C', Location: { country: 'X', locality: 'Y' } }, Results: [res(1, 2, L, 'ferrari', 25, '1:30:00.000'), res(2, 1, A, 'mercedes', 18)] },
    { round: '2', raceName: 'Test 2 Grand Prix', date: '2026-02-01', Circuit: { circuitName: 'C', Location: { country: 'X', locality: 'Y' } }, Results: [res(1, 1, A, 'mercedes', 25, '1:31:00.000'), res(2, 4, L, 'ferrari', 15)] },
  ] } },
};

describe('F1 season fold', () => {
  const s = foldSeason(sched, results);
  it('accumulates points per round and sorts the championship', () => {
    expect(s.drivers.map((d) => d.code)).toEqual(['ANT', 'LEC']);
    expect(s.drivers[0]!.progression).toEqual([18, 43]);
    expect(s.drivers[1]!.progression).toEqual([25, 40]);
    expect(s.drivers[0]!.wins).toBe(1);
    expect(s.drivers[0]!.podiums).toBe(2);
  });
  it('knows which rounds are done and the constructors', () => {
    expect(s.rounds.map((r) => r.done)).toEqual([true, true, false]);
    expect(s.constructors.map((c) => [c.name, c.points])).toEqual([['mercedes', 43], ['ferrari', 40]]);
  });
  it('the latest race lists places gained from the grid', () => {
    expect(s.last!.round).toBe(2);
    expect(s.last!.results[1]!.delta).toBe(2); // grid 4 → P2
    expect(s.last!.results[0]!.delta).toBe(0);
    expect(s.last!.results[0]!.fastest).toBe('1:39.0');
  });
  it('sprint points count toward the totals and the progression', () => {
    const withSprint = JSON.parse(JSON.stringify(results));
    withSprint.MRData.RaceTable.Races[0].SprintResults = [{ position: '1', points: '8', Driver: A, Constructor: { constructorId: 'mercedes', name: 'mercedes' } }];
    const f = foldSeason(sched, withSprint);
    expect(f.drivers.find((d) => d.code === 'ANT')!.progression).toEqual([26, 51]);
    expect(f.drivers.find((d) => d.code === 'ANT')!.wins).toBe(1); // a sprint win is not a race win
    expect(f.constructors.find((c) => c.name === 'mercedes')!.points).toBe(51);
  });
});
