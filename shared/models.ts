// Pure model functions (batch 1). Parameters come from server/src/models/params/*.json (trained offline, models-report 2026-11-04) and are passed in,
// so this file stays free of I/O and JSON. Every output is an ESTIMATE: callers label it "est." with method and sample size (shared/sports-data.ts ModelBadge).
export interface NbaParams { A: { sigma: number; eps: number; home_adv: number }; C: { sigma: number; eps: number; home_const: number; spread_scale: number } }
export interface NflParams { intercept: number; coef: number[] }
export interface NhlVariant { rate_per60: number; kappa: number; home_edge: number; q_tiebreak_home: number }
export interface NhlParams { full: NhlVariant; lead_only: NhlVariant }
export interface MlbParams { c: number; intercept: number; coef: number[]; RE24: Record<string, number> }
export interface SoccerWpParams { lambda_home: number; lambda_away: number; cum_goal_share_by_minute: number[] }
export interface LogitParams { intercept: number; coef: number[]; penalty?: number }

/** standard normal CDF, W. J. Cody-style double precision (Hart 1968 rational approximation as in West 2005); |error| < 1e-14 vs scipy in tests */
export function normCdf(x: number): number {
  const ax = Math.abs(x); let c: number;
  if (ax > 37) c = 0;
  else {
    const e = Math.exp(-ax * ax / 2);
    if (ax < 7.07106781186547) {
      let b = 3.52624965998911e-02 * ax + 0.700383064443688; b = b * ax + 6.37396220353165; b = b * ax + 33.912866078383; b = b * ax + 112.079291497871; b = b * ax + 221.213596169931; b = b * ax + 220.206867912376;
      c = e * b;
      b = 8.83883476483184e-02 * ax + 1.75566716318264; b = b * ax + 16.064177579207; b = b * ax + 86.7807322029461; b = b * ax + 296.564248779674; b = b * ax + 637.333633378831; b = b * ax + 793.826512519948; b = b * ax + 440.413735824752;
      c = c / b;
    } else { let b = ax + 0.65; b = ax + 4 / b; b = ax + 3 / b; b = ax + 2 / b; b = ax + 1 / b; c = e / b / 2.506628274631; }
  }
  return x > 0 ? 1 - c : c;
}
const clamp01 = (p: number) => Math.min(1, Math.max(0, p));

/** Poisson pmf array 0..n */
function poisArr(mu: number, n: number): number[] { const a = new Array<number>(n + 1); a[0] = Math.exp(-mu); for (let k = 1; k <= n; k++) a[k] = (a[k - 1]! * mu) / k; return a; }
/** P(X - Y > m) and P(X - Y = m) for independent Poisson X~mx, Y~my (truncated at 30 goals each) */
function skellamTail(mx: number, my: number, m: number): { gt: number; eq: number } {
  const N = 30; const px = poisArr(mx, N), py = poisArr(my, N); let gt = 0, eq = 0;
  for (let x = 0; x <= N; x++) for (let y = 0; y <= N; y++) { const d = x - y; const w = px[x]! * py[y]!; if (d > m) gt += w; else if (d === m) eq += w; }
  return { gt, eq };
}

// ---------- NBA ----------
/** P(home wins). diff = home - away (running max of the score), tMin = minutes left in regulation (in OT: minutes left in the OT period, <= 5). homeSpread: the home spread (-3.5 = home favoured) or undefined. */
export function wpNba(P: NbaParams, diff: number, tMin: number, homeSpread?: number): number {
  const t = Math.max(0, tMin) / 48; const A = P.A; const C = P.C;
  if (homeSpread === undefined || !Number.isFinite(homeSpread)) return clamp01(normCdf((diff + A.home_adv * t) / (A.sigma * Math.sqrt(t + A.eps))));
  const mu = -homeSpread; return clamp01(normCdf((diff + (C.home_const + C.spread_scale * mu) * t) / (C.sigma * Math.sqrt(t + C.eps))));
}
// ---------- NFL ----------
export interface NflState { scoreDiffPos: number; secondsLeft: number; posSpread: number; down: 1 | 2 | 3 | 4; ydstogo: number; yardline100: number; posTimeouts: number; defTimeouts: number }
/** P(possession team wins). posSpread: spread from the possession team's view, positive = favoured. */
export function wpNfl(P: NflParams, s: NflState): number {
  const el = (3600 - s.secondsLeft) / 3600; const ex = Math.exp(-4 * el); const yl = (100 - s.yardline100) / 100;
  const x = [s.scoreDiffPos / ex, s.posSpread * ex, yl * (1 - el), yl, s.down === 1 ? 1 : 0, s.down === 2 ? 1 : 0, s.down === 3 ? 1 : 0, Math.log(Math.min(40, Math.max(1, s.ydstogo))), s.posTimeouts - s.defTimeouts, el];
  let z = P.intercept; for (let i = 0; i < x.length; i++) z += P.coef[i]! * x[i]!;
  return 1 / (1 + Math.exp(-z));
}
// ---------- NHL ----------
/** P(home wins incl. OT/shootout). pregameHome: fair pregame home win prob (de-vigged) or undefined for the lead-only fit. */
export function wpNhl(P: NhlParams, diff: number, minLeft: number, pregameHome?: number): number {
  const f = pregameHome === undefined ? P.lead_only : P.full;
  const lg = pregameHome === undefined ? 0 : Math.log(pregameHome / (1 - pregameHome));
  const delta = (pregameHome === undefined ? 0 : f.kappa * lg) + f.home_edge;
  if (minLeft <= 0) return diff > 0 ? 1 : diff < 0 ? 0 : f.q_tiebreak_home;
  const lh = f.rate_per60 * Math.exp(delta / 2) * (minLeft / 60), la = f.rate_per60 * Math.exp(-delta / 2) * (minLeft / 60);
  const r = skellamTail(lh, la, -diff); return clamp01(r.gt + f.q_tiebreak_home * r.eq);
}
// ---------- MLB ----------
/** P(home wins). inning >= 1, top = true for the away half; outs 0..2; bases bit mask b1 + 2*b2 + 4*b3. In extras, the caller passes the ghost runner on 2B in `bases` (MLB rule since 2020). */
export function wpMlb(P: MlbParams, inning: number, top: boolean, outs: number, bases: number, diff: number): number {
  const re = P.RE24[`${outs}_${bases}`] ?? 0.5;
  const deff = diff + (top ? -re : re);
  const rem = inning <= 9 ? (9 - inning) * 2 + (top ? 1 : 0) : top ? 1 : 0;
  const s = Math.sqrt(rem + P.c); const z = P.intercept + (P.coef[0]! * deff) / s + P.coef[1]! / s;
  return 1 / (1 + Math.exp(-z));
}
// ---------- soccer ----------
/** 1X2 at `minute` (0..90+), regulation only. Returns [home, draw, away]. Uses league-mean scoring rates (no team strength): an ESTIMATE of the score state only. */
export function wpSoccer(P: SoccerWpParams, minute: number, diff: number): [number, number, number] {
  const F = P.cum_goal_share_by_minute; const m = Math.min(99, Math.max(0, minute)); const i = Math.floor(m); const fr = m - i;
  const cum = i >= 99 ? F[99]! : F[i]! * (1 - fr) + F[i + 1]! * fr; const rem = Math.max(0, 1 - cum);
  const mh = P.lambda_home * rem, ma = P.lambda_away * rem;
  if (rem <= 0) return diff > 0 ? [1, 0, 0] : diff < 0 ? [0, 0, 1] : [0, 1, 0];
  const a = skellamTail(mh, ma, -diff); const b = skellamTail(ma, mh, diff); // away wins if (Y-X) > diff
  return [a.gt, a.eq, b.gt];
}
// ---------- xG ----------
export interface SoccerShot { x: number; y: number; head: boolean; penalty: boolean; freeKick: boolean; corner: boolean; counter: boolean }
/** StatsBomb coordinates (120 x 80, attacking x = 120). For ESPN coordinates convert first (see report). */
export function xgSoccer(P: LogitParams, s: SoccerShot): number {
  if (s.penalty) return P.penalty ?? 0.81;
  const dx = 120 - s.x, dy = 40 - s.y; const dist = Math.max(1, Math.hypot(dx, dy)); let ang = Math.atan2(8 * dx, dx * dx + dy * dy - 16); if (ang < 0) ang += Math.PI;
  const ld = Math.log(dist); const f = [ld, ang, s.head ? 1 : 0, s.freeKick ? 1 : 0, s.corner ? 1 : 0, s.counter ? 1 : 0, ld * (s.head ? 1 : 0)];
  let z = P.intercept; for (let i = 0; i < f.length; i++) z += P.coef[i]! * f[i]!; return 1 / (1 + Math.exp(-z));
}
export interface NhlShot { x: number; y: number; attackRight: boolean; shotType: string; powerPlay: boolean; shortHanded: boolean; rebound: boolean }
const NHL_TYPES = ['wrist', 'snap', 'slap', 'backhand', 'tip-in', 'deflected', 'wrap-around'];
/** api-web coordinates in feet. Caller excludes empty-net, shootout and blocked shots (not modelled). */
export function xgNhl(P: LogitParams, s: NhlShot): number {
  const dx = s.attackRight ? 89 - s.x : 89 + s.x; const dist = Math.max(1, Math.hypot(dx, s.y)); let ang = Math.atan2(6 * dx, dx * dx + s.y * s.y - 9); if (ang < 0) ang += Math.PI;
  const f = [Math.log(dist), ang, s.powerPlay ? 1 : 0, s.shortHanded ? 1 : 0, s.rebound ? 1 : 0, ...NHL_TYPES.map((t) => (s.shotType === t ? 1 : 0))];
  let z = P.intercept; for (let i = 0; i < f.length; i++) z += P.coef[i]! * f[i]!; return 1 / (1 + Math.exp(-z));
}
// ---------- Elo ----------
export const eloExpected = (diff: number): number => 1 / (1 + 10 ** (-diff / 400));
export function eloUpdate(rh: number, ra: number, homeScore: number, awayScore: number, o: { K: number; hfa: number; mov: 'none' | '538' | 'soccer'; neutral?: boolean }): [number, number] {
  const hf = o.neutral ? 0 : o.hfa; const d = rh + hf - ra; const e = eloExpected(d); const s = homeScore > awayScore ? 1 : homeScore === awayScore ? 0.5 : 0; const m = Math.abs(homeScore - awayScore);
  let mult = 1;
  if (o.mov === '538' && m > 0) { const wd = s === 1 ? d : -d; mult = (Math.log(m + 1) * 2.2) / (wd * 0.001 + 2.2); }
  if (o.mov === 'soccer') mult = m <= 1 ? 1 : m === 2 ? 1.5 : (11 + m) / 8;
  const dl = o.K * mult * (s - e); return [rh + dl, ra - dl];
}
/** soccer 1X2 from the Elo diff (incl. home advantage) by an ordered logit */
export function eloSoccer1x2(diff: number, scale: number, cut: number): [number, number, number] {
  const x = diff / scale; const a = 1 / (1 + Math.exp(-(x - cut))), b = 1 / (1 + Math.exp(-(x + cut))); return [a, b - a, 1 - b];
}
/** engine-wide display rule: never show 0% or 100% for a game that is not decided */
export const showPct = (p: number, decided = false): string => (decided ? `${Math.round(p * 100)}%` : `${Math.min(99, Math.max(1, Math.round(p * 100)))}%`);
