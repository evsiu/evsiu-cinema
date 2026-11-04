import { describe, expect, it } from 'vitest';
import { barFills, barKey, capSections, defaultGroup, l10Parts, noteLegend, num, sectionGames, streakTone } from '../../shared/sports-ui';
import { pickHeroes } from '../../shared/sports-live';
import { normalizeStandings } from '../../server/src/espn';
import { leagueById, type SportGame, type StandingRow } from '../../shared/sports';
import { readFileSync } from 'node:fs';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/espn/${n}.json`, import.meta.url), 'utf8'));
const row = (rank: number, values: Record<string, string>, extra: Partial<StandingRow> = {}): StandingRow => ({ rank, team: { name: `T${rank}`, short: `T${rank}` }, values, ...extra });

describe('sports-ui helpers', () => {
  it('num reads sports numbers and rejects words', () => {
    expect(num('.650')).toBeCloseTo(0.65);
    expect(num('+5')).toBe(5);
    expect(num('−3')).toBe(-3);
    expect(Number.isNaN(num('W3'))).toBe(true);
    expect(Number.isNaN(num('–'))).toBe(true);
  });
  it('bar fills: best row full, worst short but visible, none when not numeric', () => {
    const rows = [row(1, { points: '60' }), row(2, { points: '45' }), row(3, { points: '30' })];
    const f = barFills(rows, 'points')!;
    expect(f[0]).toBe(1);
    expect(f[2]).toBeCloseTo(0.12);
    expect(f[1]).toBeGreaterThan(f[2]!);
    expect(barFills([row(1, { points: '–' }), row(2, { points: '–' })], 'points')).toBeUndefined();
    expect(barFills([row(1, { points: '5' }), row(2, { points: '5' })], 'points')).toEqual([1, 1]);
  });
  it('barKey prefers points, then pts, then win percent', () => {
    expect(barKey([{ key: 'wins' }, { key: 'points' }])).toBe('points');
    expect(barKey([{ key: 'pts' }, { key: 'wins' }])).toBe('pts');
    expect(barKey([{ key: 'wins' }, { key: 'winPercent' }])).toBe('winPercent');
    expect(barKey([{ key: 'wins' }])).toBeUndefined();
  });
  it('streak tone and last-ten parts', () => {
    expect(streakTone('W3')).toBe('w');
    expect(streakTone('L1')).toBe('l');
    expect(streakTone('–')).toBe('');
    expect(l10Parts('7-3')).toEqual({ w: 7, n: 10 });
    expect(l10Parts('6-3-1')).toEqual({ w: 6, n: 10 });
    expect(l10Parts('41-41')).toBeUndefined();
    expect(l10Parts(undefined)).toBeUndefined();
  });
  it('legend lists each band once, in order', () => {
    const rows = [row(1, {}, { note: { label: 'A', color: '81d6ac' } }), row(2, {}, { note: { label: 'A' } }), row(3, {}), row(4, {}, { note: { label: 'B' } })];
    expect(noteLegend(rows).map((n) => n.label)).toEqual(['A', 'B']);
  });
  it('default group: followed team first, long tables open on the first group, short ones show all', () => {
    const g = (n: number, p: string) => ({ name: p, rows: Array.from({ length: n }, (_, i) => row(i + 1, {}, { team: { name: `${p}${i}`, short: p, teamId: `${p}${i}` } })) });
    expect(defaultGroup([g(15, 'E'), g(15, 'W')], () => false)).toBe(-1);
    expect(defaultGroup([g(10, 'A'), g(10, 'B'), g(10, 'C'), g(10, 'D'), g(10, 'E')], () => false)).toBe(0);
    expect(defaultGroup([g(10, 'A'), g(10, 'B'), g(10, 'C')], (r) => r.team.name === 'C3')).toBe(2);
  });
  it('sections put followed teams first and each game once; the cap trims from the end', () => {
    const mk = (id: string, state: SportGame['state']): SportGame => ({ id, name: id, start: '2026-11-02T00:00:00Z', state, detail: '' });
    const list = [mk('a', 'post'), mk('b', 'in'), mk('c', 'pre'), mk('d', 'pre')];
    const s = sectionGames(list, (g) => g.id === 'd');
    expect(s.mine.map((g) => g.id)).toEqual(['d']);
    expect(s.pre.map((g) => g.id)).toEqual(['c']);
    expect(s.live.length + s.pre.length + s.post.length + s.mine.length).toBe(4);
    const c = capSections([s.mine, s.live, s.pre, s.post], 2);
    expect(c.kept.map((x) => x.length)).toEqual([1, 1, 0, 0]);
    expect(c.hidden).toBe(2);
  });
  it('hero picks: live first, followed first, at most two per league', () => {
    const mk = (id: string, state: SportGame['state'], a = '0', b = '0', start = '2026-11-02T20:00:00Z'): SportGame => ({ id, name: id, start, state, detail: '', sides: [{ name: 'A', short: 'A', score: a, teamId: `${id}a` }, { name: 'B', short: 'B', score: b, teamId: `${id}b` }] });
    const now = Date.parse('2026-11-02T18:00:00Z');
    const items = [
      { league: 'nba', game: mk('n1', 'in', '90', '60') }, { league: 'nba', game: mk('n2', 'in', '80', '79') }, { league: 'nba', game: mk('n3', 'in', '70', '70') },
      { league: 'nfl', game: mk('f1', 'pre') }, { league: 'mlb', game: mk('m1', 'post') },
    ];
    const h = pickHeroes(items, new Set(), now, 4);
    expect(h.map((x) => x.game.id)).toEqual(['n3', 'n2', 'f1']);
    const fav = pickHeroes(items, new Set(['nfl:f1a']), now, 4);
    expect(fav[0]!.game.id).toBe('n3'); // live still beats a followed upcoming game
  });
});

describe('standings notes and last-ten from real ESPN fixtures', () => {
  it('Premier League rows carry ESPN\'s own qualification band', () => {
    const epl = normalizeStandings(fx('st_epl'), leagueById('eng.1')!);
    const first = epl.groups[0]!.rows[0]!;
    expect(first.note?.label).toBe('Champions League');
    expect(first.note?.color).toMatch(/^[0-9a-f]{6}$/);
    expect(noteLegend(epl.groups[0]!.rows).length).toBeGreaterThan(0);
  });
  it('NBA rows carry the last-ten record; rows without it stay clean', () => {
    const nba = normalizeStandings(fx('st_nba'), leagueById('nba')!);
    const r = nba.groups[0]!.rows[0]!;
    expect(r.l10).toMatch(/^\d+-\d+$/);
    expect(r.note).toBeUndefined();
    expect(l10Parts(r.l10)).toBeDefined();
  });
});

import { stageItems } from '../../shared/sports-live';
import type { LiveChannel } from '../../shared/types';

describe('stage items', () => {
  const ch = (id: string, name: string): LiveChannel => ({ id, name, number: id.toUpperCase(), programs: [], logoSeed: id } as unknown as LiveChannel);
  const mkGame = (id: string, broadcast: string | undefined, a = '1', b = '0'): SportGame => ({ id, name: id, start: '2026-11-02T20:00:00Z', state: 'in', detail: 'Q2', broadcast, sides: [{ name: 'Aways', short: 'AWY', score: a, teamId: `${id}a` }, { name: 'Homes', short: 'HOM', score: b, teamId: `${id}b` }] });
  it('puts games with a feed first, then channels, then games with no feed; each channel once', () => {
    const espn = ch('espn', 'ESPN');
    const tnt = ch('tnt', 'TNT');
    const news = ch('cnn', 'CNN');
    const around = [{ league: 'nba', game: mkGame('x', 'NBC') }, { league: 'nba', game: mkGame('y', 'ESPN', '50', '49') }, { league: 'nba', game: mkGame('z', 'ESPN', '80', '10') }];
    const items = stageItems([{ c: tnt, p: { title: 'Inside the NBA' } }, { c: news }], around, [espn, tnt, news], new Set());
    expect(items.map((i) => i.id)).toEqual(['g:nba:y', 'c:tnt', 'c:cnn', 'g:nba:x']);
    expect(items[0]!.channel!.id).toBe('espn');
    expect(items[3]!.channel).toBeUndefined();
    expect(items.filter((i) => i.channel?.id === 'espn')).toHaveLength(1);
  });
  it('caps the list', () => {
    const chans = Array.from({ length: 12 }, (_, i) => ch(`c${i}`, `C${i}`));
    expect(stageItems(chans.map((c) => ({ c })), [], chans, new Set(), 5)).toHaveLength(5);
  });
});

import { teamColors, withTeamColors } from '../../server/src/espn';
describe('standings team colours from the real /teams list', () => {
  it('fills rows that have no colour, leaves coloured rows alone', () => {
    const st = normalizeStandings(fx('st_nba'), leagueById('nba')!);
    expect(st.groups[0]!.rows.every((r) => !r.team.color)).toBe(true);
    const colors = teamColors(fx('teams_nba'));
    expect(Object.keys(colors).length).toBeGreaterThan(20);
    const out = withTeamColors(st, colors);
    expect(out.groups[0]!.rows.every((r) => /^[0-9a-f]{6}$/.test(r.team.color ?? ''))).toBe(true);
    const keep = withTeamColors({ ...st, groups: [{ ...st.groups[0]!, rows: [{ ...st.groups[0]!.rows[0]!, team: { ...st.groups[0]!.rows[0]!.team, color: 'abcdef' } }] }] }, colors);
    expect(keep.groups[0]!.rows[0]!.team.color).toBe('abcdef');
  });
});

import { scoreShare as scoreShareT } from '../../shared/sports-ui';
describe('scoreShare', () => {
  it('splits the points between the two sides', () => {
    expect(scoreShareT('108', '104')).toBeCloseTo(108 / 212, 5);
    expect(scoreShareT('0', '3')).toBe(0);
  });
  it('is undefined for nothing scored, negatives and non-numbers', () => {
    expect(scoreShareT('0', '0')).toBeUndefined();
    expect(scoreShareT('-1', '2')).toBeUndefined();
    expect(scoreShareT('W', '2')).toBeUndefined();
    expect(scoreShareT(undefined, '2')).toBeUndefined();
  });
});

import { boxColumns, initialsOf, stepPath } from '../../shared/sports-ui';
describe('game page helpers', () => {
  it('stepPath holds each value until the next sample', () => {
    expect(stepPath([0.5, 1, 0], 100, 100)).toBe('M0,50.0 L50.0,50.0 L50.0,0.0 L100.0,0.0 L100.0,100.0');
    expect(stepPath([0.5], 100, 100)).toBe('');
    expect(stepPath([2, -1], 10, 10)).toBe('M0,0.0 L10.0,0.0 L10.0,10.0');
  });
  it('boxColumns keeps everything up to 8 and the readable ones beyond', () => {
    expect(boxColumns(['A', 'B'])).toEqual([0, 1]);
    const cols = ['MIN', 'FG', '3PT', 'FT', 'OREB', 'DREB', 'REB', 'AST', 'STL', 'BLK', 'TO', 'PF', '+/-', 'PTS'];
    const k = boxColumns(cols);
    expect(k).toHaveLength(8);
    expect(k).toEqual([...k].sort((a, b) => a - b));
    for (const c of ['MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '+/-']) expect(k.map((i) => cols[i])).toContain(c);
  });
  it('initialsOf', () => {
    expect(initialsOf('Marcus Okafor')).toBe('MO');
    expect(initialsOf('Okafor')).toBe('O');
    expect(initialsOf('')).toBe('');
  });
});

describe('bracket, cut line and card segments (stage 1)', () => {
  const g = (id: string, note: string | undefined, start: string): SportGame => ({ id, name: id, start, state: 'pre', detail: '', note, sides: [{ name: 'A', short: 'A' }, { name: 'B', short: 'B' }] });
  it('reads a round from the note, earliest first', async () => {
    const { roundOf } = await import('../../shared/sports-ui');
    expect(roundOf('Round of 64')).toEqual({ label: 'Round of 64', order: 1 });
    expect(roundOf('Sweet 16')?.order).toBe(3);
    expect(roundOf('Elite Eight')?.order).toBe(4);
    expect(roundOf('East Region - Quarterfinal')?.label).toBe('Quarterfinals');
    expect(roundOf('Final Four')?.order).toBe(5);
    expect(roundOf('National Championship')?.order).toBe(6);
    expect(roundOf('Week 7')).toBeUndefined();
    expect(roundOf(undefined)).toBeUndefined();
  });
  it('groups only games that carry a round, in round then start order, and drops duplicates', async () => {
    const { buildBracket } = await import('../../shared/sports-ui');
    const b = buildBracket([g('c', 'Semifinal', '2026-03-28T20:00Z'), g('a2', 'Round of 16', '2026-03-20T20:00Z'), g('a1', 'Round of 16', '2026-03-20T18:00Z'), g('x', 'Week 3', '2026-03-01T00:00Z'), g('a1', 'Round of 16', '2026-03-20T18:00Z')]);
    expect(b.map((r) => r.label)).toEqual(['Round of 16', 'Semifinals']);
    expect(b[0]!.games.map((x) => x.id)).toEqual(['a1', 'a2']);
    expect(buildBracket([g('x', 'Week 3', '2026-03-01T00:00Z')])).toEqual([]);
  });
  it('finds the first golfer outside the cut and shows none without one', async () => {
    const { cutIndex } = await import('../../shared/sports-ui');
    const f = [{ pos: 1, value: '-8' }, { pos: 2, value: '-2' }, { pos: 3, value: 'E' }, { pos: 4, value: '+2' }, { pos: 5, value: '+3' }];
    expect(cutIndex(f, '+2')).toBe(4);
    expect(cutIndex(f, 'E')).toBe(3);
    expect(cutIndex(f, undefined)).toBe(-1);
    expect(cutIndex(f, '+9')).toBe(-1);
  });
  it('splits an MMA card into segments', async () => {
    const { cardSegments } = await import('../../shared/sports-ui');
    const b = (name: string) => g(name, undefined, '2026-03-01T00:00Z');
    const s = cardSegments([b('Co-main'), b('Prelim'), b('Early Prelims'), b('Heavyweight')]);
    expect(s.map((x) => x.label)).toEqual(['Main card', 'Prelims', 'Early prelims']);
    expect(s[0]!.bouts).toHaveLength(2);
  });
});
