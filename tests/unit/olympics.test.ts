import { describe, expect, it } from 'vitest';
import { GAMES, dayOfGames, daysUntil, gamesOn, laterGames, nextGames, olyOnNow, openingLabel, phaseOf } from '../../shared/olympics';
import type { LiveChannel } from '../../shared/types';

const la = GAMES.find((g) => g.id === 'oly-la28')!;
const ch = (name: string, programs: { title: string; start: string; end: string }[]): LiveChannel => ({ id: name, number: 1, name, logoSeed: name, programs } as unknown as LiveChannel);

describe('Games calendar', () => {
  const nov26 = Date.UTC(2026, 10, 2);
  it('out of season: nothing on, the next Games is LA 2028, the next Paralympics follow it', () => {
    expect(gamesOn(nov26)).toEqual([]);
    expect(nextGames(nov26)!.id).toBe('oly-la28');
    expect(nextGames(nov26, GAMES, true)!.id).toBe('para-la28');
    expect(laterGames(nov26, 2).map((g) => g.id)).toEqual(['para-la28', 'oly-fra30']);
  });
  it('phases and the Games on right now', () => {
    expect(phaseOf(la, la.opens - 1)).toBe('upcoming');
    expect(phaseOf(la, la.opens)).toBe('live');
    expect(phaseOf(la, la.closes)).toBe('over');
    expect(gamesOn(la.opens + 86_400_000).map((g) => g.id)).toEqual(['oly-la28']);
    expect(nextGames(la.opens + 86_400_000)!.id).toBe('para-la28');
  });
  it('after the last listed Games there is no next', () => {
    expect(nextGames(Date.UTC(2040, 0, 1))).toBeUndefined();
    expect(laterGames(Date.UTC(2040, 0, 1))).toEqual([]);
  });
  it('days until and the opening label in the host zone', () => {
    expect(daysUntil(la, la.opens - 3 * 86_400_000 - 5)).toBe(3);
    expect(daysUntil(la, la.opens + 1)).toBe(0);
    expect(openingLabel(la)).toBe('July 14, 2028'); // the evening of the 14th in Los Angeles is already the 15th in UTC
    expect(openingLabel(la, 'closes')).toBe('July 30, 2028');
  });
  it('day of the Games', () => {
    expect(dayOfGames(la, la.opens)).toEqual({ day: 1, of: 16 });
    expect(dayOfGames(la, la.opens + 3.5 * 86_400_000).day).toBe(4);
    expect(dayOfGames(la, la.closes + 5 * 86_400_000).day).toBe(16);
  });
});

describe('Olympic coverage on the guide', () => {
  const now = Date.parse('2028-07-20T12:00:00Z');
  it('counts a channel airing an Olympic programme now, not one that has ended or has not started', () => {
    const list = [
      ch('NBC', [{ title: 'Olympics: Swimming finals', start: '2028-07-20T11:00:00Z', end: '2028-07-20T13:00:00Z' }]),
      ch('ESPN', [{ title: 'Olympic highlights', start: '2028-07-20T09:00:00Z', end: '2028-07-20T10:00:00Z' }]),
      ch('Fox', [{ title: 'Paralympic Games', start: '2028-07-20T13:00:00Z', end: '2028-07-20T14:00:00Z' }]),
      ch('Olympic Channel', []),
    ];
    expect(olyOnNow(list, now).map((c) => c.name)).toEqual(['NBC', 'Olympic Channel']);
    expect(olyOnNow(undefined, now)).toEqual([]);
  });
});
