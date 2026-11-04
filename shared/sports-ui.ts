// Pure helpers for the redesigned sports pages (hub, league, standings): bar scaling, streak tone, grouping and capping.
// Unit tested in tests/unit/sports-ui.test.ts. Nothing here invents data: every figure comes from the rows it is given.
import type { SportGame, StandingGroup, StandingRow } from './sports';

/** "12", ".650", "+5", "−3", "1:31.2" → a number, or NaN when it is not one */
export function num(s: string | undefined): number {
  if (!s) return NaN;
  const t = s.replace('−', '-').replace(/^\+/, '').trim();
  return /^-?\d*\.?\d+$/.test(t) ? parseFloat(t) : NaN;
}

/** relative bar lengths (0.12..1) for one column of a group: the best row is full, the worst short but visible; undefined when the column is not numeric */
export function barFills(rows: StandingRow[], key: string): number[] | undefined {
  const v = rows.map((r) => num(r.values[key]));
  const ok = v.filter((x) => Number.isFinite(x));
  if (ok.length < 2) return undefined;
  const lo = Math.min(...ok);
  const hi = Math.max(...ok);
  if (hi === lo) return v.map(() => 1);
  return v.map((x) => (Number.isFinite(x) ? 0.12 + 0.88 * ((x - lo) / (hi - lo)) : 0.12));
}

/** the column the mini bar follows: points where a league has them, else win percentage */
export function barKey(columns: { key: string }[]): string | undefined {
  return (columns.find((c) => c.key === 'points') ?? columns.find((c) => c.key === 'pts') ?? columns.find((c) => c.key === 'winPercent'))?.key;
}

/** "W3" → 'w', "L2" → 'l', anything else → '' */
export function streakTone(s: string | undefined): 'w' | 'l' | '' {
  if (!s) return '';
  return /^W\d/i.test(s) ? 'w' : /^L\d/i.test(s) ? 'l' : '';
}

/** "7-3" or "6-3-1" → wins out of the games played (for a ten-dot meter) */
export function l10Parts(l10: string | undefined): { w: number; n: number } | undefined {
  const m = /^(\d+)-(\d+)(?:-(\d+))?$/.exec(l10 ?? '');
  if (!m) return undefined;
  const w = +m[1]!;
  const n = w + +m[2]! + (m[3] ? +m[3] : 0);
  return n > 0 && n <= 12 ? { w, n } : undefined;
}

/** the distinct qualification bands in a group, in the order they first appear */
export function noteLegend(rows: StandingRow[]): { label: string; color?: string }[] {
  const seen = new Map<string, { label: string; color?: string }>();
  for (const r of rows) if (r.note && !seen.has(r.note.label)) seen.set(r.note.label, r.note);
  return [...seen.values()];
}

/** which standings group to open on: the one with a followed team, else the first when the table is long, else all (-1) */
export function defaultGroup(groups: StandingGroup[], isFav: (r: StandingRow) => boolean, longAfter = 40): number {
  const mine = groups.findIndex((g) => g.rows.some(isFav));
  if (mine >= 0 && groups.length > 2) return mine;
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  return groups.length > 2 && total > longAfter ? 0 : -1;
}

/** split a day's games into the scores page sections, followed teams first; each game appears once */
export function sectionGames(list: SportGame[], isMine: (g: SportGame) => boolean) {
  const mine = list.filter(isMine);
  const rest = list.filter((g) => !mine.includes(g));
  return { mine, live: rest.filter((g) => g.state === 'in'), pre: rest.filter((g) => g.state === 'pre'), post: rest.filter((g) => g.state === 'post') };
}

/** keep at most `max` games across the sections in order (so a 60-game college Saturday never mounts 60 cards) */
export function capSections<T extends { length: number }>(sections: T[], max: number): { kept: T[]; hidden: number } {
  let left = max;
  let hidden = 0;
  const kept: T[] = [];
  for (const s of sections) {
    const take = Math.min(left, s.length);
    kept.push((s as unknown as unknown[]).slice(0, take) as unknown as T);
    left -= take;
    hidden += s.length - take;
  }
  return { kept, hidden };
}

/** the first side's share of the points on the board (0..1), or undefined when either score is not a plain number or nothing is scored yet.
 *  Drives the lead bar on score cards; it is the score split, not a win probability. */
export function scoreShare(a: string | undefined, b: string | undefined): number | undefined {
  const x = num(a);
  const y = num(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x + y === 0) return undefined;
  return x / (x + y);
}

// ---------- game page (phase 3) ----------
/** a stepped win-probability path: the line holds its value until the next sample, then jumps (no sloping between plays).
 *  `pts` are home win chances 0..1, x runs 0..w, y runs h (0 %) .. 0 (100 %). Returns '' for fewer than two samples. */
export function stepPath(pts: number[], w: number, h: number): string {
  if (pts.length < 2) return '';
  const y = (p: number) => ((1 - Math.min(1, Math.max(0, p))) * h).toFixed(1);
  let d = `M0,${y(pts[0]!)}`;
  for (let i = 1; i < pts.length; i++) {
    const x = ((i / (pts.length - 1)) * w).toFixed(1);
    d += ` L${x},${y(pts[i - 1]!)} L${x},${y(pts[i]!)}`;
  }
  return d;
}

/** the stat columns a one-screen box table keeps (never more than `max`, 8 on the TV): the ones people read first come first, then the
 *  feed's own order. Returns the kept column indexes in display order. */
const BOX_FIRST = ['MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '+/-', 'FG', '3PT', 'FT', 'TO', 'G', 'A', 'SOG', 'TOI', 'H', 'R', 'RBI', 'HR', 'BB', 'K', 'SO', 'IP', 'ER', 'ERA', 'YDS', 'TD', 'C/ATT', 'CAR', 'REC', 'TOT', 'SH', 'SV'];
export function boxColumns(columns: string[], max = 8): number[] {
  if (columns.length <= max) return columns.map((_, i) => i);
  const rank = (c: string) => { const i = BOX_FIRST.indexOf(c.toUpperCase()); return i < 0 ? 999 : i; };
  const keep = columns.map((c, i) => ({ i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i).slice(0, max).map((x) => x.i);
  return keep.sort((a, b) => a - b);
}

/** up to two letters for a name with no picture: "Marcus Okafor" → "MO", "Okafor" → "O" */
export function initialsOf(name: string): string {
  return name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
}
