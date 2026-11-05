// Odds and win probability, normalised. Informational only: nothing here links to a sportsbook, nudges a bet or ranks a "pick".
// De-vig maths lives in shared/odds-math.ts (Shin for three-way markets). Pure functions (unit tested in tests/unit/odds.test.ts); the ESPN adapter is server/src/odds.ts. Rules that live in the UI too:
// off by default (Settings → Sports → Odds, and a separate Win probability toggle), never on a kids profile, nothing at all while scores are hidden
// (a line, a predictor or its movement can give a result away), always labelled "Informational only".

import { fromAmerican } from './odds-math';

/** one game's market, as ESPN's feed reports it. Sides are the game's own: `home` / `away` match GameDetail.game.sides[1] / [0]. */
export interface GameOdds {
  /** who published the line ("Draft Kings"); the name only, never a link */
  provider?: string;
  /** epoch ms the feed was read; the page says "Updated 12 min ago" and marks it stale after STALE_MS */
  asOf: number;
  /** the spread from the HOME side's view: -3.5 = home gives 3.5 points. Prices are decimal. */
  spread?: { line: number; homePrice?: number; awayPrice?: number };
  total?: { line: number; overPrice?: number; underPrice?: number };
  /** American moneylines and the same prices as decimals. `draw` is present for three-way (soccer) markets. */
  moneyline?: { home: number; away: number; draw?: number; homeDecimal: number; awayDecimal: number; drawDecimal?: number };
  /** raw implied chance per side (sums to more than 1: the margin is in it) and the de-vigged fair chance (sums to 1) */
  implied?: { home: number; away: number; draw?: number };
  /** absent when the market is three-way and the draw price is missing: a two-way "fair" line for soccer would overstate the home side by about 14 points */
  fair?: { home: number; away: number; draw?: number };
  /** the bookmaker's margin on the moneyline, as a fraction (0.046 = 4.6 %) */
  vig?: number;
  /** how `fair` was computed: multiplicative for two outcomes, Shin (1993) for three; the page tooltip reads "Margin 4.6 %. Method: Shin (3-way)" */
  fairMethod?: 'multiplicative' | 'shin';
  /** true for a three-outcome sport whose feed lacked the draw price: only the raw implied chances are given, never a fair line */
  partial?: boolean;
  /** opening line to now, where the feed has both */
  movement?: { spread?: { open: number; now: number }; total?: { open: number; now: number }; /** American prices, both sides, at the open and now */ moneyline?: { open: { home: number; away: number }; now: { home: number; away: number } } };
}

/** a win-probability series for the HOME side, 0..1 per point (oldest first). `predictor` is the pre-game projection. */
export interface WinProbSeries {
  source: 'predictor' | 'live';
  asOf: number;
  points: number[];
  predictor?: { home: number; away: number };
}

export const STALE_MS = 15 * 60_000;

/** American price → decimal price: +125 → 2.25, -145 → 1.6897. Undefined for 0 / non-numbers / |a| < 100 */
export function americanToDecimal(a: number): number | undefined {
  if (!Number.isFinite(a) || Math.abs(a) < 100) return undefined;
  return a > 0 ? 1 + a / 100 : 1 + 100 / -a;
}
/** the chance a decimal price implies (vig included) */
export const impliedFromDecimal = (d: number): number => 1 / d;
/** multiplicative de-vig: every implied chance divided by their sum, so the set sums to 1. Returns the fair chances and the margin (sum - 1). */
export function devig(implied: number[]): { fair: number[]; vig: number } | undefined {
  if (!implied.length || implied.some((p) => !Number.isFinite(p) || p <= 0)) return undefined;
  const sum = implied.reduce((a, b) => a + b, 0);
  return { fair: implied.map((p) => p / sum), vig: sum - 1 };
}

/** "58%" for a 0..1 chance, never "100%" / "0%" for a chance that is not a certainty */
export function pct(p: number): string {
  const v = Math.round(p * 100);
  return `${Math.min(99, Math.max(1, v))}%`;
}
/** "+125" / "-145" */
export const fmtMoney = (a: number): string => (a > 0 ? `+${a}` : String(a));
/** "-3.5" / "+3.5" / "PK" */
export const fmtLine = (n: number): string => (n === 0 ? 'PK' : n > 0 ? `+${n}` : String(n));

export const isStale = (asOf: number, now: number, ms = STALE_MS): boolean => now - asOf > ms;
/** "just now", "12 min ago", "3 h ago" */
export function ago(asOf: number, now: number): string {
  const m = Math.max(0, Math.round((now - asOf) / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/** can any market figure be shown? Off by default; never for a kids profile; never while scores are hidden. `kind`: the odds strip, or win probability / predictor. */
export function oddsVisible(s: { oddsOn?: boolean; probOn?: boolean; kids?: boolean; hideScores?: boolean }, kind: 'odds' | 'prob'): boolean {
  if (s.kids || s.hideScores) return false;
  return kind === 'odds' ? s.oddsOn === true : s.probOn === true;
}

/** the favourite side by the fair chance, for the bar's emphasis: undefined at a coin flip. With a draw in the market the draw is a side too: a draw-favoured match has no favourite. */
export function favourite(o: Pick<GameOdds, 'fair'>): 'home' | 'away' | undefined {
  if (!o.fair || Math.abs(o.fair.home - o.fair.away) < 0.005) return undefined;
  if (o.fair.draw !== undefined && o.fair.draw > Math.max(o.fair.home, o.fair.away)) return undefined;
  return o.fair.home > o.fair.away ? 'home' : 'away';
}

/**
 * The price and probability maths for the moneylines of one game, home first.
 *  - two outcomes: multiplicative de-vig;
 *  - three outcomes (`draw` given): Shin de-vig over home / draw / away;
 *  - `threeWay` (a sport with a draw, i.e. soccer) but no draw price: NO fair line and no vig (a two-way line for a three-outcome sport
 *    is wrong by about 14 points on the home side); the raw implied chances are returned with `partial: true`.
 */
export function fromMoneylines(home: number, away: number, draw?: number, threeWay = false): Pick<GameOdds, 'moneyline' | 'implied' | 'fair' | 'vig' | 'fairMethod' | 'partial'> | undefined {
  const hd = americanToDecimal(home), ad = americanToDecimal(away);
  if (hd === undefined || ad === undefined) return undefined;
  const dd = draw === undefined ? undefined : americanToDecimal(draw);
  if (draw !== undefined && dd === undefined) draw = undefined; // an unusable draw price counts as missing
  if (draw !== undefined && dd !== undefined) {
    const m = fromAmerican([home, draw, away]);
    if (!m) return undefined;
    return {
      moneyline: { home, away, draw, homeDecimal: hd, awayDecimal: ad, drawDecimal: dd },
      implied: { home: m.implied[0]!, draw: m.implied[1]!, away: m.implied[2]! },
      fair: { home: m.fair[0]!, draw: m.fair[1]!, away: m.fair[2]! },
      vig: m.margin,
      fairMethod: 'shin',
    };
  }
  const implied = { home: impliedFromDecimal(hd), away: impliedFromDecimal(ad) };
  if (threeWay) return { moneyline: { home, away, homeDecimal: hd, awayDecimal: ad }, implied, partial: true };
  const m = fromAmerican([home, away]);
  if (!m) return undefined;
  return { moneyline: { home, away, homeDecimal: hd, awayDecimal: ad }, implied, fair: { home: m.fair[0]!, away: m.fair[1]! }, vig: m.margin, fairMethod: 'multiplicative' };
}

/** what a game detail may carry for the toggles in force (the server gates with this; the page never sees what the profile did not ask for) */
export function gateMarket<T extends { odds?: unknown; winProbSeries?: unknown; winProb?: unknown; winProbMarks?: unknown; models?: unknown; matchup?: { prob?: unknown; odds?: unknown } }>(d: T, want: { odds: boolean; prob: boolean }): T {
  const out: T = { ...d };
  // the legacy fields (matchup.odds / matchup.prob / winProb) are market data too: they follow the same two switches
  if (!want.odds) { delete out.odds; if (out.matchup) { const { odds: _o, ...rest } = out.matchup; out.matchup = rest; } }
  // a matchup chance that was DERIVED from the betting line is odds data, not the predictor
  if (want.prob && !want.odds && out.matchup && (out.matchup.prob as { source?: string } | undefined)?.source === 'odds') { const { prob: _q, ...rest } = out.matchup; out.matchup = rest; }
  if (!want.prob) { delete out.winProbSeries; delete out.winProb; delete out.winProbMarks; delete out.models; if (out.matchup) { const { prob: _p, ...rest } = out.matchup; out.matchup = rest; } }
  return out;
}
