// Score track (basketball, football): every scoring change of a game on ONE clock, built from the play-by-play, and the exact arithmetic on it
// (largest leads, lead changes, ties, time in the lead, scoring runs, the margin per quarter). Nothing here is a model: every figure is a count or a
// sum of points the feed reported, so none of it carries an `est` flag. Unit tested in tests/unit/b4-score-track.test.ts.
import type { GameDetail, ScoreStep, ScoreTrack } from './sports';

/** the clock plan of a league: seconds in one regulation period, how many, and one overtime. Undefined for a sport this module does not draw. */
export function clockPlan(leagueId: string): { per: number; n: number; ot: number } | undefined {
  switch (leagueId) {
    case 'nba': return { per: 720, n: 4, ot: 300 };
    case 'wnba': return { per: 600, n: 4, ot: 300 };
    case 'mens-college-basketball': return { per: 1200, n: 2, ot: 300 };
    case 'womens-college-basketball': return { per: 600, n: 4, ot: 300 };
    case 'nfl': case 'college-football': return { per: 900, n: 4, ot: 600 };
    default: return undefined;
  }
}

/** "11:15" or "45.3" (seconds only, the last minute) -> seconds on the clock; undefined when it is not a clock */
export function clockSeconds(display: string): number | undefined {
  const t = display.trim();
  const m = /^(\d+):(\d{2})(?:\.\d+)?$/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  if (/^\d+(\.\d+)?$/.test(t)) return Math.floor(Number(t));
  return undefined;
}

export interface TrackPlay { period: number; clock: string; away: number; home: number }

/** elapsed game seconds of a clock reading (a countdown clock) in period `p` */
export function elapsedAt(plan: { per: number; n: number; ot: number }, p: number, left: number): number {
  if (p <= plan.n) return (p - 1) * plan.per + (plan.per - Math.min(left, plan.per));
  return plan.n * plan.per + (p - plan.n - 1) * plan.ot + (plan.ot - Math.min(left, plan.ot));
}

/**
 * Build the track from plays in game order. The score never goes down (ESPN's lists sometimes show a team's score dropping back for a play or two,
 * so the running maximum is used, as everywhere else) and only a play that changes the score becomes a step.
 */
export function buildTrack(plays: TrackPlay[], leagueId: string): ScoreTrack | undefined {
  const plan = clockPlan(leagueId);
  if (!plan) return undefined;
  const steps: ScoreStep[] = [];
  let a = 0, h = 0, last = 0;
  for (const p of plays) {
    const left = clockSeconds(p.clock);
    if (left === undefined || !Number.isFinite(p.away) || !Number.isFinite(p.home) || p.period < 1) continue;
    const na = Math.max(a, p.away), nh = Math.max(h, p.home);
    if (na === a && nh === h) continue;
    const e = Math.max(last, elapsedAt(plan, p.period, left));
    steps.push({ e, a: na, h: nh, p: p.period });
    a = na; h = nh; last = e;
  }
  return steps.length >= 2 ? { ...plan, steps } : undefined;
}

/** "Q3 8:12" / "H2 4:00" / "OT 2:10" for an elapsed time */
export function clockLabel(track: Pick<ScoreTrack, 'per' | 'n' | 'ot'>, e: number): string {
  const reg = track.per * track.n;
  let p: number, left: number;
  if (e < reg) { p = Math.floor(e / track.per) + 1; left = track.per - (e - (p - 1) * track.per); }
  else { const k = Math.floor((e - reg) / track.ot); p = track.n + k + 1; left = track.ot - (e - reg - k * track.ot); }
  const l = Math.max(0, Math.round(left));
  const clock = `${Math.floor(l / 60)}:${String(l % 60).padStart(2, '0')}`;
  const name = p > track.n ? (p - track.n > 1 ? `OT${p - track.n}` : 'OT') : track.n === 2 ? `H${p}` : `Q${p}`;
  return `${name} ${clock}`;
}

/** where the game ended on the track's clock: a finished game ran to the end of its last period, a live one to its latest score */
export function trackEnd(track: ScoreTrack, state: 'pre' | 'in' | 'post', periodsPlayed?: number): number {
  const lastE = track.steps[track.steps.length - 1]!.e;
  if (state !== 'post') return Math.max(lastE, 1);
  const n = Math.max(track.n, periodsPlayed ?? track.n);
  return Math.max(lastE, track.per * track.n + (n - track.n) * track.ot);
}

export interface LeadStats {
  /** biggest lead of each side in points and when it was reached (undefined when the side never led) */
  away?: { pts: number; e: number };
  home?: { pts: number; e: number };
  /** times the lead changed hands (a tie in between still counts as one change) */
  changes: number;
  /** times the score was tied after the opening basket */
  ties: number;
  /** seconds each side held the lead, and seconds tied */
  secs: { away: number; home: number; tied: number };
}

export function leadStats(track: ScoreTrack, end: number): LeadStats {
  let away: LeadStats['away'], home: LeadStats['home'];
  let changes = 0, ties = 0, lastLeader: 'away' | 'home' | undefined;
  const secs = { away: 0, home: 0, tied: 0 };
  let prevE = 0, prevM = 0;
  const credit = (to: number) => {
    const d = Math.max(0, Math.min(to, end) - prevE);
    if (prevM > 0) secs.away += d; else if (prevM < 0) secs.home += d; else secs.tied += d;
  };
  for (const s of track.steps) {
    credit(s.e);
    const m = s.a - s.h;
    if (m > 0 && (!away || m > away.pts)) away = { pts: m, e: s.e };
    if (m < 0 && (!home || -m > home.pts)) home = { pts: -m, e: s.e };
    if (m === 0) ties++;
    const leader = m > 0 ? 'away' : m < 0 ? 'home' : undefined;
    if (leader) { if (lastLeader && lastLeader !== leader) changes++; lastLeader = leader; }
    prevE = Math.min(s.e, end); prevM = m;
  }
  credit(end);
  return { ...(away ? { away } : {}), ...(home ? { home } : {}), changes, ties, secs };
}

export interface Run { side: 'away' | 'home'; pts: number; from: number; to: number }

/** unanswered scoring runs: the points one side scored in a row while the other did not score. Longest first, ties broken by the later run. */
export function scoringRuns(track: ScoreTrack, top = 3, minPts = 6): Run[] {
  const runs: Run[] = [];
  let pa = 0, ph = 0;
  let cur: Run | undefined;
  for (const s of track.steps) {
    const da = s.a - pa, dh = s.h - ph;
    pa = s.a; ph = s.h;
    if (da > 0 && dh > 0) { if (cur) runs.push(cur); cur = undefined; continue; }
    const side = da > 0 ? 'away' : dh > 0 ? 'home' : undefined;
    if (!side) continue;
    const pts = da > 0 ? da : dh;
    if (cur && cur.side === side) { cur.pts += pts; cur.to = s.e; } else { if (cur) runs.push(cur); cur = { side, pts, from: s.e, to: s.e }; }
  }
  if (cur) runs.push(cur);
  return runs.filter((r) => r.pts >= minPts).sort((x, y) => y.pts - x.pts || y.from - x.from).slice(0, top);
}

/** the margin (away minus home) at each step, as a polyline over 0..1 on x (time) and -1..1 on y (home lead down, away lead up), scaled by `cap` points */
export function marginPath(track: ScoreTrack, end: number, cap: number): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [{ x: 0, y: 0 }];
  let m = 0;
  for (const s of track.steps) {
    const x = Math.min(1, s.e / end);
    pts.push({ x, y: Math.max(-1, Math.min(1, m / cap)) }); // the score held until this moment
    m = s.a - s.h;
    pts.push({ x, y: Math.max(-1, Math.min(1, m / cap)) });
  }
  pts.push({ x: 1, y: Math.max(-1, Math.min(1, m / cap)) });
  return pts;
}

export interface QuarterRow { label: string; away: number; home: number; margin: number }
/** one row per period from the line score (the total column is dropped); a period the feed shows as "–" is skipped */
export function quarterRows(periods: NonNullable<GameDetail['periods']>): QuarterRow[] {
  const out: QuarterRow[] = [];
  const [ra, rh] = periods.rows;
  if (!ra || !rh) return out;
  periods.labels.forEach((label, i) => {
    if (i === periods.labels.length - 1 && /^(t|tot|total)$/i.test(label)) return;
    const a = Number(ra.scores[i]), h = Number(rh.scores[i]);
    if (!Number.isFinite(a) || !Number.isFinite(h)) return;
    out.push({ label, away: a, home: h, margin: a - h });
  });
  return out;
}

/** the period number and the clock string ("8:12") of an elapsed time: the inverse of elapsedAt */
export function periodClock(track: Pick<ScoreTrack, 'per' | 'n' | 'ot'>, e: number): { p: number; clock: string } {
  const reg = track.per * track.n;
  let p: number, left: number;
  if (e < reg) { p = Math.floor(e / track.per) + 1; left = track.per - (e - (p - 1) * track.per); }
  else { const k = Math.floor((e - reg) / track.ot); p = track.n + k + 1; left = track.ot - (e - reg - k * track.ot); }
  const l = Math.max(0, Math.round(left));
  return { p, clock: `${Math.floor(l / 60)}:${String(l % 60).padStart(2, '0')}` };
}
