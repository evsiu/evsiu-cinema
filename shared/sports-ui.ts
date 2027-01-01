// Pure helpers for the redesigned sports pages (hub, league, standings): bar scaling, streak tone, grouping and capping.
// Unit tested in tests/unit/sports-ui.test.ts. Nothing here invents data: every figure comes from the rows it is given.
import type { StandingGroup, StandingRow } from './sports';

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

/** the first side's share of the points on the board (0..1), or undefined when either score is not a plain number or nothing is scored yet.
 *  Drives the lead bar on score cards; it is the score split, not a win probability. */
export function scoreShare(a: string | undefined, b: string | undefined): number | undefined {
  const x = num(a);
  const y = num(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x + y === 0) return undefined;
  return x / (x + y);
}

/** up to two letters for a name with no picture: "Marcus Okafor" → "MO", "Okafor" → "O" */
export function initialsOf(name: string): string {
  return name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
}

// ---------- tennis, golf, F1: smaller modules ----------
/** tennis: per set, who won more games: { a, h, leader } for each set ("6-4" style entries) so the bars show how the match swung. Needs matching, readable set scores. */
export function setMargins(away: string[] | undefined, home: string[] | undefined): { a: number; h: number; lead: 'away' | 'home' | 'tie' }[] | undefined {
  if (!away?.length || away.length !== home?.length) return undefined;
  const out: { a: number; h: number; lead: 'away' | 'home' | 'tie' }[] = [];
  for (let i = 0; i < away.length; i++) {
    const a = parseInt(away[i]!, 10), h = parseInt(home[i]!, 10);
    if (!Number.isFinite(a) || !Number.isFinite(h)) return undefined;
    out.push({ a, h, lead: a === h ? 'tie' : a > h ? 'away' : 'home' });
  }
  return out;
}
/** golf: a score to par as a chip: "-16" → { text: '−16', tone: 'under' }, "E" → even, "+3" → over; anything else is shown as given */
export function parChip(v: string | undefined): { text: string; tone: 'under' | 'even' | 'over' | 'none' } {
  const t = (v ?? '').replace('−', '-').trim();
  if (/^(E|0|even)$/i.test(t)) return { text: 'E', tone: 'even' };
  const n = /^[-+]\d+$/.test(t) ? parseInt(t, 10) : NaN;
  if (!Number.isFinite(n)) return { text: v ?? '–', tone: 'none' };
  return { text: n < 0 ? `−${-n}` : `+${n}`, tone: n < 0 ? 'under' : n > 0 ? 'over' : 'even' };
}

/** a score of 100 or more (basketball): at full size two of them are wider than the card on a TV (web/src/styles/sports-studio.css) */
export const threeDigits = (...scores: (string | number | undefined)[]): boolean => scores.some((x) => String(x ?? '').length > 2);
