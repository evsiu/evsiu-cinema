import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { liveSituation, normalizeSummary } from '../../server/src/sports/espn';
import { leagueById } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(`tests/fixtures/espn/${n}.json`, 'utf8'));

describe('game page data (round 43): win-probability marks, all plays, networks', () => {
  it('NBA final: every scoring play with a win-probability row becomes a mark, in order, with the score after it', () => {
    const d = normalizeSummary(fx('sum_nba_final'), leagueById('nba')!);
    expect(d.winProb!.length).toBeGreaterThan(50);
    const m = d.winProbMarks!;
    expect(m.length).toBeGreaterThan(40);
    expect(m.every((x) => x.at >= 0 && x.at <= 1 && x.wp >= 0 && x.wp <= 1)).toBe(true);
    expect(m.every((x, i) => i === 0 || x.at >= m[i - 1]!.at)).toBe(true);
    expect(m[0]!.score).toMatch(/^\d+–\d+$/);
    expect(m[0]!.side).toMatch(/away|home/);
    const last = m[m.length - 1]!;
    const [a, h] = last.score!.split('–').map(Number);
    expect(a).toBe(Number(d.game.sides![0].score));
    expect(h).toBe(Number(d.game.sides![1].score));
  });
  it('NBA final: all plays are kept (capped), scoring flag only on scoring plays, networks listed', () => {
    const d = normalizeSummary(fx('sum_nba_final'), leagueById('nba')!);
    expect(d.allPlays!.length).toBe(200);
    expect(d.allPlays!.some((p) => !p.scoring)).toBe(true);
    expect(d.allPlays!.filter((p) => p.scoring).every((p) => !!p.score)).toBe(true);
    expect(d.info.broadcasts).toContain('NBA League Pass');
    expect(d.live).toBeUndefined();
  });
  it('NHL final: ESPN publishes no win-probability line for hockey, so there is nothing to mark (no invented chart)', () => {
    const d = normalizeSummary(fx('sum_nhl_final'), leagueById('nhl')!);
    expect(d.winProb).toBeUndefined();
    expect(d.winProbMarks).toBeUndefined();
    expect(d.timeline!.some((t) => t.scoring)).toBe(true);
  });
  it('a game that has not started has neither marks nor all-plays', () => {
    const d = normalizeSummary(fx('sum_nba'), leagueById('nba')!);
    expect(d.winProbMarks).toBeUndefined();
    expect(d.allPlays).toBeUndefined();
  });
  it('live situation lines only use what the feed gives', () => {
    expect(liveSituation(undefined)).toEqual([]);
    expect(liveSituation({ downDistanceText: '2nd & 7 at SEA 31', possessionText: 'CHI ball' })).toEqual(['2nd & 7 at SEA 31', 'CHI ball']);
    expect(liveSituation({ balls: 2, strikes: 1, outs: 1, onSecond: { playerId: 1 } })).toEqual(['2-1 count, 1 out', 'Runners on 2nd']);
    expect(liveSituation({ foo: 1 })).toEqual([]);
  });
});
