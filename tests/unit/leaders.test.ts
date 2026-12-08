import { describe, expect, it } from 'vitest';
import { normalizeLeaders, normalizeStandings } from '../../server/src/sports/espn';
import { leagueById, leaderDefs, leagueTheme, LEAGUES } from '../../shared/sports';

const byAthlete = {
  categories: [{ name: 'offensive', names: ['avgPoints', 'avgAssists'] }],
  athletes: [
    { athlete: { displayName: 'Luka Doncic', headshot: { href: 'https://a.espncdn.com/i/headshots/nba/players/full/3945274.png' }, teamShortName: 'LAL', teamId: '13', teamLogos: [{ href: 'https://a.espncdn.com/i/teamlogos/nba/500/lal.png' }] }, categories: [{ name: 'offensive', totals: ['35.1', '8.0'], values: [35.1, 8] }] },
    { athlete: { displayName: 'Nobody', teamShortName: 'XXX' }, categories: [{ name: 'offensive', totals: ['0.0', '0.0'], values: [0, 0] }] },
    { athlete: { displayName: 'Evil', headshot: { href: 'https://evil.example/x.png' } }, categories: [{ name: 'offensive', totals: ['20.0', '1.0'], values: [20, 1] }] },
  ],
};

describe('league leaders', () => {
  it('reads a stat by category + name, skips zeros, and only keeps ESPN-hosted images', () => {
    const b = normalizeLeaders(byAthlete, { key: 'offensive.avgPoints', label: 'Points', cat: 'offensive', stat: 'avgPoints' });
    expect(b.rows.map((r) => r.name)).toEqual(['Luka Doncic', 'Evil']);
    expect(b.rows[0]).toMatchObject({ rank: 1, value: '35.1', team: 'LAL', headshot: expect.stringContaining('espncdn.com') });
    expect(b.rows[1]!.headshot).toBeUndefined();
  });
  it('returns an empty board for an unknown stat', () => {
    expect(normalizeLeaders(byAthlete, { key: 'k', label: 'x', cat: 'offensive', stat: 'nope' }).rows).toEqual([]);
  });
  it('every US league has stat boards and every league has a theme', () => {
    for (const id of ['nba', 'nfl', 'nhl', 'mlb', 'wnba']) expect(leaderDefs(leagueById(id)!).length).toBeGreaterThan(3);
    for (const l of LEAGUES) expect(leagueTheme(l.id).a).toMatch(/^#/);
  });
});

describe('racing standings', () => {
  it('maps drivers (athlete entries) with points and wins', () => {
    const j = {
      children: [{ name: 'Driver Standings', standings: { entries: [{ athlete: { id: '5829', displayName: 'Kimi Antonelli', abbreviation: 'ANT', flag: { href: 'https://a.espncdn.com/i/teamlogos/countries/500/ita.png' } }, stats: [{ name: 'rank', displayValue: '1' }, { name: 'championshipPts', displayValue: '365' }, { name: 'wins', displayValue: '4' }] }] } }],
    };
    const st = normalizeStandings(j, leagueById('f1')!);
    expect(st.columns.map((c) => c.key)).toEqual(['pts', 'wins']);
    expect(st.groups[0]!.rows[0]).toMatchObject({ rank: 1, values: { pts: '365', wins: '4' } });
    expect(st.groups[0]!.rows[0]!.team.name).toBe('Kimi Antonelli');
    expect(st.groups[0]!.rows[0]!.team.flag).toContain('ita.png');
  });
});
