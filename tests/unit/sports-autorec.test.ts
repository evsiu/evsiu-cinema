// Sports recording rules (shared/sports-autorec.ts): which games the rules want, what they schedule (once, on the game's own airing), and
// which of their recordings leave after the days kept, never one made by hand or one being played.
import { describe, expect, it } from 'vitest';
import { autoRecDue, autoRecUpcoming, cleanAutoRecRules, madeFrom, planAutoRec, pruneMade, whyRecord, type AutoRecMade, type AutoRecRules } from '../../shared/sports-autorec';
import type { SportGame } from '../../shared/sports';
import type { LiveChannel, Recording, RecordingsData, Timer } from '../../shared/types';

const NOW = new Date(2026, 11, 14, 18, 0).getTime();
const H = 3600_000;
const iso = (t: number) => new Date(t).toISOString();
const team = (name: string, teamId: string) => ({ name, short: name.slice(0, 3).toUpperCase(), teamId });
const game = (id: string, startH: number, o: Partial<SportGame> = {}): SportGame => ({
  id, name: 'Boston Celtics at New York Knicks', start: iso(NOW + startH * H), state: 'pre', detail: '', broadcast: 'ESPN',
  sides: [team('Boston Celtics', '2'), team('New York Knicks', '18')], ...o,
});
const prog = (id: string, startH: number, episode = 'Boston Celtics at New York Knicks', title = 'NBA Basketball') => ({ id, title, episode, start: iso(NOW + startH * H), end: iso(NOW + (startH + 2.5) * H) });
const channel = (id: string, name: string, programs: ReturnType<typeof prog>[]): LiveChannel => ({ id, number: 1, name, logoSeed: id, programs }) as unknown as LiveChannel;
const dvr = (recordings: Recording[] = [], scheduled: Timer[] = []): RecordingsData => ({ recordings, scheduled, series: [] });
const rules = (o: Partial<AutoRecRules> = {}): AutoRecRules => ({ teams: [{ league: 'nba', teamId: '18', name: 'New York Knicks' }], playoffs: [], keepDays: 7, ...o });

describe('the rules from a request', () => {
  it('keeps known leagues and teams, drops duplicates, unknown leagues and bad values; 7 days by default', () => {
    const r = cleanAutoRecRules({
      teams: [{ league: 'nba', teamId: '18', name: 'Knicks' }, { league: 'nba', teamId: '18', name: 'Knicks again' }, { league: 'nope', teamId: '1', name: 'X' }, { league: 'nfl', teamId: '', name: 'Y' }, { league: 'f1', teamId: '1', name: 'A driver' }],
      playoffs: ['nba', 'eng.1', 'nba', 'zzz'],
      keepDays: 9,
    });
    expect(r.teams.map((t) => `${t.league}:${t.teamId}`)).toEqual(['nba:18']);
    expect(r.playoffs).toEqual(['nba']); // the Premier League has no playoffs the feed flags
    expect(r.keepDays).toBe(7);
    expect(cleanAutoRecRules({ keepDays: 0 }).keepDays).toBe(0); // until deleted
    expect(cleanAutoRecRules(null)).toEqual({ teams: [], playoffs: [], keepDays: 7 });
    // a logo every profile's browser loads: only the feed's CDN or the app's image proxy (inline SVG only in the demo)
    const logo = (l: string, inlineLogos = false) => cleanAutoRecRules({ teams: [{ league: 'nba', teamId: '18', name: 'Knicks', logo: l }] }, { inlineLogos }).teams[0]!.logo;
    expect(logo('https://a.espncdn.com/i/teamlogos/nba/500/ny.png')).toBeTruthy();
    expect(logo('/api/img/logo?u=x')).toBeTruthy();
    expect(logo('https://tracker.example.com/pixel.png')).toBeUndefined();
    expect(logo('data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E')).toBeUndefined();
    expect(logo('data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E', true)).toBeTruthy();
    expect(logo('javascript:alert(1)', true)).toBeUndefined();
    expect(logo('data:text/html,<script>', true)).toBeUndefined();
  });
});

describe('which games the rules want', () => {
  it("a team's games, by team id", () => {
    expect(whyRecord(rules(), 'nba', game('g', 1))).toBe('team');
    expect(whyRecord(rules(), 'nba', game('g', 1, { sides: [team('Boston Celtics', '2'), team('Miami Heat', '14')] }))).toBeUndefined();
    expect(whyRecord(rules(), 'wnba', game('g', 1))).toBeUndefined(); // the same id in another league is another team
  });
  it('every playoff game of a league picked, and only playoff games', () => {
    const r = rules({ teams: [], playoffs: ['nba'] });
    expect(whyRecord(r, 'nba', game('g', 1, { postseason: true }))).toBe('playoffs');
    expect(whyRecord(r, 'nba', game('g', 1))).toBeUndefined();
    expect(whyRecord(r, 'nhl', game('g', 1, { postseason: true }))).toBeUndefined();
  });
});

describe('what to schedule', () => {
  const guide = [channel('espn', 'ESPN', [prog('p-espn', 1)]), channel('abc', 'ABC', [prog('p-abc', 1)])];
  it("the game's own airing on the first channel of ours that carries it (the feed lists the national broadcast first)", () => {
    const p = planAutoRec(rules(), [{ league: 'nba', games: [game('g1', 1, { broadcast: 'ABC, ESPN' })] }], guide, dvr(), [], NOW);
    expect(p.add.map((a) => [a.game.id, a.programId, a.channelName, a.why])).toEqual([['g1', 'p-abc', 'ABC', 'team']]);
    expect(p.missing).toEqual([]);
  });
  it('a game seen on two boards is scheduled once', () => {
    const g = game('g1', 1);
    expect(planAutoRec(rules(), [{ league: 'nba', games: [g] }, { league: 'nba', games: [g] }], guide, dvr(), [], NOW).add).toHaveLength(1);
  });
  it('leaves a game already recorded or scheduled by hand, and one the rules scheduled before (so a cancelled one is not scheduled again)', () => {
    const g = game('g1', 1);
    const timer: Timer = { id: 't1', programId: 'p-espn', channelId: 'espn', channelName: 'ESPN', title: 'NBA Basketball', start: iso(NOW + H), end: iso(NOW + 3.5 * H), status: 'scheduled' };
    expect(planAutoRec(rules(), [{ league: 'nba', games: [g] }], guide, dvr([], [timer]), [], NOW).add).toEqual([]);
    const made = [madeFrom({ league: 'nba', game: g, why: 'team', programId: 'p-espn', channelName: 'ESPN', start: iso(NOW + H), end: iso(NOW + 3.5 * H) }, NOW - H)];
    expect(planAutoRec(rules(), [{ league: 'nba', games: [g] }], guide, dvr(), made, NOW).add).toEqual([]);
  });
  it('a game no channel of ours carries is listed as missing, with the networks the feed names', () => {
    const p = planAutoRec(rules(), [{ league: 'nba', games: [game('g1', 1, { broadcast: 'MSG' })] }], guide, dvr(), [], NOW);
    expect(p.add).toEqual([]);
    expect(p.missing.map((m) => [m.game.id, m.nets])).toEqual([['g1', ['MSG']]]);
  });
  it('never a programme that merely fills the slot (a studio show, another game)', () => {
    const studio = [channel('espn', 'ESPN', [prog('p-show', 1, 'NBA Countdown', 'NBA Countdown')])];
    expect(planAutoRec(rules(), [{ league: 'nba', games: [game('g1', 1)] }], studio, dvr(), [], NOW).add).toEqual([]);
  });
  it('not a finished game, one long started, or one past the guide (48 h)', () => {
    const boards = [{ league: 'nba', games: [game('a', -1, { state: 'post' }), game('b', -4, { state: 'in' }), game('c', 60)] }];
    expect(planAutoRec(rules(), boards, guide, dvr(), [], NOW).add).toEqual([]);
  });
  it('a game under way is still scheduled (the rest of it is recorded)', () => {
    const on = [channel('espn', 'ESPN', [prog('p-on', -0.5)])];
    expect(planAutoRec(rules(), [{ league: 'nba', games: [game('g1', -0.5, { state: 'in' })] }], on, dvr(), [], NOW).add.map((a) => a.programId)).toEqual(['p-on']);
  });
});

describe('what leaves, and when', () => {
  const made: AutoRecMade[] = [{ league: 'nba', gameId: 'g1', programId: 'p1', title: 'Celtics at Knicks', channelName: 'ESPN', start: iso(NOW - 9 * 24 * H), end: iso(NOW - 9 * 24 * H + 2.5 * H), why: 'team', at: NOW - 10 * 24 * H }];
  const recording = (o: Partial<Recording>): Recording => ({ id: 'jf-r1', title: 'NBA Basketball', channelId: 'espn', channelName: 'ESPN', start: made[0]!.start, end: made[0]!.end, status: 'completed', programId: 'p1', ...o });
  it('a recording the rules made, ended more than the days kept ago', () => {
    expect(autoRecDue({ keepDays: 7 }, [recording({})], made, NOW).map((d) => d.rec.id)).toEqual(['jf-r1']);
    expect(autoRecDue({ keepDays: 14 }, [recording({})], made, NOW)).toEqual([]);
  });
  it('found by channel and start when Jellyfin dropped the programme id', () => {
    expect(autoRecDue({ keepDays: 7 }, [recording({ programId: undefined })], made, NOW)).toHaveLength(1);
    expect(autoRecDue({ keepDays: 7 }, [recording({ programId: undefined, channelName: 'TNT' })], made, NOW)).toEqual([]);
  });
  it('never one made by hand, one being recorded, one someone is playing, or anything when kept until deleted', () => {
    expect(autoRecDue({ keepDays: 7 }, [recording({ programId: 'mine', channelName: 'TNT' })], made, NOW)).toEqual([]);
    expect(autoRecDue({ keepDays: 7 }, [recording({ status: 'recording' })], made, NOW)).toEqual([]);
    expect(autoRecDue({ keepDays: 7 }, [recording({})], made, NOW, new Set(['r1']))).toEqual([]);
    expect(autoRecDue({ keepDays: 0 }, [recording({})], made, NOW)).toEqual([]);
  });
  it('the ledger forgets games 60 days past', () => {
    expect(pruneMade([...made, { ...made[0]!, gameId: 'old', end: iso(NOW - 61 * 24 * H) }], NOW).map((m) => m.gameId)).toEqual(['g1']);
  });
});

describe('the page', () => {
  it('lists the rules\' games still scheduled, soonest first; a cancelled one drops out', () => {
    const m = (gameId: string, programId: string, h: number): AutoRecMade => ({ league: 'nba', gameId, programId, title: gameId, channelName: 'ESPN', start: iso(NOW + h * H), end: iso(NOW + (h + 2.5) * H), why: 'team', at: NOW });
    const t = (programId: string): Timer => ({ id: `t-${programId}`, programId, channelId: 'espn', channelName: 'ESPN', title: 'x', start: iso(NOW), end: iso(NOW), status: 'scheduled' });
    const made = [m('late', 'p2', 20), m('soon', 'p1', 2), m('cancelled', 'p3', 5), m('over', 'p4', -10)];
    expect(autoRecUpcoming(made, dvr([], [t('p1'), t('p2')]), NOW).map((u) => u.gameId)).toEqual(['soon', 'late']);
  });
});
