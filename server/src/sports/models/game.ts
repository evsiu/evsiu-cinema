// Game-level model assembly: reads the ESPN summary the game page already fetched and returns the estimates the profile may see. Called by the
// game route ONLY for adult profiles with the win-probability toggle on (gateMarket then strips it for anyone else). Every figure carries est:true,
// its method and the size of the sample it was checked on; nothing is a measured fact.
//   NFL has no model here on purpose: the study found our own NFL model mis-calibrated in the tails, so the page shows ESPN's series, labelled ESPN's.
import type { GameDetail, League } from '../../../../shared/sports';
import type { GameModels, ModelBadge } from '../../../../shared/sports-data';
import { eventsFromScores, notableRuns, recentChances, scoringRuns } from '../../../../shared/momentum';
import { showPct } from '../../../../shared/models';
import { runningMax, secondsLeftInPeriod } from '../espn-data';
import { baseSituation, soccerShotsWithText } from '../espn-modules';
import { eloRugbyPregame, eloSoccerPregame, RUGBY_ELO_LEAGUES, SOCCER_ELO_LEAGUES, type RugbyResult, type SoccerResult } from './elo';
import { wpMlb, wpNba, wpNhl, wpSoccer, xgSoccer } from './index';
import { arr, type J } from '../json-read';

const badge = (label: string, method: string, n: string): ModelBadge => ({ est: true, label, method, n, informational: true });
const clampPct = (p: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, p));

export interface ModelOpts {
  /** the profile also turned the Odds switch on: the pregame spread / line may then be used as an input (it is odds data) */
  useLine: boolean;
  /** pregame spread from the home view and the fair pregame home win chance, already parsed from the feed (server/src/sports/odds.ts); only read when useLine */
  homeSpread?: number;
  pregameHome?: number;
  /** club rugby results newer than the Elo file (the route fetches the season's results only for a rugby game not started) */
  rugbyRecent?: RugbyResult[];
  /** top-5 league soccer results newer than the soccer Elo file (fetched only for a soccer game not started) */
  soccerRecent?: SoccerResult[];
}

/** ESPN soccer pitch (0..100, x towards the goal that team attacks) → StatsBomb 120 x 80, the frame the xG model was fitted in. Checked on 1,393 located ESPN shots (tests/fixtures/models/espn_soccer_shots.json). */
export const espnToStatsBomb = (x: number, y: number): { x: number; y: number } => ({ x: x * 1.2, y: y * 0.8 });
/** body part and situation from the commentary text (ESPN gives no structured field for them) */
export function shotFlags(text: string): { head: boolean; penalty: boolean; freeKick: boolean; corner: boolean; counter: boolean } {
  const t = text.toLowerCase();
  return { head: /header|headed/.test(t), penalty: /penalty/.test(t) && !/foul|won a penalty|conceded/.test(t), freeKick: /free kick/.test(t), corner: /following a corner|from a corner|after a corner/.test(t), counter: /counter/.test(t) };
}

function status(j: J): J {
  return j.header?.competitions?.[0]?.status ?? {};
}
function scores(d: GameDetail): { away: number; home: number } | undefined {
  const s = d.game.sides;
  if (!s) return undefined;
  const a = Number(s[0].score), h = Number(s[1].score);
  return Number.isFinite(a) && Number.isFinite(h) ? { away: a, home: h } : undefined;
}

function nbaModel(j: J, o: ModelOpts): GameModels['winProb'] | undefined {
  const plays = arr(j.plays);
  const last = plays[plays.length - 1];
  if (!last) return undefined;
  const rm = runningMax(plays)[plays.length - 1]!;
  const period = Number(last.period?.number);
  const secs = secondsLeftInPeriod('basketball', String(last.clock?.displayValue ?? ''), period);
  if (!Number.isFinite(period) || secs === undefined) return undefined;
  const tMin = period <= 4 ? ((4 - period) * 720 + secs) / 60 : Math.min(5, secs / 60);
  const spread = o.useLine ? o.homeSpread : undefined;
  const p = wpNba(rm.home - rm.away, tMin, spread);
  const withSpread = spread !== undefined;
  return {
    ...badge(withSpread ? 'Win probability (est.) - score, time and pregame spread' : 'Win probability (est.) - score and time only', withSpread ? 'Normal model of the remaining margin, with the pregame spread' : 'Normal model of the remaining margin, score and time only', 'Checked on 620 games, 2026'),
    home: p, away: 1 - p, variant: withSpread ? 'spread' : 'lead-only',
  };
}

function nhlModel(j: J, o: ModelOpts): GameModels['winProb'] | undefined {
  const plays = arr(j.plays);
  const last = plays[plays.length - 1];
  if (!last) return undefined;
  const period = Number(last.period?.number);
  if (!Number.isFinite(period) || period > 3) return undefined; // hidden in OT and shootouts
  const secs = secondsLeftInPeriod('hockey', String(last.clock?.displayValue ?? ''), period);
  if (secs === undefined) return undefined;
  const rm = runningMax(plays)[plays.length - 1]!;
  const minLeft = (3 - period) * 20 + secs / 60;
  const pre = o.useLine && o.pregameHome !== undefined ? clampPct(o.pregameHome, 0.05, 0.95) : undefined;
  const p = clampPct(wpNhl(rm.home - rm.away, minLeft, pre), 0.05, 0.95);
  return {
    ...badge('Win probability (est.)', pre !== undefined ? 'Poisson goals model, pregame line and score' : 'Poisson goals model, score and time', 'Checked on 578 games, 2025-26; limited to 5%-95%'),
    home: p, away: 1 - p, variant: pre !== undefined ? 'pregame' : 'lead-only',
  };
}

/** "Top 7th" → { inning: 7, top: true }; between half-innings ("Mid 7th", "End 7th") the next half is returned with empty bases */
export function parseInning(text: string): { inning: number; top: boolean; between: boolean } | undefined {
  const m = /^(top|bot|bottom|mid|middle|end)\s+(?:of\s+the\s+)?(\d+)/i.exec(text.trim());
  if (!m) return undefined;
  const k = m[1]!.toLowerCase(), n = Number(m[2]);
  if (k === 'top') return { inning: n, top: true, between: false };
  if (k === 'bot' || k === 'bottom') return { inning: n, top: false, between: false };
  if (k === 'mid' || k === 'middle') return { inning: n, top: false, between: true };
  return { inning: n + 1, top: true, between: true };
}
function mlbModel(j: J, d: GameDetail): GameModels['winProb'] | undefined {
  const st = status(j);
  const inn = parseInning(String(st.type?.shortDetail ?? st.type?.detail ?? ''));
  const sc = scores(d);
  if (!inn || !sc) return undefined;
  let outs = 0, mask = 0;
  if (!inn.between) {
    const b = baseSituation(j.situation);
    if (!b) return undefined;
    outs = b.outs;
    mask = (b.bases[0] ? 1 : 0) | (b.bases[1] ? 2 : 0) | (b.bases[2] ? 4 : 0);
  }
  // extra innings (since 2020): the half starts with the ghost runner on second
  if (inn.inning >= 10 && outs === 0 && mask === 0) mask = 2;
  const p = wpMlb(inn.inning, inn.top, outs, mask, sc.home - sc.away);
  return { ...badge('Win probability (est.) - score, inning, outs, runners', 'Logistic model of run difference, base-out state and innings left', 'Checked on 398 games, 2025'), home: p, away: 1 - p, variant: inn.inning > 9 ? 'extra-innings' : 'regulation' };
}

export function soccerMinute(display: string): number | undefined {
  const m = /^(\d+)'?(?:\s*\+\s*(\d+))?/.exec(display.trim());
  return m ? Number(m[1]) + Number(m[2] ?? 0) : undefined;
}
function soccerModel(j: J, d: GameDetail): GameModels['winProb'] | undefined {
  const st = status(j);
  const sc = scores(d);
  const period = Number(st.period);
  if (!sc || !(period >= 1 && period <= 2)) return undefined; // regulation only
  const minute = soccerMinute(String(st.displayClock ?? ''));
  if (minute === undefined) return undefined;
  // the model's minute is on the 0..99 clock; added time counts on from the end of its half
  const [h, dr, a] = wpSoccer(minute, sc.home - sc.away);
  return { ...badge('Win chances (est.) - from score and minute, league-average scoring', 'Poisson goals model from score and minute; no team strength', 'Checked on 119 matches (Premier League 2015-16, World Cup 2022)'), home: h, away: a, draw: dr, variant: 'in-play' };
}

function soccerXg(j: J, d: GameDetail): { models: Pick<GameModels, 'xg' | 'recentChances'> } | undefined {
  const sides = d.game.sides;
  if (!sides) return undefined;
  const names = new Map<string, 'away' | 'home'>([[sides[0].name, 'away'], [sides[1].name, 'home']]);
  const shots = soccerShotsWithText(arr(j.commentary), names);
  if (shots.length < 5) return undefined;
  let home = 0, away = 0;
  const per: { minute: number; home: boolean; xg: number }[] = [];
  for (const s of shots) {
    if (s.result === 'block') continue; // the study's model is for unblocked attempts
    const pos = espnToStatsBomb(s.x, s.y);
    const x = xgSoccer({ ...pos, ...shotFlags(s.text) });
    if (s.side === 'home') home += x; else away += x;
    per.push({ minute: s.minute, home: s.side === 'home', xg: x });
  }
  const xg = { ...badge('xG (est.) - shot position, body part and situation', 'Logistic model of distance, angle, header, free kick, corner and counter', 'Fitted on 8,288 StatsBomb shots; coordinates mapped from ESPN and checked on 1,393 shots (AUC 0.76)'), home, away, shots: per.length };
  const lastMin = Math.max(...per.map((p) => p.minute));
  return { models: { xg, recentChances: { ...badge('Recent chances (est.), last 15 min, descriptive, not a forecast', 'Time-decayed xG difference over the last 15 minutes', 'Descriptive index; weak signal in testing'), value: recentChances(per, lastMin) } } };
}

/** basketball scoring runs: exact arithmetic on the running-maximum score (not a model; no est.) */
function basketballRuns(j: J): GameModels['runs'] | undefined {
  const plays = arr(j.plays).filter((p) => p.awayScore != null && p.homeScore != null);
  if (plays.length < 10) return undefined;
  const rm = runningMax(plays);
  const ev = eventsFromScores(rm.map((r) => [r.home, r.away] as [number, number]));
  const runs = notableRuns(scoringRuns(ev), 8);
  if (!runs.length) return undefined;
  const label = (i: number) => `${plays[i]!.period?.displayValue ?? ''} ${plays[i]!.clock?.displayValue ?? ''}`.trim();
  return { method: 'Unanswered scoring from the play-by-play (exact; ESPN score glitches are smoothed by a running maximum)', runs: runs.map((r) => ({ team: r.team, pts: r.pts, start: label(r.start), end: label(r.end) })) };
}

/** soccer pregame (no line needed): an Elo estimate from past results, only for games not started */
function soccerPregame(d: GameDetail, o: ModelOpts): GameModels['winProb'] | undefined {
  const s = d.game.sides;
  if (!s) return undefined;
  const e = eloSoccerPregame(s[1].name, s[0].name, o.soccerRecent);
  if (!e) return undefined;
  return { ...badge('Win chances (est.) - Elo estimate from past results', e.method, e.n), home: e.home, away: e.away, draw: e.draw, variant: 'elo' };
}

const RUGBY_CLUB = new Set<string>(RUGBY_ELO_LEAGUES);
/** the five leagues the soccer Elo was fitted and tested on (clubs from different leagues never meet in its data, so cup games get none) */
const SOCCER_DOMESTIC = new Set<string>(SOCCER_ELO_LEAGUES);
/** club rugby union pregame: Elo replayed up to the latest result, only for games not started (see models/elo.ts for the back-test) */
function rugbyPregame(d: GameDetail, o: ModelOpts): GameModels['winProb'] | undefined {
  const s = d.game.sides;
  if (!s) return undefined;
  const e = eloRugbyPregame(s[1].name, s[0].name, false, o.rugbyRecent);
  if (!e) return undefined;
  return { ...badge('Win chances (est.) - Elo estimate from past results', e.method, e.n), home: e.home, away: e.away, variant: 'elo' };
}

/** the estimates for one game, or undefined when there is none to show */
export function gameModels(league: League, j: J, d: GameDetail, o: ModelOpts): GameModels | undefined {
  const out: GameModels = {};
  const state = d.game.state;
  if (state === 'in') {
    const wp = league.id === 'nba' ? nbaModel(j, o) : league.id === 'nhl' ? nhlModel(j, o) : league.id === 'mlb' ? mlbModel(j, d) : league.sport === 'soccer' ? soccerModel(j, d) : undefined;
    if (wp) out.winProb = wp;
  } else if (state === 'pre' && SOCCER_DOMESTIC.has(league.id)) {
    const wp = soccerPregame(d, o);
    if (wp) out.winProb = wp;
  } else if (state === 'pre' && league.sport === 'rugby' && RUGBY_CLUB.has(league.id)) {
    const wp = rugbyPregame(d, o);
    if (wp) out.winProb = wp;
  }
  if (state !== 'pre') {
    if (league.sport === 'soccer') Object.assign(out, soccerXg(j, d)?.models);
    if (league.id === 'nba') {
      const runs = basketballRuns(j);
      if (runs) out.runs = runs;
    }
  }
  return out.winProb || out.xg || out.runs || out.recentChances ? out : undefined;
}
export { showPct };
