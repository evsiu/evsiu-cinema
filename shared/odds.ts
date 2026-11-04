// Odds and win probability, normalised. Informational only: nothing here links to a sportsbook, nudges a bet or ranks a "pick".
// Pure functions (unit tested in tests/unit/odds.test.ts); the ESPN adapter is server/src/odds.ts. Rules that live in the UI too:
// off by default (Settings → Sports → Odds, and a separate Win probability toggle), never on a kids profile, nothing at all while scores are hidden
// (a line, a predictor or its movement can give a result away), always labelled "Informational only".

/** one game's market, as ESPN's feed reports it. Sides are the game's own: `home` / `away` match GameDetail.game.sides[1] / [0]. */
export interface GameOdds {
  /** who published the line ("Draft Kings"); the name only, never a link */
  provider?: string;
  /** epoch ms the feed was read; the page says "Updated 12 min ago" and marks it stale after STALE_MS */
  asOf: number;
  /** the spread from the HOME side's view: -3.5 = home gives 3.5 points. Prices are decimal. */
  spread?: { line: number; homePrice?: number; awayPrice?: number };
  total?: { line: number; overPrice?: number; underPrice?: number };
  /** American moneylines and the same prices as decimals */
  moneyline?: { home: number; away: number; homeDecimal: number; awayDecimal: number };
  /** raw implied chance per side (sums to more than 1: the margin is in it) and the de-vigged fair chance (sums to 1) */
  implied?: { home: number; away: number };
  fair?: { home: number; away: number };
  /** the bookmaker's margin on the moneyline, as a fraction (0.046 = 4.6 %) */
  vig?: number;
  /** opening line to now, where the feed has both */
  movement?: { spread?: { open: number; now: number }; total?: { open: number; now: number } };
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

/** the favourite side by the fair chance, for the bar's emphasis: undefined at a coin flip */
export function favourite(o: Pick<GameOdds, 'fair'>): 'home' | 'away' | undefined {
  if (!o.fair || Math.abs(o.fair.home - o.fair.away) < 0.005) return undefined;
  return o.fair.home > o.fair.away ? 'home' : 'away';
}

/** the price and probability maths for two American moneylines (home, away) */
export function fromMoneylines(home: number, away: number): Pick<GameOdds, 'moneyline' | 'implied' | 'fair' | 'vig'> | undefined {
  const hd = americanToDecimal(home), ad = americanToDecimal(away);
  if (hd === undefined || ad === undefined) return undefined;
  const implied = { home: impliedFromDecimal(hd), away: impliedFromDecimal(ad) };
  const d = devig([implied.home, implied.away]);
  if (!d) return undefined;
  return { moneyline: { home, away, homeDecimal: hd, awayDecimal: ad }, implied, fair: { home: d.fair[0]!, away: d.fair[1]! }, vig: d.vig };
}

/** what a game detail may carry for the toggles in force (the server gates with this; the page never sees what the profile did not ask for) */
export function gateMarket<T extends { odds?: unknown; winProbSeries?: unknown; winProb?: unknown; winProbMarks?: unknown; matchup?: { prob?: unknown; odds?: unknown } }>(d: T, want: { odds: boolean; prob: boolean }): T {
  const out: T = { ...d };
  // the legacy fields (matchup.odds / matchup.prob / winProb) are market data too: they follow the same two switches
  if (!want.odds) { delete out.odds; if (out.matchup) { const { odds: _o, ...rest } = out.matchup; out.matchup = rest; } }
  // a matchup chance that was DERIVED from the betting line is odds data, not the predictor
  if (want.prob && !want.odds && out.matchup && (out.matchup.prob as { source?: string } | undefined)?.source === 'odds') { const { prob: _q, ...rest } = out.matchup; out.matchup = rest; }
  if (!want.prob) { delete out.winProbSeries; delete out.winProb; delete out.winProbMarks; if (out.matchup) { const { prob: _p, ...rest } = out.matchup; out.matchup = rest; } }
  return out;
}
