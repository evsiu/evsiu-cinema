import { describe, expect, it } from 'vitest';
import { quietBoardTtl, QUIET_LEAD_MS, QUIET_MAX_STALE_MS, QUIET_TTL_MS } from '../../server/src/sports/espn';
import { LIVE_MAX_STALE_MS, LIVE_TTL_MS, type Scoreboard, type SportGame } from '../../shared/sports';

const T = Date.parse('2026-12-08T12:00:00Z');
const g = (state: SportGame['state'], start: number) => ({ state, start: new Date(start).toISOString() }) as SportGame;
const board = (...games: SportGame[]): Scoreboard => ({ league: 'nhl', date: '2026-12-08', games });
const LIVE = [LIVE_TTL_MS, LIVE_MAX_STALE_MS];

describe('quietBoardTtl (today scoreboard cache rules)', () => {
  it('nothing cached yet: live rules', () => expect(quietBoardTtl(undefined, T)).toEqual(LIVE));
  it('a game on: live rules', () => expect(quietBoardTtl({ value: board(g('in', T - 3600_000), g('pre', T + 9 * 3600_000)), at: T - 1000 }, T)).toEqual(LIVE));
  it('empty board (off season): served from cache, refreshed in the background', () => {
    expect(quietBoardTtl({ value: board(), at: T - 30_000 }, T)).toEqual([QUIET_TTL_MS, QUIET_MAX_STALE_MS]);
  });
  it('all games over: quiet', () => expect(quietBoardTtl({ value: board(g('post', T - 5 * 3600_000)), at: T - 90_000 }, T)[0]).toBe(QUIET_TTL_MS));
  it('evening games later: quiet, but never served past the lead before the first start', () => {
    const start = T + 3600_000;
    const [ttl, maxStale] = quietBoardTtl({ value: board(g('pre', start), g('pre', start + 3600_000)), at: T - 10_000 }, T);
    expect(ttl).toBe(QUIET_TTL_MS);
    expect(T - 10_000 + maxStale).toBe(start - QUIET_LEAD_MS);
  });
  it('a game about to start: live rules', () => expect(quietBoardTtl({ value: board(g('pre', T + QUIET_LEAD_MS - 1)), at: T - 1000 }, T)).toEqual(LIVE));
  it('a delayed game (pre, past its start): live rules', () => expect(quietBoardTtl({ value: board(g('pre', T - 600_000)), at: T - 1000 }, T)).toEqual(LIVE));
  it('a game with no readable start (TBD): live rules', () => {
    const tbd = { state: 'pre', start: 'TBD' } as SportGame;
    expect(quietBoardTtl({ value: board(tbd, g('pre', T + 9 * 3600_000)), at: T - 1000 }, T)).toEqual(LIVE);
  });
  it('a quiet copy older than the cap: live rules (waits for a fresh one)', () => expect(quietBoardTtl({ value: board(), at: T - QUIET_MAX_STALE_MS - 1 }, T)).toEqual(LIVE));
});
