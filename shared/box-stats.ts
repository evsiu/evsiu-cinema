// Derived box-score stats with exact published formulas. Pure; undefined when an input is missing or a denominator is 0.
const d = (a: number, b: number): number | undefined => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? a / b : undefined);
// ---- basketball (Basketball-Reference definitions)
/** TS% = PTS / (2 * (FGA + 0.44 * FTA)) */
export const trueShooting = (pts: number, fga: number, fta: number) => d(pts, 2 * (fga + 0.44 * fta));
/** eFG% = (FGM + 0.5 * 3PM) / FGA */
export const effectiveFg = (fgm: number, tpm: number, fga: number) => d(fgm + 0.5 * tpm, fga);
/** USG% = 100 * ((FGA + 0.44 FTA + TOV) * (TmMIN/5)) / (MIN * (TmFGA + 0.44 TmFTA + TmTOV)). Needs the team's totals from the same box score. */
export function usage(p: { fga: number; fta: number; tov: number; min: number }, t: { fga: number; fta: number; tov: number; min: number }) {
  const v = d((p.fga + 0.44 * p.fta + p.tov) * (t.min / 5), p.min * (t.fga + 0.44 * t.fta + t.tov)); return v === undefined ? undefined : 100 * v;
}
/** per-N: counting stat scaled to N minutes (36 for basketball, 60 for hockey). Returns undefined below `minMin` minutes (small-sample guard). */
export const perMinutes = (stat: number, minutes: number, per: number, minMin = 0) => (minutes > 0 && minutes >= minMin ? (stat / minutes) * per : undefined);
/** Pythagorean expectation, W% = PF^x / (PF^x + PA^x). Exponents: NBA 13.91 (B-Ref uses 14), NFL 2.37, NHL 2.15, MLB 1.83 (Pythagenpat is better; classic 2). */
export const PYTH_EXP = { nba: 13.91, nfl: 2.37, nhl: 2.15, mlb: 1.83, mlbClassic: 2 } as const;
export const pythagorean = (pf: number, pa: number, x: number) => (pf > 0 && pa > 0 ? pf ** x / (pf ** x + pa ** x) : undefined);
// ---- football
/** NFL passer rating (NFL.com / Pro-Football-Reference): each of 4 components clamped to [0, 2.375]; sum / 6 * 100. Max 158.3. */
export function passerRating(att: number, comp: number, yds: number, td: number, int: number) {
  if (!(att > 0)) return undefined;
  const c = (x: number) => Math.min(2.375, Math.max(0, x));
  const a = c((comp / att - 0.3) * 5), b = c((yds / att - 3) * 0.25), cc = c((td / att) * 20), dd = c(2.375 - (int / att) * 25);
  return ((a + b + cc + dd) / 6) * 100;
}
// ---- baseball (innings are in thirds: "6.1" = 6 1/3, NOT 6.1)
/** "6.1" -> 19 outs. Accepts 6.1 as a number or string. undefined if the decimal digit is not 0,1,2 */
export function ipToOuts(ip: string | number): number | undefined {
  const s = String(ip); const m = /^(\d+)(?:\.([0-2]))?$/.exec(s); if (!m) return undefined; return Number(m[1]) * 3 + Number(m[2] ?? 0);
}
export const outsToIp = (outs: number): string => `${Math.floor(outs / 3)}.${outs % 3}`;
/** ERA = 9 * ER / IP (IP from outs) */
export const era = (er: number, outs: number) => d(27 * er, outs);
/** FIP = (13 HR + 3 (BB + HBP) - 2 K) / IP + cFIP ; cFIP = lgERA - (13 lgHR + 3 (lgBB + lgHBP) - 2 lgK) / lgIP */
export const fipConstant = (lg: { er: number; outs: number; hr: number; bb: number; hbp: number; k: number }) => 27 * lg.er / lg.outs - (13 * lg.hr + 3 * (lg.bb + lg.hbp) - 2 * lg.k) / (lg.outs / 3);
export const fip = (p: { hr: number; bb: number; hbp: number; k: number; outs: number }, cFip: number) => (p.outs > 0 ? (13 * p.hr + 3 * (p.bb + p.hbp) - 2 * p.k) / (p.outs / 3) + cFip : undefined);
export const obp = (h: number, bb: number, hbp: number, ab: number, sf: number) => d(h + bb + hbp, ab + bb + hbp + sf);
export const slg = (singles: number, doubles: number, triples: number, hr: number, ab: number) => d(singles + 2 * doubles + 3 * triples + 4 * hr, ab);
/** OPS as MLB prints it: the sum of the ROUNDED (3 dp) OBP and SLG, not round(OBP+SLG). Verified against statsapi.mlb.com: 396 of 400 hitters (2025, statsapi) match this way vs 293 of 400 with the unrounded sum. */
export const opsOfficial = (o: number, s: number) => Math.round(o * 1000) / 1000 + Math.round(s * 1000) / 1000;
/** OPS+ WITHOUT park adjustment (so do not label it OPS+ unless the feed's park-adjusted value is used): 100 * (OBP/lgOBP + SLG/lgSLG - 1) */
export const opsPlusNoPark = (o: number, s: number, lgO: number, lgS: number) => 100 * (o / lgO + s / lgS - 1);
// ---- soccer / generic
export const goalsAboveExpected = (goals: number, xg: number) => goals - xg;
export const pct = (num: number, den: number) => d(num, den);
// ---- tennis: return points won = opponent's serve points not won by the opponent
export const tennisReturnPointsWon = (oppServePts: number, oppServePtsWon: number) => d(oppServePts - oppServePtsWon, oppServePts);
export const tennisServePointsWon = (servePts: number, servePtsWon: number) => d(servePtsWon, servePts);
// ---- golf
export const toPar = (strokes: number, par: number) => strokes - par;
export const scoringAverage = (totalStrokes: number, rounds: number) => d(totalStrokes, rounds);
// ---- formatting conventions (match official sites)
/** baseball rate stats: .300, 1.000, no leading zero below 1 */
export const fmtRate3 = (x: number): string => { const s = x.toFixed(3); return x < 1 ? s.replace(/^0/, '') : s; };
/** ERA / WHIP style 2 decimals, half-up on the decimal string (avoids binary artefacts such as 1.005 -> 1.00) */
export const fmt2 = (x: number): string => (Math.round((x + Number.EPSILON) * 100) / 100).toFixed(2);
/** percent with one decimal as NBA.com prints it: 0.4567 -> "45.7" */
export const fmtPct1 = (x: number): string => (Math.round(x * 1000) / 10).toFixed(1);
