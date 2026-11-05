// Basketball helpers for the game page (batch 4): shot zones from the located shots, and the box score split into starters, bench and did-not-play.
// Zones use the shot's measured spot in feet (x across the 50 ft court, y up from the baseline, basket at 25 / 5.25) and, for threes, the feed's own point value.
// Unit tested in tests/unit/b4-basketball-ui.test.ts. Counts only: no model, no estimate.
import type { BoxGroup, BoxRow, ShotPoint } from './sports';

export type ZoneKey = 'ra' | 'paint' | 'mid' | 'c3' | 'ab3';
export const ZONES: { key: ZoneKey; label: string }[] = [
  { key: 'ra', label: 'At the rim' }, { key: 'paint', label: 'Paint' }, { key: 'mid', label: 'Mid-range' }, { key: 'c3', label: 'Corner 3' }, { key: 'ab3', label: 'Above-the-break 3' },
];
const BX = 25, BY = 5.25;

/** which zone a shot belongs to: threes by their value (corner = within 3 ft of the sideline), twos by their distance from the basket */
export function shotZone(p: Pick<ShotPoint, 'x' | 'y' | 'value'>): ZoneKey {
  const dx = p.x - BX, dy = p.y - BY;
  const d = Math.hypot(dx, dy);
  if (p.value === 3) return Math.abs(dx) >= 21.5 && p.y <= 14.5 ? 'c3' : 'ab3';
  if (d <= 4.5) return 'ra';
  if (Math.abs(dx) <= 8 && p.y <= 19) return 'paint';
  return 'mid';
}

export interface ZoneCell { key: ZoneKey; label: string; made: number; att: number; pct: number | undefined }
export interface ZoneSummary { zones: ZoneCell[]; made: number; att: number }

/** attempts and makes per zone for the given shots (free throws are not in the located set) */
export function zoneSummary(points: ShotPoint[]): ZoneSummary {
  const cells = ZONES.map((z) => ({ ...z, made: 0, att: 0, pct: undefined as number | undefined }));
  for (const p of points) {
    const c = cells.find((z) => z.key === shotZone(p))!;
    c.att++;
    if (p.made) c.made++;
  }
  for (const c of cells) c.pct = c.att ? c.made / c.att : undefined;
  return { zones: cells, made: cells.reduce((a, c) => a + c.made, 0), att: cells.reduce((a, c) => a + c.att, 0) };
}

/** share of the attempts that were threes, and the share at the rim: the "shot diet" in two numbers */
export const shotDiet = (z: ZoneSummary): { three: number; rim: number } | undefined => {
  if (!z.att) return undefined;
  const g = (k: ZoneKey) => z.zones.find((c) => c.key === k)!.att;
  return { three: (g('c3') + g('ab3')) / z.att, rim: g('ra') / z.att };
};

export interface BoxSplit { starters: BoxRow[]; bench: BoxRow[]; dnp: BoxRow[] }
/** starters (the feed's flag; the first five who played when it gives none), the bench in minutes order as the feed lists them, and those who did not play */
export function splitBox(g: BoxGroup): BoxSplit {
  const played = g.rows.filter((r) => !r.dnp);
  const dnp = g.rows.filter((r) => !!r.dnp);
  const flagged = played.filter((r) => r.starter);
  const starters = flagged.length ? flagged : played.slice(0, 5);
  const bench = played.filter((r) => !starters.includes(r));
  return { starters, bench, dnp };
}

/** a "+/-" cell as a number, or undefined ("--", "") */
export function plusMinus(v: string | undefined): number | undefined {
  const m = /^([+\-−])?(\d+)$/.exec((v ?? '').trim());
  if (!m) return undefined;
  const n = Number(m[2]);
  return m[1] === '-' || m[1] === '−' ? -n : n;
}

/** the columns the box table shows, in order, picked by label from the feed's own columns (missing ones are skipped) */
export const BB_COLS = ['MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', 'TO', 'FG', '3PT', 'FT', '+/-'];
export function bbColumns(columns: string[], max = 11): number[] {
  const out: number[] = [];
  for (const c of BB_COLS) {
    const i = columns.findIndex((x) => x.toUpperCase() === c);
    if (i >= 0) out.push(i);
  }
  return out.slice(0, max);
}
