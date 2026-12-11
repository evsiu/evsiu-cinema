// Sports › Leagues row order (web/src/pages/sportsRows.tsx): pure, so the unit tests and the page share it.
import { LEAGUES } from './sports';

/** every row's id: the ESPN leagues, then the two rows with their own pages */
export const ROW_IDS: string[] = [...LEAGUES.map((l) => l.id), 'olympics', 'cricket'];

/** the profile's order: its saved ids first (unknown and repeated ids dropped), then every other row in the default order (followed leagues first) */
export function orderRows(saved: string[] | undefined, followed: Set<string>): string[] {
  const known = new Set(ROW_IDS);
  const head = (saved ?? []).filter((id, i, a) => known.has(id) && a.indexOf(id) === i);
  const rest = [...ROW_IDS.filter((id) => followed.has(id)), ...ROW_IDS.filter((id) => !followed.has(id))].filter((id) => !head.includes(id));
  return [...head, ...rest];
}
/** move `id` one place up (-1) or down (+1); unchanged at the ends */
export function moveRow(order: string[], id: string, by: -1 | 1): string[] {
  const i = order.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= order.length) return order;
  const out = order.slice();
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}
