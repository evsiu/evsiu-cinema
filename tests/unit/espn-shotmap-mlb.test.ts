import { describe, expect, it } from 'vitest';
import { shotMap } from '../../server/src/sports/espn';
import { leagueById } from '../../shared/sports';

describe('MLB spray chart', () => {
  const side = new Map<string, 'away' | 'home'>([['22', 'away'], ['15', 'home']]);
  const play = (i: number, text: string, x: number, y: number, team = '22') => ({ id: `p${i}`, type: { text: 'Play Result' }, text, hitCoordinate: { x, y }, team: { id: team } });
  it('keeps located balls in play, tells hits, home runs and outs apart, and skips pitches', () => {
    const plays = [
      play(1, 'Turner doubled to center.', 157, 82), play(2, 'Schwarber homered to right center (447 feet).', 218, 41), play(3, 'Bohm flied out to left.', 90, 100),
      play(4, 'Harper singled to left.', 95, 148), play(5, 'Realmuto grounded out to short.', 110, 160),
      { id: 'x', type: { text: 'Ball In Play' }, text: 'Pitch 2', hitCoordinate: { x: 1, y: 1 }, team: { id: '22' } },
      { id: 'y', type: { text: 'Play Result' }, text: 'Strikeout', team: { id: '22' } },
    ];
    const r = shotMap(plays, leagueById('mlb')!, side)!;
    expect(r.kind).toBe('baseball');
    expect(r.points.map((p) => p.result)).toEqual(['hit', 'hr', 'out', 'hit', 'out']);
    expect(r.points.filter((p) => p.made)).toHaveLength(3);
  });
  it('returns nothing for a thin game', () => {
    expect(shotMap([play(1, 'Turner doubled.', 100, 100)], leagueById('mlb')!, side)).toBeUndefined();
  });
});
