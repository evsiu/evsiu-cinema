// Sports v2 Games list (shared/sports-games.ts): one chronological list over a window of days, grouped by the viewer's day, each game
// matched to its recording or timer.
import { describe, expect, it } from 'vitest';
import { buildGameList, dayLabel, gamesWindow, localDay, matchesGame, recForGame } from '../../shared/sports-games';
import type { SportGame } from '../../shared/sports';
import type { Recording, RecordingsData, Timer } from '../../shared/types';

const NOW = new Date(2026, 11, 14, 20, 0).getTime(); // Mon 14 Dec 2026, 8 PM local
const at = (dayOff: number, h: number, m = 0) => new Date(2026, 11, 14 + dayOff, h, m).toISOString();
const game = (id: string, start: string, state: SportGame['state'], away = 'Boston Celtics', home = 'New York Knicks', broadcast = 'ESPN'): SportGame => ({
  id, name: `${away} at ${home}`, start, state, detail: '', broadcast,
  sides: [{ name: away, short: away.slice(0, 3).toUpperCase() }, { name: home, short: home.slice(0, 3).toUpperCase() }],
});
const rec = (p: Partial<Recording>): Recording => ({ id: 'rec-1', title: 'NBA Basketball', episode: 'Boston Celtics at New York Knicks', channelId: 'c1', channelName: 'ESPN', start: at(-1, 19), end: at(-1, 22), status: 'completed', ...p });
const dvr = (recordings: Recording[] = [], scheduled: Timer[] = []): RecordingsData => ({ recordings, scheduled, series: [] });

describe('the window of days', () => {
  it('looks further for weekly football', () => {
    expect(gamesWindow({ sport: 'football' })).toEqual({ back: 7, ahead: 7 });
    expect(gamesWindow({ sport: 'basketball' })).toEqual({ back: 3, ahead: 5 });
  });
});

describe('day labels', () => {
  it('names the days next to today, the rest by weekday and date', () => {
    expect(dayLabel(localDay(NOW), NOW)).toBe('Today');
    expect(dayLabel(localDay(NOW + 86_400_000), NOW)).toBe('Tomorrow');
    expect(dayLabel(localDay(NOW - 86_400_000), NOW)).toBe('Yesterday');
    expect(dayLabel('2026-12-12', NOW)).toBe('Sat 12');
    expect(dayLabel('2026-12-17', NOW)).toBe('Thu 17');
  });
});

describe('a game and its recording', () => {
  const g = game('g1', at(-1, 19, 10), 'post');
  it('matches the airing that covers its start and names both sides', () => {
    expect(matchesGame(g, rec({}))).toBe(true);
  });
  it('matches one side on the game\'s own network', () => {
    expect(matchesGame(g, rec({ episode: 'Celtics visit the Garden' }))).toBe(true);
    expect(matchesGame(g, rec({ episode: 'Celtics visit the Garden', channelName: 'TNT' }))).toBe(false);
  });
  it('does not match another time or another game', () => {
    expect(matchesGame(g, rec({ start: at(-1, 15), end: at(-1, 17) }))).toBe(false); // the afternoon game
    expect(matchesGame(g, rec({ start: at(-1, 17), end: at(-1, 23) }))).toBe(false); // a pre-game show two hours early
    expect(matchesGame(g, rec({ episode: 'Miami Heat at Chicago Bulls' }))).toBe(false);
  });
  it('a failed recording does not count; a timer for a later game does', () => {
    expect(recForGame(g, dvr([rec({ status: 'failed' })]))).toBeUndefined();
    const later = game('g2', at(1, 19, 30), 'pre');
    const t: Timer = { id: 't1', programId: 'p', channelId: 'c1', channelName: 'ESPN', title: 'NBA Basketball: Boston Celtics at New York Knicks', start: at(1, 19, 30), end: at(1, 22, 30), status: 'scheduled' };
    expect(recForGame(later, dvr([], [t]))).toEqual({ kind: 'timer', timer: t });
  });
  it('a race is matched by its whole name only', () => {
    const race: SportGame = { id: 'r', name: 'Grand Prix of the Prairie', start: at(-2, 13), state: 'post', detail: 'Final' };
    expect(matchesGame(race, rec({ title: 'Formula 1', episode: 'Grand Prix of the Prairie', start: at(-2, 13), end: at(-2, 15) }))).toBe(true);
    expect(matchesGame(race, rec({ title: 'Prairie Home Companion', episode: '', start: at(-2, 13), end: at(-2, 15) }))).toBe(false);
  });
});

describe('the list', () => {
  const past = game('a', at(-2, 19), 'post');
  const yday = game('b', at(-1, 19, 10), 'post');
  const live = game('c', at(0, 19, 30), 'in', 'Miami Heat', 'Chicago Bulls');
  const late = game('d', at(0, 22), 'pre', 'Denver Nuggets', 'Utah Jazz');
  const tmrw = game('e', at(1, 0, 30), 'pre', 'Phoenix Suns', 'LA Clippers'); // on today's US-evening board, tomorrow here
  it('is one start-ordered list grouped by local day, each game once, the later board winning', () => {
    const stale = { ...live, state: 'pre' as const };
    const l = buildGameList([[past], [yday, stale], [late, tmrw, live]], dvr([rec({})]), NOW);
    expect(l.days.map((d) => d.label)).toEqual(['Sat 12', 'Yesterday', 'Today', 'Tomorrow']);
    expect(l.days.flatMap((d) => d.rows.map((r) => r.g.id))).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(l.days[2]!.rows[0]!.g.state).toBe('in');
    expect(l.days[1]!.rows[0]!.rec?.kind).toBe('rec');
  });
  it('opens on the first live game, else the next to start, else the last played; counts what is above', () => {
    expect(buildGameList([[past, yday, live, late]], dvr([rec({})]), NOW)).toMatchObject({ nowId: 'c', earlier: 2, earlierRecorded: 1 });
    expect(buildGameList([[past, yday, late]], undefined, NOW)).toMatchObject({ nowId: 'd', earlier: 2, earlierRecorded: 0 });
    // each row keeps the day of the board it came from (the later board wins, as for the game itself)
    const rows = buildGameList([[past, yday], [yday, late]], undefined, NOW, ['2026-12-12', '2026-12-13']).days.flatMap((d) => d.rows);
    expect(rows.map((r) => [r.g.id, r.board])).toEqual([[past.id, '2026-12-12'], [yday.id, '2026-12-13'], [late.id, '2026-12-13']]);
    expect(buildGameList([[past, yday]], undefined, NOW)).toMatchObject({ nowId: 'b', earlier: 1 });
    expect(buildGameList([], undefined, NOW)).toMatchObject({ days: [], nowId: undefined, earlier: 0 });
  });
});
