// Pure helpers of the sports game, league and event pages (split out of shared/sports-ui.ts in the sports audit, Dec 2026, so the Sports hub's
// shared chunk does not carry them): win-probability path, box columns, the per-sport centrepiece modules, stat layout, bracket and card segments.
// Unit tested in tests/unit/sports-ui.test.ts and tests/unit/sports-modules.test.ts. Nothing here invents data.
import type { Drive, ShotPoint, SoccerShot, SportGame, StatPair } from './sports';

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

// ---------- per-sport centrepiece modules (game page Summary) ----------
/** shots on goal per period, each side (hockey): a goal or a save counts, a miss or a block does not. Periods keep their order; overtime is "OT". */
export function sogByPeriod(points: ShotPoint[]): { labels: string[]; away: number[]; home: number[] } | undefined {
  const keys = [...new Set(points.map((p) => p.period).filter((p): p is string => !!p))].sort((a, b) => Number(a) - Number(b));
  if (keys.length === 0) return undefined;
  const on = points.filter((p) => p.result === 'goal' || p.result === 'save');
  if (on.length === 0) return undefined;
  const count = (side: 'away' | 'home', k: string) => on.filter((p) => p.side === side && p.period === k).length;
  return { labels: keys.map((k) => (Number(k) <= 3 ? `P${k}` : 'OT')), away: keys.map((k) => count('away', k)), home: keys.map((k) => count('home', k)) };
}

/** the x position (0..100 across the field) of a point on a drive row: the away side attacks to the right, the home side to the left */
export const driveX = (side: 'away' | 'home', progress: number): number => (side === 'away' ? progress : 100 - progress);
/** a drive row's bar as { x, w } on the 0..100 field, always drawn left to right */
export function driveBar(d: Pick<Drive, 'side' | 'start' | 'end'>): { x: number; w: number } {
  const a = driveX(d.side, d.start), b = driveX(d.side, d.end);
  return { x: Math.min(a, b), w: Math.max(0.8, Math.abs(a - b)) };
}
/** scoring drives, per side, for the caption under the chart */
export function driveTally(drives: Drive[]): { away: { drives: number; yards: number }; home: { drives: number; yards: number } } {
  const t = { away: { drives: 0, yards: 0 }, home: { drives: 0, yards: 0 } };
  for (const d of drives) { t[d.side].drives++; t[d.side].yards += Math.max(0, d.yards ?? 0); }
  return t;
}

/** soccer: the shot's place on a full pitch drawn 0..100 × 0..100, away attacking right. Home shots are turned round (the feed gives each team its own attacking direction). */
export function pitchPos(s: Pick<SoccerShot, 'x' | 'y' | 'side'>): { x: number; y: number } {
  return s.side === 'away' ? { x: s.x, y: s.y } : { x: 100 - s.x, y: 100 - s.y };
}
/** shots per slice of the match (default 15 minutes) for each side: the "who was pressing when" strip. Stoppage time falls into the last slice of its half. */
export function shotBins(shots: SoccerShot[], size = 15, end = 90): { label: string; away: number; home: number; goals: number }[] {
  // up to minute 100 it is stoppage time of a normal match (it stays in the last slice); beyond that the game went to extra time
  const latest = Math.max(0, ...shots.map((s) => s.minute));
  const n = Math.ceil((latest <= 100 ? end : Math.min(latest + 1, 120)) / size);
  const bins = Array.from({ length: n }, (_, i) => ({ label: `${i * size}-${(i + 1) * size}'`, away: 0, home: 0, goals: 0 }));
  for (const s of shots) {
    const i = Math.min(n - 1, Math.floor(s.minute / size));
    bins[i]![s.side]++;
    if (s.result === 'goal') bins[i]!.goals++;
  }
  return bins;
}
export function shotTally(shots: SoccerShot[], side: 'away' | 'home'): { total: number; on: number; goals: number; blocked: number; off: number } {
  const mine = shots.filter((s) => s.side === side);
  const c = (f: (s: SoccerShot) => boolean) => mine.filter(f).length;
  return { total: mine.length, on: c((s) => s.result === 'on' || s.result === 'goal'), goals: c((s) => s.result === 'goal'), blocked: c((s) => s.result === 'block'), off: c((s) => s.result === 'off') };
}

// ---------- team-stat bars specialised per sport ----------
export interface StatRow { pair: StatPair; /** how the bar is drawn: a share split (possession), a percentage scaled to 100, or a count scaled to the larger side */ kind: 'split' | 'pct' | 'count'; a: number; h: number; /** 0..1 widths for the two bars */ af: number; hf: number; lowerBetter: boolean }
const PRIORITY: Record<string, RegExp[]> = {
  soccer: [/possession/, /^shots$|total shots/, /on target|on goal/, /corner/, /pass/, /foul/, /offside/, /yellow/, /red/, /save/],
  football: [/total yards/, /passing/, /rushing/, /1st|first down/, /3rd|third/, /4th|fourth/, /turnover/, /penalt/, /sack/, /possession/],
  basketball: [/field goal|fg/, /3-point|three|3pt/, /free throw|ft/, /rebound/, /assist/, /turnover/, /steal/, /block/, /paint/, /fast/],
  hockey: [/shots on goal|^shots/, /power play/, /hit/, /faceoff|face-off/, /block/, /takeaway/, /giveaway/, /penalty|pim/],
  baseball: [/^hits/, /^runs/, /home run/, /error/, /strikeout/, /walk/, /left on/],
};
const LOWER = /turnover|foul|penalt|error|giveaway|sack|interception|offside|card|fumble|lost|pim/i;
/** "30:12" → 1812 (time of possession), "46%" / "46.2" → the number, "5-12" → 5 */
export function statValue(v: string): number {
  const t = /^(\d+):(\d{2})$/.exec(v.trim());
  if (t) return Number(t[1]) * 60 + Number(t[2]);
  const m = /-?\d+(\.\d+)?/.exec(v);
  return m ? Number(m[0]) : 0;
}
/**
 * The Summary's team-stat bars per sport: the sport's own stats first and in its own order (shots before fouls in soccer, yards
 * before turnovers in football), possession as ONE split bar, percentages scaled to 100 instead of to each other, and the rest of
 * the feed's list after those. Never more than `limit` rows; nothing is invented, a stat the feed lacks is not shown.
 */
export function layoutStats(sport: string, stats: StatPair[], limit = 10): StatRow[] {
  const order = PRIORITY[sport] ?? [];
  const rank = (s: StatPair) => { const i = order.findIndex((re) => re.test(s.label.toLowerCase())); return i < 0 ? 99 : i; };
  const sorted = stats.map((s, i) => ({ s, i, r: rank(s) })).sort((x, y) => x.r - y.r || x.i - y.i).slice(0, limit);
  return sorted.map(({ s }) => {
    const a = /:\d{2}$/.test(s.away) || /:\d{2}$/.test(s.home) ? statValue(s.away) : s.awayN, h = /:\d{2}$/.test(s.away) || /:\d{2}$/.test(s.home) ? statValue(s.home) : s.homeN;
    const label = s.label.toLowerCase();
    const poss = /possession/.test(label) && a + h > 0;
    const pct = !poss && (/%|pct|percent/.test(label) || (/%/.test(s.away) && /%/.test(s.home)));
    const max = Math.max(a, h, 1e-9);
    return {
      pair: s, a, h, lowerBetter: LOWER.test(s.label),
      kind: poss ? 'split' : pct ? 'pct' : 'count',
      af: poss ? a / (a + h) : pct ? Math.min(1, a / 100) : a / max,
      hf: poss ? h / (a + h) : pct ? Math.min(1, h / 100) : h / max,
    } as StatRow;
  });
}

/** a tournament round from a game's note ("Round of 16", "Sweet 16", "Elite Eight", "Quarterfinal", "Final Four", "National Championship"); order 1 = earliest */
export function roundOf(note: string | undefined): { label: string; order: number } | undefined {
  const t = (note ?? '').toLowerCase();
  if (!t) return undefined;
  const r = /round of (\d+)/.exec(t);
  if (r) { const n = parseInt(r[1]!, 10); return { label: `Round of ${n}`, order: n >= 64 ? 1 : n >= 32 ? 2 : n >= 16 ? 3 : n >= 8 ? 4 : 5 }; }
  if (/first round/.test(t)) return { label: 'First round', order: 1 };
  if (/second round/.test(t)) return { label: 'Second round', order: 2 };
  if (/sweet (16|sixteen)/.test(t)) return { label: 'Sweet 16', order: 3 };
  if (/elite (8|eight)|quarter/.test(t)) return { label: 'Quarterfinals', order: 4 };
  if (/final four|semi/.test(t)) return { label: 'Semifinals', order: 5 };
  if (/championship|final/.test(t)) return { label: 'Final', order: 6 };
  return undefined;
}
export interface BracketRound { label: string; order: number; games: SportGame[] }
/** group already-loaded games into tournament rounds, earliest round first, games in start order. Empty unless at least one game carries a round note,
 *  so ordinary league days never show a bracket. Nothing is projected: rounds that have no games yet simply are not listed. */
export function buildBracket(games: SportGame[]): BracketRound[] {
  const by = new Map<number, BracketRound>();
  const seen = new Set<string>();
  for (const g of games) {
    const r = roundOf(g.note);
    if (!r || !g.sides || seen.has(g.id)) continue;
    seen.add(g.id);
    const cur = by.get(r.order) ?? { label: r.label, order: r.order, games: [] };
    cur.games.push(g);
    by.set(r.order, cur);
  }
  return [...by.values()].sort((a, b) => a.order - b.order).map((r) => ({ ...r, games: r.games.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)) }));
}

/** an MMA card in the order fans read it: main event first, then by the card segment its name carries (main card, prelims, early prelims) */
export function cardSegments(bouts: SportGame[]): { label: string; bouts: SportGame[] }[] {
  const seg = (b: SportGame) => (/early/i.test(b.name) ? 'Early prelims' : /prelim/i.test(b.name) ? 'Prelims' : 'Main card');
  const order = ['Main card', 'Prelims', 'Early prelims'];
  return order.map((label) => ({ label, bouts: bouts.filter((b) => seg(b) === label) })).filter((s) => s.bouts.length);
}
