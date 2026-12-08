import { describe, expect, it } from 'vitest';
import { leagueById } from '../../shared/sports';
import { normalizePlayer, normalizeRoster, normalizeTeamStats } from '../../server/src/sports/espn';
import { mockPlayerPage, mockPlayerId } from '../../web/src/data/mock/sportsHub';

const nba = leagueById('nba')!;
const athlete = { athlete: { id: '3945274', displayName: 'Luka Doncic', displayJersey: '#77', position: { displayName: 'Guard' }, headshot: { href: 'https://a.espncdn.com/i/headshots/nba/players/full/3945274.png' }, team: { id: '13', displayName: 'Los Angeles Lakers', abbreviation: 'LAL', color: '552583', alternateColor: 'fdb927', logos: [{ href: 'https://a.espncdn.com/i/teamlogos/nba/500/lal.png' }] }, displayHeight: "6' 8\"", age: 27, statsSummary: { displayName: '2026-27 regular season stats', statistics: [{ shortDisplayName: 'PPG', displayValue: '34.3', rankDisplayValue: '1st', value: 34.3 }] } } };
const overview = { statistics: { labels: ['GP', 'PTS'], splits: [{ displayName: 'Regular Season', stats: ['3', '34.3'] }, { displayName: 'Career', stats: ['517', '29.3'] }] }, awards: [{ name: 'All-NBA 1st Team', displayCount: '6x' }], rotowire: { headline: 'Doncic posted 52', story: 'A masterclass.' }, news: [{ id: 1, headline: 'Story', images: [{ url: 'https://a.espncdn.com/x.jpg' }] }], nextGame: { league: { events: [{ id: '401', date: '2026-10-28T03:00Z', name: 'Portland at LA', competitors: [{ id: '13', homeAway: 'home' }, { id: '22', homeAway: 'away', team: { displayName: 'Portland Trail Blazers' } }] }] } } };
const gamelog = { labels: ['MIN', 'PTS'], events: { '1': { gameDate: '2026-10-25T21:00Z', atVs: '@', gameResult: 'W', score: '132-123', opponent: { abbreviation: 'UTAH' } }, '2': { gameDate: '2026-10-24T02:00Z', atVs: 'vs', gameResult: 'L', score: '117-125', opponent: { abbreviation: 'DEN' } } }, seasonTypes: [{ categories: [{ events: [{ eventId: '1', stats: ['38', '52'] }, { eventId: '2', stats: ['37', '23'] }] }] }] };

describe('round 28: player pages', () => {
  it('turns ESPN athlete data into the page model', () => {
    const p = normalizePlayer(athlete, overview, gamelog, nba, '3945274');
    expect(p.name).toBe('Luka Doncic');
    expect(p.team?.color).toBe('552583');
    expect(p.headline[0]).toMatchObject({ label: 'PPG', value: '34.3', rank: '1st' });
    expect(p.table?.rows.map((r) => r.label)).toEqual(['Regular Season', 'Career']);
    expect(p.gamelog?.chart).toBe(1); // PTS drives the bars
    expect(p.gamelog?.games.map((g) => g.n)).toEqual([52, 23]); // newest first
    expect(p.gamelog?.games[0]).toMatchObject({ opp: 'UTAH', home: false, result: 'W' });
    expect(p.awards[0]).toEqual({ name: 'All-NBA 1st Team', count: '6x' });
    expect(p.next?.opp).toBe('Portland Trail Blazers');
    expect(p.next?.home).toBe(true);
  });
  it('survives a feed with nothing but the athlete', () => {
    const p = normalizePlayer({ athlete: { id: '1', displayName: 'X Y' } }, {}, {}, nba, '1');
    expect(p.name).toBe('X Y');
    expect(p.gamelog).toBeUndefined();
    expect(p.table).toBeUndefined();
    expect(p.headline).toEqual([]);
  });
  it('reads flat and position-grouped rosters', () => {
    expect(normalizeRoster({ athletes: [{ id: '1', displayName: 'A', jersey: '3', position: { abbreviation: 'G' } }], coach: [{ firstName: 'J', lastName: 'R' }] })).toMatchObject({ roster: [{ id: '1', name: 'A', jersey: '3', pos: 'G' }], coach: 'J R' });
    expect(normalizeRoster({ athletes: [{ position: 'offense', items: [{ id: '9', displayName: 'Q' }] }] }).roster[0]).toMatchObject({ id: '9', group: 'offense' });
  });
  it('lists the headline team numbers first', () => {
    const s = normalizeTeamStats({ results: { stats: { categories: [{ stats: [{ name: 'fouls', displayName: 'Fouls', displayValue: '20' }, { name: 'avgPoints', displayName: 'Points Per Game', displayValue: '112', rankDisplayValue: '4th' }] }] } } });
    expect(s[0]).toMatchObject({ label: 'Points Per Game', value: '112', rank: '4th' });
  });
  it('the demo player page is complete and deterministic', () => {
    const id = mockPlayerId('J. Okafor');
    const a = mockPlayerPage('nba', id, 1_700_000_000_000);
    expect(a.name).toBe('J. Okafor');
    expect(a.gamelog?.games.length).toBe(16); // the form chart shows the latest 10; splits use all
    expect(mockPlayerPage('nba', id, 1_700_000_000_000)).toEqual(a);
  });
});
