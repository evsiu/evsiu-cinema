// Sports v2 Games list (shared/sports-games.ts): one chronological list over a window of days, grouped by the viewer's day, each game
// matched to its recording or timer.
import { describe, expect, it } from 'vitest';
import { buildGameList, carrierLabel, dayLabel, gameActions, gameCarriers, gamesWindow, localDay, matchesGame, recForGame, type GameAction } from '../../shared/sports-games';
import type { SportGame } from '../../shared/sports';
import type { LiveChannel, LiveProgram, Recording, RecordingsData, Timer } from '../../shared/types';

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

// ---------- the open row: where a game airs, and what it offers ----------
const prog = (id: string, start: string, end: string, title = 'NBA Basketball', episode?: string): LiveProgram => ({ id, title, start, end, ...(episode ? { episode } : {}) });
const chan = (id: string, name: string, programs: LiveProgram[] = []): LiveChannel => ({ id, number: id, name, logoSeed: id, programs });
const kinds = (a: GameAction[]) => a.map((x) => x.kind);

describe('where a game airs', () => {
  const g: SportGame = { ...game('g', at(0, 19, 30), 'pre', 'New York Knicks', 'Brooklyn Nets', 'FOX'), broadcasts: [{ market: 'national', names: ['FOX'] }, { market: 'home', names: ['YES'] }, { market: 'away', names: ['MSG'] }, { market: 'national', names: ['ESPN+'] }] };
  const guide = [
    chan('fox', 'FOX', [prog('p-pre', at(0, 18), at(0, 19, 30), 'NFL Pregame'), prog('p-fox', at(0, 19, 30), at(0, 22), 'NBA Basketball', 'Knicks at Nets')]),
    chan('yes', 'YES Network', [prog('p-yes', at(0, 19), at(0, 22), 'Nets Basketball', 'Knicks at Nets')]),
    chan('espn', 'ESPN', [prog('p-espn', at(0, 19, 30), at(0, 22), 'SportsCenter')]),
  ];
  const cs = gameCarriers(g, guide);
  it('pairs each network the feed lists with our channel carrying it, and the airing there', () => {
    expect(cs.map((c) => [c.net, c.market, c.channel?.id, c.program?.id])).toEqual([
      ['FOX', 'national', 'fox', 'p-fox'], // the airing that names the game (not the pre-game show before it)
      ['YES', 'home', 'yes', 'p-yes'], // the airing that names the game
      ['MSG', 'away', undefined, undefined], // not one of our channels
      ['ESPN+', 'national', undefined, undefined], // a streaming service is not the channel it is named after
    ]);
  });
  it('names a team\'s own broadcast for the team, a national one for its network', () => {
    expect(carrierLabel(g, cs[0]!)).toBe('on FOX');
    expect(carrierLabel(g, cs[1]!)).toBe('Nets broadcast');
    expect(carrierLabel(g, cs[2]!)).toBe('Knicks broadcast');
  });
  it('falls back to the one broadcast string when the feed has no list', () => {
    const plain = game('h', at(0, 19, 30), 'pre', 'A Team', 'B Team', 'ESPN, ABC');
    expect(gameCarriers(plain, guide).map((c) => [c.net, c.channel?.id])).toEqual([['ESPN', 'espn'], ['ABC', undefined]]);
  });
  it('never takes whatever fills the slot for the game: no airing that names it, nothing to record', () => {
    const plain = game('h', at(0, 19, 30), 'pre', 'A Team', 'B Team', 'ESPN');
    expect(gameCarriers(plain, guide)[0]!.program).toBeUndefined();
  });
  it('a recording / timer of one of the game\'s airings is the game\'s, whatever it is titled', () => {
    const t: Timer = { id: 't', programId: 'p-fox', channelId: 'fox', channelName: 'FOX', title: 'Sunday Night Live', start: at(0, 19, 30), end: at(0, 22), status: 'scheduled' };
    expect(recForGame(g, dvr([], [t]))).toBeUndefined();
    expect(recForGame(g, dvr([], [t]), ['p-fox'])).toEqual({ kind: 'timer', timer: t });
  });
});

describe('what an open row offers', () => {
  const base = { dvr: dvr(), canRecord: true, hidden: false, now: NOW };
  const live: SportGame = { ...game('l', at(0, 19, 30), 'in', 'New York Knicks', 'Brooklyn Nets', 'FOX'), broadcasts: [{ market: 'national', names: ['FOX'] }, { market: 'home', names: ['YES'] }, { market: 'away', names: ['MSG'] }] };
  const guide = [chan('fox', 'FOX', [prog('p-fox', at(0, 19, 30), at(0, 22), 'NBA Basketball', 'Knicks at Nets')]), chan('yes', 'YES Network', [prog('p-yes', at(0, 19, 30), at(0, 22), 'Nets Basketball', 'Knicks at Nets')])];
  it('live: each of our channels carrying it, Record, then the game; the rest named as not ours', () => {
    const o = gameActions(live, { ...base, carriers: gameCarriers(live, guide) });
    expect(o.actions.slice(0, 2)).toEqual([{ kind: 'watch', label: 'Watch on FOX', channelId: 'fox' }, { kind: 'watch', label: 'Watch Nets broadcast', sub: 'YES Network', channelId: 'yes' }]);
    expect(kinds(o.actions)).toEqual(['watch', 'watch', 'record', 'details']);
    expect(o.note).toBe('Also on MSG · not in your channels');
  });
  it('live and recording: from the start, and Stop (the timer behind it)', () => {
    const r = rec({ id: 'r-live', status: 'recording', programId: 'p-fox', start: at(0, 19, 30), end: at(0, 22) });
    const t: Timer = { id: 't-live', programId: 'p-fox', channelId: 'fox', channelName: 'FOX', title: 'x', start: r.start, end: r.end, status: 'recording' };
    const o = gameActions(live, { ...base, dvr: dvr([r], [t]), carriers: gameCarriers(live, guide), rec: { kind: 'rec', rec: r } });
    expect(kinds(o.actions)).toEqual(['watch', 'watch', 'from-start', 'cancel', 'details']);
    expect(o.actions[3]).toEqual({ kind: 'cancel', timerId: 't-live', stop: true });
  });
  it('later today: Record on the channel (Cancel once set); Watch only in the last 15 minutes', () => {
    const pre = { ...live, state: 'pre' as const, start: new Date(NOW + 3 * 3600_000).toISOString() };
    const g2 = { ...pre, broadcasts: [{ market: 'national', names: ['FOX'] }] };
    const gd = [chan('fox', 'FOX', [prog('p-late', pre.start, new Date(NOW + 6 * 3600_000).toISOString(), 'NBA Basketball', 'New York Knicks at Brooklyn Nets')])];
    expect(gameActions(g2, { ...base, carriers: gameCarriers(g2, gd) }).actions).toEqual([{ kind: 'record', programId: 'p-late', sub: 'on FOX' }, { kind: 'details', label: 'Preview' }]);
    const t: Timer = { id: 't9', programId: 'p-late', channelId: 'fox', channelName: 'FOX', title: 'x', start: pre.start, end: pre.start, status: 'scheduled' };
    expect(kinds(gameActions(g2, { ...base, carriers: gameCarriers(g2, gd), rec: { kind: 'timer', timer: t } }).actions)).toEqual(['cancel', 'details']);
    const soon = { ...g2, start: new Date(NOW + 10 * 60_000).toISOString() };
    expect(kinds(gameActions(soon, { ...base, carriers: gameCarriers(soon, gd) }).actions)[0]).toBe('watch');
  });
  it('a kids profile is not offered recording', () => {
    expect(kinds(gameActions(live, { ...base, canRecord: false, carriers: gameCarriers(live, guide) }).actions)).toEqual(['watch', 'watch', 'details']);
  });
  it('finished: the recording, else the replay; Show score when scores are hidden; no channels', () => {
    const post = { ...live, state: 'post' as const };
    const r = rec({ id: 'r-done', status: 'completed' });
    expect(gameActions(post, { ...base, carriers: [], rec: { kind: 'rec', rec: r } }).actions).toEqual([{ kind: 'play', recId: 'r-done' }, { kind: 'details', label: 'Box score' }]);
    expect(kinds(gameActions(post, { ...base, carriers: [], hidden: true }).actions)).toEqual(['replay', 'reveal', 'details']);
  });
  it('an event page is named for what it shows', () => {
    const race: SportGame = { id: 'r', name: 'Grand Prix', start: at(0, 13), state: 'pre', detail: '', field: [] };
    expect(gameActions(race, { ...base, carriers: [] }).actions).toEqual([{ kind: 'details', label: 'Leaderboard' }]);
    const card: SportGame = { id: 'c', name: 'Fight Night', start: at(0, 13), state: 'pre', detail: '', bouts: [] };
    expect(gameActions(card, { ...base, carriers: [] }).actions).toEqual([{ kind: 'details', label: 'Fight card' }]);
    expect(gameActions(card, { ...base, carriers: [], sport: 'tennis' }).actions).toEqual([{ kind: 'details', label: 'Matches' }]);
  });
});
