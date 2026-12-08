// R14 (sports audit, Dec 2026): where a person is the subject (golf, tennis, MMA) the page shows their real photo. ESPN's scoreboard gives golf
// leaderboards only the athlete id; the mapper builds the headshot URL (the BFF signs it; a missing photo becomes an initials badge, never a body).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { athleteHeadshot, normalizeScoreboard } from '../../server/src/sports/espn';
import { proxyHeadshots } from '../../server/src/sports/portraits';
import { leagueById } from '../../shared/sports';

const pga = JSON.parse(readFileSync(new URL('../fixtures/espn2/pga-scoreboard-2026-12-07.json', import.meta.url), 'utf8'));

describe('athlete headshots from ids (real PGA feed, 7 Dec 2026)', () => {
  it('every leaderboard entry of the Hero World Challenge gets a headshot; Scheffler (9478) leads', () => {
    const sb = normalizeScoreboard(pga, leagueById('pga')!, '2026-12-07');
    const f = sb.games[0]!.field!;
    expect(f.length).toBe(20);
    expect(f[0]).toMatchObject({ name: 'Scottie Scheffler', headshot: 'https://a.espncdn.com/i/headshots/golf/players/full/9478.png' });
    expect(f.every((x) => x.headshot?.startsWith('https://a.espncdn.com/i/headshots/golf/players/full/'))).toBe(true);
    // Each row carries the athlete id so the leaderboard opens the player page (R2).
    expect(f[0]!.athleteId).toBe('9478');
    expect(f.every((x) => /^\d+$/.test(x.athleteId ?? ''))).toBe(true);
  });
  it('the BFF turns them into the signed portrait route', () => {
    const sb = normalizeScoreboard(pga, leagueById('pga')!, '2026-12-07');
    const out = proxyHeadshots(sb, 'pga', { sign: () => 'S' } as never);
    expect(out.games[0]!.field![0]!.headshot).toBe('/api/img/portrait/pga/9478?kind=cutout&sig=S');
  });
  it('no id, a team row or an unknown sport: nothing invented', () => {
    expect(athleteHeadshot(leagueById('pga')!, { athlete: { displayName: 'X' } })).toBeUndefined();
    expect(athleteHeadshot(leagueById('nba')!, { type: 'team', id: '14' })).toBeUndefined();
    expect(athleteHeadshot(leagueById('180659')!, { type: 'athlete', id: '5' })).toBeUndefined();
    expect(athleteHeadshot(leagueById('atp')!, { type: 'athlete', id: '3623' })).toBe('https://a.espncdn.com/i/headshots/tennis/players/full/3623.png');
  });
});
