import { describe, expect, it } from 'vitest';
import { normalizeTeam } from '../../server/src/sports/espn';
import { leagueById } from '../../shared/sports';

const info = { team: { displayName: 'Boston Celtics', abbreviation: 'BOS', color: '007a33', location: 'Boston', standingSummary: '1st in Atlantic Division', logos: [{ href: 'https://a.espncdn.com/i/teamlogos/nba/500/bos.png' }], record: { items: [{ summary: '60-22' }] } } };
const ev = (id: string, date: string, state: string, a: string, b: string) => ({
  id, date, name: 'x',
  competitions: [{ id, date, status: { type: { state, shortDetail: state === 'post' ? 'Final' : '7:00 PM' } }, competitors: [
    { homeAway: 'home', id: '2', team: { id: '2', displayName: 'Boston Celtics', abbreviation: 'BOS' }, score: state === 'pre' ? undefined : { displayValue: a }, winner: Number(a) > Number(b) },
    { homeAway: 'away', id: '5', team: { id: '5', displayName: 'Miami Heat', abbreviation: 'MIA' }, score: state === 'pre' ? undefined : { displayValue: b }, winner: Number(b) > Number(a) },
  ] }],
});

describe('normalizeTeam', () => {
  it('reads the team header and flattens the schedule scores, oldest first', () => {
    const t = normalizeTeam(info, { events: [ev('2', '2026-10-30T00:00:00Z', 'pre', '0', '0'), ev('1', '2026-10-20T00:00:00Z', 'post', '110', '99')] }, leagueById('nba')!, '2');
    expect(t.name).toBe('Boston Celtics');
    expect(t.record).toBe('60-22');
    expect(t.standing).toBe('1st in Atlantic Division');
    expect(t.color).toBe('007a33');
    expect(t.games.map((g) => g.id)).toEqual(['1', '2']);
    expect(t.games[0]!.sides![1]!.score).toBe('110');
    expect(t.games[1]!.state).toBe('pre');
  });
  it('survives an empty schedule', () => {
    expect(normalizeTeam(info, {}, leagueById('nba')!, '2').games).toEqual([]);
  });
});
