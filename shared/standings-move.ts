// Standings movement: places gained (+) or lost (-) in a group since the previous day's table. One snapshot of the ranks is kept per
// league per day; the snapshot before today's is what today's table is compared with. Only real moves are marked; teams that were not
// in the previous table (new, renamed) get nothing. Pure; unit tested (tests/unit/standings-move.test.ts).
import type { Standings } from './sports';

export interface RankSnap { day: string; ranks: Record<string, number>; prev?: Record<string, number> }
const keyOf = (group: string, team: string) => `${group}|${team}`;

export function ranksOf(st: Standings): Record<string, number> {
  const out: Record<string, number> = {};
  for (const g of st.groups) for (const r of g.rows) out[keyOf(g.name, r.team.name)] = r.rank;
  return out;
}

/** the snapshot to keep for `day`: unchanged within a day; on a new day, today's ranks with the old day's ranks as `prev` */
export function rollSnap(snap: RankSnap | undefined, st: Standings, day: string): RankSnap {
  if (snap && snap.day === day) return snap;
  return { day, ranks: ranksOf(st), prev: snap?.ranks };
}

export function withMovement(st: Standings, prev: Record<string, number> | undefined): Standings {
  if (!prev) return st;
  return { ...st, groups: st.groups.map((g) => ({ ...g, rows: g.rows.map((r) => { const p0 = prev[keyOf(g.name, r.team.name)]; return p0 && p0 !== r.rank ? { ...r, move: p0 - r.rank } : r; }) })) };
}
