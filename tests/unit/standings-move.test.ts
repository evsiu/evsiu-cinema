import { describe, expect, it } from 'vitest';
import type { Standings } from '../../shared/sports';
import { rollSnap, withMovement, ranksOf } from '../../shared/standings-move';

const st = (order: string[], group = 'East'): Standings => ({ league: 'nhl', columns: [], groups: [{ name: group, rows: order.map((n, i) => ({ rank: i + 1, team: { name: n, short: n }, values: {} })) }] });
describe('standings movement', () => {
  it('rolls the snapshot once per day and keeps yesterday as prev', () => {
    const d1 = rollSnap(undefined, st(['A', 'B', 'C']), '2026-11-01');
    expect(d1.prev).toBeUndefined();
    expect(rollSnap(d1, st(['B', 'A', 'C']), '2026-11-01')).toBe(d1);
    const d2 = rollSnap(d1, st(['B', 'A', 'C']), '2026-11-02');
    expect(d2.prev).toEqual({ 'East|A': 1, 'East|B': 2, 'East|C': 3 });
    expect(d2.ranks).toEqual(ranksOf(st(['B', 'A', 'C'])));
  });
  it('marks places gained (+) and lost (-), nothing for unmoved or new teams, per group', () => {
    const out = withMovement(st(['B', 'A', 'C', 'D']), { 'East|A': 1, 'East|B': 2, 'East|C': 3 });
    expect(out.groups[0].rows.map((r) => r.move)).toEqual([1, -1, undefined, undefined]);
    expect(withMovement(st(['A']), { 'West|A': 3 }).groups[0].rows[0].move).toBeUndefined();
    const same = st(['A']);
    expect(withMovement(same, undefined)).toBe(same);
  });
});
