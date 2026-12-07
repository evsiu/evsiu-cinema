import { describe, expect, it } from 'vitest';
import { buildTimeline, isAiringSport, liveSportCount, onlySport, sportOf, timelineSummary } from '../../shared/sports-timeline';
import { leagueById } from '../../shared/sports';
import type { LiveChannel, LiveProgram, RecordingsData } from '../../shared/types';

const NOW = Date.parse('2026-11-01T18:00:00Z');
const h = (n: number) => new Date(NOW + n * 3600_000).toISOString();
const prog = (id: string, title: string, from: number, to: number, extra: Partial<LiveProgram> = {}): LiveProgram => ({ id, title, start: h(from), end: h(to), ...extra });
const chan = (id: string, name: string, programs: LiveProgram[], extra: Partial<LiveChannel> = {}): LiveChannel => ({ id, number: id, name, logoSeed: id, programs, ...extra });

const CH: LiveChannel[] = [
  chan('espn', 'ESPN', [prog('e1', 'NBA: Lakers at Celtics', -1, 2), prog('e2', 'NFL Countdown', 2, 3), prog('e3', 'SportsCenter', 3, 4), prog('e4', 'Golf: PGA Tour', 20, 24), prog('e5', 'Cooking Show', 30, 31)]),
  chan('tnt', 'TNT', [prog('f1', 'Archer', -1, 1), prog('f2', 'Movie Night', 1, 3)]),
  chan('f1tv', 'F1 TV', [prog('r1', 'Qualifying', -0.5, 1), prog('r2', 'Grand Prix', 24, 26)]),
  chan('nbatv', 'NBA TV', [prog('n1', 'Inside the Association', -1, 1), prog('n2', 'Classic Games', 5, 7)]),
];
const REC: RecordingsData = {
  recordings: [
    { id: 'rec1', title: 'NBA Finals Game 7', channelId: 'espn', channelName: 'ESPN', start: h(-30), end: h(-27), status: 'completed' },
    { id: 'rec2', title: 'NFL Sunday', channelId: 'espn', channelName: 'ESPN', start: h(-6), end: h(-3), status: 'completed' },
    { id: 'rec3', title: 'Cooking Show', channelId: 'tnt', channelName: 'TNT', start: h(-5), end: h(-4), status: 'completed' },
    { id: 'rec4', title: 'UFC 300', channelId: 'espn', channelName: 'ESPN', start: h(-2), end: h(-1), status: 'failed' },
  ],
  scheduled: [{ id: 't1', programId: 'zz', channelId: 'espn', channelName: 'ESPN', title: 'MLB: Playoffs', start: h(8), end: h(11), status: 'scheduled' }],
  series: [],
};

describe('sports timeline', () => {
  it('everything: live in the middle, upcoming to the right, recordings to the left, oldest first', () => {
    const t = buildTimeline(CH, REC, undefined, { now: NOW });
    expect(t.live.map((i) => i.channelId)).toEqual(expect.arrayContaining(['espn', 'f1tv', 'nbatv']));
    expect(t.live.map((i) => i.channelId)).not.toContain('tnt');
    expect(t.past.map((i) => i.title)).toEqual(['NBA Finals Game 7', 'NFL Sunday']);
    expect(t.future.map((i) => i.title)).toContain('NFL Countdown');
    expect(t.future.map((i) => i.title)).toContain('MLB: Playoffs');
    expect(t.future.map((i) => i.title)).not.toContain('Movie Night');
    const starts = t.future.map((i) => Date.parse(i.start));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });
  it('scoped to a league only keeps that league', () => {
    const t = buildTimeline(CH, REC, { league: leagueById('nba')! }, { now: NOW });
    expect(t.live.map((i) => i.channelId).sort()).toEqual(['espn', 'nbatv']);
    expect(t.past.map((i) => i.title)).toEqual(['NBA Finals Game 7']);
    expect(t.future.map((i) => i.title)).toContain('Classic Games');
    expect(t.future.map((i) => i.title)).not.toContain('NFL Countdown');
  });
  it('a channel carrying a scoped game is live-in-scope even when its title does not say the league', () => {
    const t = buildTimeline(CH, REC, { words: ['Lakers'], broadcasts: ['TNT'] }, { now: NOW });
    expect(t.live.map((i) => i.channelId).sort()).toEqual(['espn', 'tnt']);
  });
  it('failed recordings never show; at most perChannel upcoming per channel', () => {
    const many = chan('big', 'ESPN2', Array.from({ length: 12 }, (_, i) => prog(`b${i}`, `NFL game ${i}`, 1 + i, 2 + i)));
    const t = buildTimeline([many], REC, undefined, { now: NOW, perChannel: 3 });
    expect(t.past.some((i) => i.title === 'UFC 300')).toBe(false);
    expect(t.future.filter((i) => i.channelId === 'big')).toHaveLength(3);
  });
  it('sport chips: groups present, and filtering by one', () => {
    const t = buildTimeline(CH, REC, undefined, { now: NOW });
    expect(t.sports).toEqual(expect.arrayContaining(['Basketball', 'Football', 'Racing']));
    const b = onlySport(t, 'Basketball');
    expect([...b.past, ...b.live, ...b.future].every((i) => i.sport === 'Basketball')).toBe(true);
    expect(onlySport(t, 'all')).toBe(t);
  });
  it('helpers', () => {
    expect(sportOf('Premier League: Arsenal v Spurs')).toBe('Soccer');
    expect(sportOf('Live', 'NBA TV')).toBe('Basketball');
    expect(sportOf('Cooking')).toBeUndefined();
    expect(timelineSummary(buildTimeline(CH, REC, undefined, { now: NOW }))).toMatch(/live · .* coming up · 2 recorded/);
    expect(timelineSummary(buildTimeline([], undefined, undefined, { now: NOW }))).toBe('nothing live');
  });
});

describe('which sport a title belongs to', () => {
  it('a specific word beats a generic one, and the title beats the channel', () => {
    expect(sportOf('Premier League Football: Arsenal v Chelsea')).toBe('Soccer');
    expect(sportOf('College Football: Alabama at Georgia')).toBe('College');
    expect(sportOf('NCAA Basketball: Duke at UNC')).toBe('College');
    expect(sportOf('NFL Sunday Football')).toBe('Football');
    expect(sportOf('NBA: Lakers at Celtics', 'ESPN')).toBe('Basketball');
    expect(sportOf('Grand Prix Qualifying', 'F1 TV')).toBe('Racing');
    expect(sportOf('Match of the Day', 'ESPN')).toBeUndefined();
    expect(sportOf('Inside the Association', 'NBA TV')).toBe('Basketball');
  });
});

describe('the right content in the right tab', () => {
  it('each sport chip keeps only its own live, upcoming and recorded items, and All keeps every one of them', () => {
    const t = buildTimeline(CH, REC, undefined, { now: NOW });
    const all = t.live.length + t.future.length + t.past.length;
    let sum = 0;
    for (const g of t.sports) {
      const o = onlySport(t, g);
      for (const i of [...o.live, ...o.future, ...o.past]) expect(i.sport).toBe(g);
      sum += o.live.length + o.future.length + o.past.length;
    }
    expect(sum).toBeLessThanOrEqual(all);
    expect(onlySport(t, 'Basketball').past.map((i) => i.title)).toEqual(['NBA Finals Game 7']);
    expect(onlySport(t, 'Football').past.map((i) => i.title)).toEqual(['NFL Sunday']);
  });
  it('a league page never shows another league’s recording or timer, and a finished program is not live or upcoming', () => {
    const t = buildTimeline(CH, REC, { league: leagueById('nfl')! }, { now: NOW });
    expect(t.past.map((i) => i.title)).toEqual(['NFL Sunday']);
    expect(t.future.map((i) => i.title)).not.toContain('MLB: Playoffs');
    const ended = chan('x', 'ESPN3', [prog('old', 'NFL Replay', -5, -1), prog('soon', 'NFL Live', 1, 2)]);
    const u = buildTimeline([ended], undefined, undefined, { now: NOW });
    // a sports channel with a guide gap still shows as on-air, but never as the program that already ended
    expect(u.live.every((i) => i.title !== 'NFL Replay' && !i.programId)).toBe(true);
    expect(u.future.map((i) => i.title)).toEqual(['NFL Live']);
  });
  it('a scheduled timer carries the id that cancel acts on; an in-progress recording finds its timer by program', () => {
    const rec: RecordingsData = {
      recordings: [{ id: 'r9', title: 'NBA tonight', channelId: 'espn', channelName: 'ESPN', start: h(-1), end: h(1), status: 'recording', programId: 'p9' }],
      scheduled: [{ id: 'tm9', programId: 'p9', channelId: 'espn', channelName: 'ESPN', title: 'NBA tonight', start: h(-1), end: h(1), status: 'recording' }, { id: 'tm10', programId: 'p10', channelId: 'espn', channelName: 'ESPN', title: 'NBA tomorrow', start: h(20), end: h(22), status: 'scheduled' }],
      series: [],
    };
    const t = buildTimeline(CH, rec, undefined, { now: NOW });
    expect(t.past.find((i) => i.title === 'NBA tonight')?.timerId).toBe('tm9');
    expect(t.future.find((i) => i.title === 'NBA tomorrow')?.timerId).toBe('tm10');
  });

  it('a team page never lists a non-sports show whose EPISODE line names the team ("Amazing Wedding Cakes: Lakers; Treasure Chest")', () => {
    const cakes: LiveChannel[] = [
      chan('we', 'All Weddings WE tv', [prog('w1', 'Amazing Wedding Cakes', -1, 1, { episode: 'Lakers; Treasure Chest; Lace', genre: 'Cooking' }), prog('w2', 'Amazing Wedding Cakes', 1, 2, { episode: 'Lakers; Treasure Chest; Lace', genre: 'Cooking' })]),
      chan('local', 'KTVK', [prog('l1', 'Lakers at Suns', -1, 2)]),
      chan('espn', 'ESPN', [prog('x1', 'NBA Countdown', -1, 1, { episode: 'Lakers preview' }), prog('x2', 'NBA Tonight', 1, 2, { episode: 'Lakers preview' })]),
    ];
    const t = buildTimeline(cakes, undefined, { words: ['Los Angeles Lakers', 'Lakers'] }, { now: NOW });
    expect(t.live.map((i) => i.channelId).sort()).toEqual(['espn', 'local']);
    expect(t.future.map((i) => i.channelId)).toEqual(['espn']);
  });
  it('a team scope never pulls in a show that merely shares a name word ("Real" Madrid vs The Real Housewives)', () => {
    const ch = [
      chan('bravo', 'Bravo', [prog('b1', 'The Real Housewives of Atlanta', 4, 5), prog('b2', 'Real Madrid vs Barcelona', 6, 8)]),
      chan('nbc', 'NBC', [prog('n1', 'Real Madrid at Sevilla', 10, 12)]),
    ];
    const t = buildTimeline(ch, undefined, { label: 'Real Madrid', words: ['Real Madrid', 'Real'] }, { now: NOW });
    expect(t.future.map((i) => i.title)).toEqual(['Real Madrid vs Barcelona', 'Real Madrid at Sevilla']);
  });
});

import { sportsOnlyGuide } from '../../shared/sports-timeline';
describe('sportsOnlyGuide', () => {
  const now = Date.parse('2026-11-01T20:00:00Z');
  const pr = (id: string, title: string, h: number, isSports = false) => ({ id, title, start: new Date(now + h * 3600_000).toISOString(), end: new Date(now + (h + 1) * 3600_000).toISOString(), isSports }) as never;
  const ch = (id: string, name: string, programs: unknown[]) => ({ id, name, number: id, programs }) as never;
  it('keeps sports channels whole, other channels only with their sporty airings, and drops the rest', () => {
    const g = sportsOnlyGuide([
      ch('1', 'ESPN', [pr('a', 'SportsCenter', -1), pr('b', 'Documentary', 1)]),
      ch('2', 'ABC', [pr('c', 'Soap', -0.5), pr('d', 'Lakers at Celtics', 1), pr('e', 'News', 2)]),
      ch('3', 'Kids', [pr('f', 'Cartoon', 0), pr('g', 'Cartoon 2', 1)]),
    ], now);
    expect(g.map((c: { id: string }) => c.id)).toEqual(['1', '2']);
    expect((g[0] as { programs: unknown[] }).programs).toHaveLength(2);
    expect((g[1] as { programs: { id: string }[] }).programs.map((p) => p.id)).toEqual(['c', 'd']); // what is on now + the game
  });

  it('one "N live" for the Sports pages: channels airing sport, not studio shows on sports channels (audit Dec 2026: the tab said 38, the rail 97)', () => {
    const t = buildTimeline(CH, REC, undefined, { now: NOW });
    // ESPN airs a game, F1 TV airs Qualifying (no sports word, not tagged), NBA TV airs a studio show
    expect(t.live).toHaveLength(3);
    expect(liveSportCount(t)).toBe(1);
    expect(timelineSummary(t)).toMatch(/^1 live · /);
    // the Watch tab badge applies the same test to the same channels' current programmes
    const badge = CH.map((c) => c.programs.find((p) => Date.parse(p.start) <= NOW && Date.parse(p.end) > NOW)).filter((p) => isAiringSport(p) && p).length;
    expect(badge).toBe(1);
    // a guide-tagged sports programme counts whatever its title
    const tagged = buildTimeline([chan('f1tv', 'F1 TV', [prog('r1', 'Qualifying', -0.5, 1, { isSports: true })])], undefined, undefined, { now: NOW });
    expect(liveSportCount(tagged)).toBe(1);
    // a scoped rail (league, team, game) counts every in-scope channel
    const nba = buildTimeline(CH, REC, { league: leagueById('nba') }, { now: NOW });
    expect(liveSportCount(nba)).toBe(nba.live.length);
  });
});
