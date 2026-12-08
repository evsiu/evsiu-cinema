// Sports audit (Dec 2026): a team page's games are centred on today. With the real Miami Heat schedule captured 7 Dec 2026 (82 games) the old
// "last 40 of the season" cut showed a January game as Next game and no results; the window must hold the Dec 7 game and the games before it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeTeam, teamWindow } from '../../server/src/sports/espn';
import { leagueById } from '../../shared/sports';

const sched = JSON.parse(readFileSync(new URL('../fixtures/espn2/nba-team14-schedule-2026-12-07.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-07T17:36:00Z');

describe('team page games window (real feed)', () => {
  it('the next game is the one tonight, and recent results are kept', () => {
    const t = normalizeTeam({ team: { id: '14', displayName: 'Miami Heat' } }, sched, leagueById('nba')!, '14', NOW);
    expect(sched.events).toHaveLength(82);
    expect(t.games).toHaveLength(40);
    const next = t.games.find((g) => g.state !== 'post');
    expect(next?.start.slice(0, 10)).toBe('2026-12-08'); // 7 PM ET on Dec 7 = 00:00Z Dec 8
    expect(next?.name).toMatch(/Miami Heat/);
    const played = t.games.filter((g) => g.state === 'post');
    expect(played.length).toBe(20);
    expect(played.every((g) => Date.parse(g.start) < NOW)).toBe(true);
  });
  it('pure window: short seasons untouched, early season starts at game 1, finished season keeps the end', () => {
    const g = (d: number, state: string) => ({ start: new Date(Date.UTC(2026, 9, 1) + d * 86_400_000).toISOString(), state });
    const season = Array.from({ length: 82 }, (_, i) => g(i * 2, i < 3 ? 'post' : 'pre'));
    expect(teamWindow(season.slice(0, 30), Date.UTC(2026, 9, 7))).toHaveLength(30);
    expect(teamWindow(season, Date.UTC(2026, 9, 7))[0]).toBe(season[0]);
    const done = season.map((x) => ({ ...x, state: 'post' }));
    expect(teamWindow(done, Date.UTC(2027, 5, 1))[39]).toBe(done[81]);
  });
});
