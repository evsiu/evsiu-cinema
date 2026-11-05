// Batch 13 helpers: the soccer / rugby match rail (goals and cards on the 90 minutes), the odds line-movement rows, and the period words per sport.
// Pure, unit tested (tests/unit/sports-b5.test.ts). Nothing here estimates: every figure is what the feed reported.
import type { GameOdds } from './odds';
import { fmtLine, fmtMoney } from './odds';
import type { TimelineItem } from './sports';

export type RailKind = 'goal' | 'pen' | 'yellow' | 'red' | 'try' | 'sub';
export interface RailEvent { id: string; /** minute on the rail, stoppage time added to its half's end */ min: number; side?: 'away' | 'home'; kind: RailKind; text: string; clock: string }
export interface MatchRail { events: RailEvent[]; /** the length of the rail in minutes: 90, or what extra time / a late goal needs */ length: number; /** where the half-time mark sits */ half: number }

/** "11'" -> 11, "45'+2'" -> 47, "90'+4'" -> 94, "45+2" -> 47; undefined when there is no minute in it */
export function clockMinute(clock: string): number | undefined {
  const m = /^\s*(\d{1,3})\s*'?\s*(?:\+\s*(\d{1,2}))?/.exec(clock);
  if (!m) return undefined;
  return Number(m[1]) + (m[2] ? Number(m[2]) : 0);
}

const kindOf = (t: TimelineItem): RailKind | undefined => {
  const k = (t.kind ?? '').toLowerCase();
  if (k === 'yellow' || /yellow card/i.test(t.text)) return 'yellow';
  if (k === 'red' || /red card/i.test(t.text)) return 'red';
  if (/\btry\b/i.test(t.text) && t.scoring) return 'try';
  if (/penalty/i.test(t.text) && t.scoring) return 'pen';
  if (t.scoring || k === 'goal') return 'goal';
  return undefined; // substitutions, half-time marks, VAR: not on the rail
};

/** the events worth a mark on the rail, in order. Needs a side for a goal to sit above or below the line; one the feed gave no side is dropped. */
export function matchRail(items: TimelineItem[] | undefined): MatchRail | undefined {
  if (!items?.length) return undefined;
  const events: RailEvent[] = [];
  for (const t of items) {
    const kind = kindOf(t);
    const min = clockMinute(t.clock);
    if (!kind || min === undefined || !t.side) continue;
    events.push({ id: t.id, min, side: t.side, kind, text: t.text, clock: t.clock });
  }
  if (!events.length) return undefined;
  events.sort((a, b) => a.min - b.min);
  const last = events[events.length - 1]!.min;
  const length = last > 90 ? (last > 105 ? 120 : 105) : 90;
  return { events, length, half: length === 90 ? 45 : length / 2 };
}

/** a rail position 0..1, kept off the very edge so a mark never clips */
export const railPos = (min: number, length: number): number => Math.min(0.985, Math.max(0.015, min / length));

export interface MoveRow { key: 'spread' | 'total' | 'moneyline'; label: string; open: string; now: string; /** now - open, in the line's own unit */ delta: number; deltaText: string; /** open and now as positions 0..1 on a scale that always holds both and the middle of the move */ from: number; to: number; word: string }

const fmtDelta = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(Math.round(n * 10) / 10)}`;

/** the rows of the line-movement card: one per market that has both an opening and a current figure. Spread is the HOME side's number (as everywhere in shared/odds). */
export function moveRows(o: GameOdds | undefined, home: string, away: string): MoveRow[] {
  const mv = o?.movement;
  if (!mv) return [];
  const rows: MoveRow[] = [];
  const pos = (a: number, b: number): [number, number] => {
    const pad = Math.max(1, Math.abs(b - a));
    const lo = Math.min(a, b) - pad, hi = Math.max(a, b) + pad;
    return [(a - lo) / (hi - lo), (b - lo) / (hi - lo)];
  };
  if (mv.spread) {
    const { open, now } = mv.spread;
    const d = now - open;
    const [from, to] = pos(open, now);
    // a spread that falls (-3 to -4.5) means the home side is being favoured by more
    const word = d === 0 ? 'No move' : d < 0 ? `${home} favoured by more` : `${away} favoured by more`;
    rows.push({ key: 'spread', label: 'Spread', open: fmtLine(open), now: fmtLine(now), delta: d, deltaText: fmtDelta(d), from, to, word });
  }
  if (mv.total) {
    const { open, now } = mv.total;
    const d = now - open;
    const [from, to] = pos(open, now);
    rows.push({ key: 'total', label: 'Total', open: String(open), now: String(now), delta: d, deltaText: fmtDelta(d), from, to, word: d === 0 ? 'No move' : d > 0 ? 'Higher scoring expected' : 'Lower scoring expected' });
  }
  if (mv.moneyline) {
    const { open, now } = mv.moneyline;
    // the home price as decimal odds: a shorter price (smaller decimal) means the market likes the home side more
    const dec = (a: number) => (a > 0 ? 1 + a / 100 : 1 + 100 / -a);
    const d = dec(now.home) - dec(open.home);
    const [from, to] = pos(dec(open.home), dec(now.home));
    rows.push({ key: 'moneyline', label: `${home} ML`, open: fmtMoney(open.home), now: fmtMoney(now.home), delta: d, deltaText: d === 0 ? 'Even' : d < 0 ? 'Shorter' : 'Longer', from, to, word: d === 0 ? 'No move' : d < 0 ? `${home} more fancied` : `${home} less fancied` });
  }
  return rows;
}

/** the unit of a line-score column per sport: baseball "Inning", hockey "Period", soccer / rugby "Half", the rest "Quarter" */
export function periodNoun(sport: string): { title: string; unit: string } {
  switch (sport) {
    case 'baseball': return { title: 'Inning by inning', unit: 'Inning' };
    case 'hockey': return { title: 'Period by period', unit: 'Period' };
    case 'soccer': case 'rugby': case 'rugby-league': return { title: 'Half by half', unit: 'Half' };
    default: return { title: 'Period by period', unit: 'Period' };
  }
}
