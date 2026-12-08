import { describe, expect, it } from 'vitest';
import { extraBoards } from '../../server/src/sports/sportsextra';

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const NOW = Date.UTC(2026, 6, 1);

describe('extraBoards', () => {
  it('builds MLB boards with headshots', async () => {
    const f = (async (u: string) => reply(u.includes('hitting') ? { leagueLeaders: [{ leaderCategory: 'onBasePlusSlugging', leaders: [{ person: { id: 1, fullName: 'A B' }, team: { name: 'New York Yankees' }, value: '1.012' }] }] } : { leagueLeaders: [] })) as unknown as typeof fetch;
    const b = await extraBoards('mlb', f, NOW);
    expect(b).toHaveLength(1);
    expect(b[0]!.label).toBe('OPS');
    expect(b[0]!.rows[0]).toMatchObject({ name: 'A B', team: 'Yankees', value: '1.012' });
    expect(b[0]!.rows[0]!.headshot).toContain('img.mlbstatic.com');
  });
  it('formats NHL values and rejects foreign image hosts', async () => {
    const f = (async (u: string) => reply(u.includes('skater') ? { plusMinus: [{ firstName: { default: 'C' }, lastName: { default: 'D' }, teamAbbrev: 'EDM', value: 31, headshot: 'https://evil.example/x.png' }], toi: [{ firstName: { default: 'E' }, lastName: { default: 'F' }, value: 1500 }] } : { savePctg: [{ firstName: { default: 'G' }, lastName: { default: 'H' }, value: 0.9234 }] })) as unknown as typeof fetch;
    const b = await extraBoards('nhl', f, NOW);
    const by = (k: string) => b.find((x) => x.key === k)!;
    expect(by('nhl.plusMinus').rows[0]).toMatchObject({ value: '+31', headshot: undefined });
    expect(by('nhl.toi').rows[0]!.value).toBe('25:00');
    expect(by('nhl.savePctg').rows[0]!.value).toBe('.923');
  });
  it('builds F1 boards and survives a dead feed', async () => {
    const f = (async (u: string) => reply(u.includes('driver') ? { MRData: { StandingsTable: { StandingsLists: [{ DriverStandings: [{ points: '100', wins: '3', Driver: { givenName: 'M', familyName: 'V' }, Constructors: [{ name: 'RB' }] }] }] } } } : { MRData: { StandingsTable: { StandingsLists: [{ ConstructorStandings: [{ points: '150', Constructor: { name: 'RB' } }] }] } } })) as unknown as typeof fetch;
    const b = await extraBoards('f1', f, NOW);
    expect(b.map((x) => x.key)).toEqual(['f1.points', 'f1.wins', 'f1.constructors']);
    const dead = (async () => { throw new Error('x'); }) as unknown as typeof fetch;
    expect(await extraBoards('f1', dead, NOW)).toEqual([]);
    expect(await extraBoards('nfl', f, NOW)).toEqual([]);
  });
});
