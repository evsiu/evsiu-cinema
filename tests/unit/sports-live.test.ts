import { describe, expect, it } from 'vitest';
import { accent, countdownLabel, leagueMark, margin, pickFeatured, tickerOrder, type AroundGame } from '../../shared/sports-live';
import type { SportGame } from '../../shared/sports';

const side = (n: string, score?: string, teamId?: string) => ({ name: n, short: n, score, teamId });
const g = (id: string, state: SportGame['state'], a: string, b: string, start = '2026-10-29T20:00:00Z', ids: [string?, string?] = []): SportGame => ({ id, name: id, start, state, detail: '', sides: [side('A' + id, a, ids[0]), side('B' + id, b, ids[1])] });
const NOW = Date.parse('2026-10-29T19:00:00Z');

describe('countdownLabel', () => {
  it('speaks minutes, hours, days', () => {
    expect(countdownLabel(NOW + 30_000, NOW)).toBe('Starting now');
    expect(countdownLabel(NOW + 25 * 60_000, NOW)).toBe('Starts in 25 min');
    expect(countdownLabel(NOW + 2 * 3600_000 + 10 * 60_000, NOW)).toBe('Starts in 2 h 10 min');
    expect(countdownLabel(NOW + 3 * 3600_000, NOW)).toBe('Starts in 3 h');
    expect(countdownLabel(NOW + 30 * 3600_000, NOW)).toMatch(/Tomorrow|Fri|Sat/);
  });
});

describe('pickFeatured', () => {
  const items: AroundGame[] = [
    { league: 'nba', game: g('1', 'in', '100', '60') },
    { league: 'nba', game: g('2', 'in', '88', '87') },
    { league: 'nfl', game: g('3', 'pre', '', '', '2026-10-29T19:30:00Z') },
  ];
  it('closest live game wins', () => expect(pickFeatured(items, new Set(), NOW)?.game.id).toBe('2'));
  it('a followed team beats closeness', () => {
    const more = [...items, { league: 'nhl', game: g('4', 'in', '5', '0', undefined, ['9', '8']) }];
    expect(pickFeatured(more, new Set(['nhl:9']), NOW)?.game.id).toBe('4');
  });
  it('falls back to the next game to start', () => expect(pickFeatured([items[2]!], new Set(), NOW)?.game.id).toBe('3'));
  it('nothing → undefined', () => expect(pickFeatured([], new Set(), NOW)).toBeUndefined());
  it('margin', () => expect(margin(g('x', 'in', '10', '7'))).toBe(3));
});

describe('tickerOrder / accent', () => {
  it('live, then upcoming, then finals', () => {
    const o = tickerOrder([{ league: 'a', game: g('f', 'post', '1', '0') }, { league: 'a', game: g('p', 'pre', '', '') }, { league: 'a', game: g('l', 'in', '1', '1') }], new Set());
    expect(o.map((x) => x.game.id)).toEqual(['l', 'p', 'f']);
  });
  it('rejects white / bad colours', () => {
    expect(accent({ name: 'x', short: 'x', color: 'ffffff' }, '#123456')).toBe('#123456');
    expect(accent({ name: 'x', short: 'x', color: 'c8102e' }, '#123456')).toBe('#c8102e');
    expect(accent(undefined, '#123456')).toBe('#123456');
  });
});

describe('leagueMark', () => {
  it('keeps short marks, initials for long names', () => {
    expect(leagueMark('NBA')).toBe('NBA');
    expect(leagueMark('Premier League')).toBe('PL');
    expect(leagueMark('Champions League')).toBe('CL');
    expect(leagueMark('Olympics')).toBe('Olympics');
  });
});
