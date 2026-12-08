// Elo ratings from the study's parameter files (ratings as of the last game in the study data). Verdicts (models-report section 6):
//   soccer top-5: calibrated pregame fallback, ship with caveat      MLB: rank / trend, small skill, ship with caveat
//   NBA, NFL: measurably worse than the closing line -> rating and RANK only, never shown as a win percentage where a line exists
//   NHL: no skill over a coin -> NOT shipped
import { ELO } from './index';
import { eloSoccer1x2 } from '../../../../shared/models';

export type EloLeague = 'nba' | 'nfl' | 'mlb' | 'nhl' | 'soccer';
export interface EloRow { team: string; rating: number; rank: number }
export interface EloTable {
  league: string;
  /** false: the study found no skill, nothing is shown */
  shipped: boolean;
  /** "rank" = rating and rank only; "pregame" = may also be turned into a pregame chance */
  use: 'rank' | 'pregame' | 'none';
  est: true;
  method: string;
  caveat: string;
  /** the last game in the study data, "2026-11-02" where the file says so */
  asOf?: string;
  ratings: EloRow[];
}

const KEY: Record<string, EloLeague> = { nba: 'nba', nfl: 'nfl', mlb: 'mlb', nhl: 'nhl', 'eng.1': 'soccer', 'esp.1': 'soccer', 'ger.1': 'soccer', 'ita.1': 'soccer', 'fra.1': 'soccer' };

export function eloTable(league: string): EloTable {
  const k = KEY[league];
  const base = { league, est: true as const, ratings: [] as EloRow[] };
  if (!k) return { ...base, shipped: false, use: 'none', method: '', caveat: 'No validated Elo for this league.' };
  if (k === 'nhl') return { ...base, shipped: false, use: 'none', method: 'Elo', caveat: 'Not shown: in testing NHL Elo was no better than a coin flip.' };
  const p = ELO[k] as { K: number; hfa: number; ratings: Record<string, number>; as_of?: string };
  // soccer: one file for five leagues; a league's table is its clubs from the latest season in the file
  const cur = k === 'soccer' ? Math.max(...Object.values(SOCCER_ELO.seasons)) : 0;
  const mine = k === 'soccer' ? Object.entries(p.ratings).filter(([t]) => SOCCER_ELO.league_of[t] === league && SOCCER_ELO.seasons[t] === cur) : Object.entries(p.ratings);
  const ratings = mine.sort((a, b) => b[1] - a[1]).map(([team, rating], i) => ({ team, rating: Math.round(rating), rank: i + 1 }));
  const use = k === 'soccer' || k === 'mlb' ? 'pregame' : 'rank';
  return {
    league, shipped: true, use, est: true, ratings,
    method: `Elo rating (K ${p.K}, home edge ${p.hfa}), fitted on past results`,
    caveat: use === 'pregame' ? 'An estimate from results only: injuries, lineups and the betting line are not in it.' : 'Rating and rank only: in testing the betting line beat it, so it is not turned into a win percentage.',
    ...(p.as_of ? { asOf: p.as_of } : {}),
  };
}

// ---------- soccer, top 5 leagues (rebuilt in the sports audit, Dec 2026) ----------
// From ESPN results Aug 2016 to 7 Dec 2026 (19,655 league games). K 8 with a goal-difference multiplier, home edge 50, 10% pull to the mean
// each July, a promoted club starts at 1350. Chosen on 2023-07..2024-06, then checked on the 4,160 games since 1 Jul 2024: Brier 0.589
// (three outcomes) against 0.650 for the long-run home / draw / away rates, log loss 0.988, 52% of results called. Home-win calibration
// in the test (predicted -> actual): 15%->15%, 30%->33%, 49%->47%, 69%->70%, 84%->83%. The old file stopped at the 2024-25 season and used
// football-data.co.uk names, so promoted clubs had no estimate; this one is keyed by ESPN's names and replays newer results on top.
export interface SoccerResult { id: string; date: string; home: string; away: string; hs: number; as: number }
export const SOCCER_ELO_LEAGUES = ['eng.1', 'esp.1', 'ger.1', 'ita.1', 'fra.1'] as const;
type SoccerParams = { K: number; hfa: number; regress: number; newcomer: number; scale: number; cut: number; as_of: string; backtest: { n: number; brier: number; brier_base_rate: number; test_from: string }; ratings: Record<string, number>; seasons: Record<string, number>; league_of: Record<string, string> };
export const SOCCER_ELO = ELO.soccer as unknown as SoccerParams;
/** the season a date belongs to (a season starts on 1 July) */
export const soccerSeason = (date: string): number => Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) >= 7 ? 0 : 1);

/** replay results onto a rating table (each game once, in date order). Exported so the test can replay the back-test window with the same code. */
export function soccerReplay(start: { ratings: Record<string, number>; seasons: Record<string, number> }, games: SoccerResult[], after = ''): Map<string, number> {
  const p = SOCCER_ELO;
  const r = new Map(Object.entries(start.ratings));
  const last = new Map(Object.entries(start.seasons));
  const seen = new Set<string>();
  for (const g of [...games].sort((a, b) => a.date.localeCompare(b.date))) {
    if (g.date <= after || seen.has(g.id) || !Number.isFinite(g.hs) || !Number.isFinite(g.as)) continue;
    seen.add(g.id);
    const s = soccerSeason(g.date);
    for (const t of [g.home, g.away]) {
      const v = r.get(t);
      if (v === undefined) r.set(t, p.newcomer);
      else if (last.get(t) !== s) r.set(t, 1500 + (1 - p.regress) * (v - 1500));
      last.set(t, s);
    }
    const rh = r.get(g.home)!, ra = r.get(g.away)!;
    const e = 1 / (1 + 10 ** (-(rh + p.hfa - ra) / 400));
    const o = g.hs > g.as ? 1 : g.hs < g.as ? 0 : 0.5;
    const gd = Math.abs(g.hs - g.as);
    const k = p.K * (gd > 0 ? Math.log(gd + 1) + 1 : 1);
    r.set(g.home, rh + k * (o - e));
    r.set(g.away, ra - k * (o - e));
  }
  return r;
}
/** the file's ratings with results newer than it replayed on top */
export const soccerRatings = (recent: SoccerResult[] = []): Map<string, number> => soccerReplay(SOCCER_ELO, recent, SOCCER_ELO.as_of);

/** pregame home / draw / away for a fixture between two clubs the file knows (exact ESPN names: a club never seen is not guessed) */
export function eloSoccerPregame(home: string, away: string, recent: SoccerResult[] = []): { home: number; draw: number; away: number; est: true; method: string; n: string } | undefined {
  const r = soccerRatings(recent);
  const rh = r.get(home), ra = r.get(away);
  if (rh === undefined || ra === undefined) return undefined;
  const p = SOCCER_ELO;
  const [h, d, a] = eloSoccer1x2(rh + p.hfa - ra, p.scale, p.cut);
  return { home: h, draw: d, away: a, est: true, method: `Elo estimate from past results (K ${p.K}, home edge ${p.hfa})`, n: `Checked on ${p.backtest.n.toLocaleString('en-US')} top-5 league matches since ${p.backtest.test_from.slice(0, 4)}: Brier ${p.backtest.brier.toFixed(3)} vs ${p.backtest.brier_base_rate.toFixed(3)} for the usual home / draw / away rates` };
}

/** pure: an ESPN soccer scoreboard -> its finished games */
export function soccerResultsFrom(j: { events?: unknown[] }): SoccerResult[] {
  return rugbyResultsFrom(j).map(({ neutral: _n, ...g }) => g);
}

// ---------- rugby union (sports audit, Dec 2026) ----------
// Club rugby (Premiership, URC, Champions Cup, Super Rugby) from ESPN results 2018 to 6 Dec 2026, 3,621 games. K, home edge and a 0.94 shrink
// toward 50% were chosen on 2022-07..2024-06 and then checked on the 870 games since 1 Jul 2024: Brier 0.187 against 0.218 for always
// guessing the home win rate (13% better), log loss 0.568, 72% of winners called. Test-window calibration (predicted -> actual home wins):
// 15%->25%, 30%->41%, 51%->58%, 71%->69%, 88%->85%; away favourites lose a little more often than it says. Internationals (Six Nations,
// World Cup) had only 30 test games and NRL beat the base rate by just 6% with overconfident top chances: neither is shown.
// The file's ratings stop at its as_of date; results after that (the current season, fetched daily) are replayed on top, so it keeps up.
import rugbyP from './params/elo_rugby_union.json';

export interface RugbyResult { id: string; date: string; home: string; away: string; hs: number; as: number; neutral?: boolean }
export const RUGBY_ELO_LEAGUES = ['267979', '270557', '271937', '242041'] as const;
export const RUGBY_ELO = rugbyP as { K: number; hfa: number; shrink: number; as_of: string; backtest: { n: number; brier: number; brier_base_rate: number; test_from: string }; ratings: Record<string, number> };

/** ratings after replaying `recent` results newer than the file (ordered by date, each game once) */
export function rugbyRatings(recent: RugbyResult[] = []): Map<string, number> {
  const p = RUGBY_ELO;
  const r = new Map(Object.entries(p.ratings));
  const seen = new Set<string>();
  for (const g of [...recent].sort((a, b) => a.date.localeCompare(b.date))) {
    if (g.date <= p.as_of || seen.has(g.id) || !Number.isFinite(g.hs) || !Number.isFinite(g.as)) continue;
    seen.add(g.id);
    const rh = r.get(g.home) ?? 1500, ra = r.get(g.away) ?? 1500;
    const e = 1 / (1 + 10 ** (-(rh + (g.neutral ? 0 : p.hfa) - ra) / 400));
    const o = g.hs > g.as ? 1 : g.hs < g.as ? 0 : 0.5;
    r.set(g.home, rh + p.K * (o - e));
    r.set(g.away, ra - p.K * (o - e));
  }
  return r;
}

/** pre-game home / away chance for a club rugby union match; undefined when either team has no rating (a team never seen is not guessed) */
export function eloRugbyPregame(home: string, away: string, neutral: boolean, recent: RugbyResult[] = []): { home: number; away: number; est: true; method: string; n: string } | undefined {
  const r = rugbyRatings(recent);
  const rh = r.get(home), ra = r.get(away);
  if (rh === undefined || ra === undefined) return undefined;
  const p = RUGBY_ELO;
  const raw = 1 / (1 + 10 ** (-(rh + (neutral ? 0 : p.hfa) - ra) / 400));
  const h = 0.5 + p.shrink * (raw - 0.5);
  return { home: h, away: 1 - h, est: true, method: `Elo estimate from past results (K ${p.K}, home edge ${p.hfa})`, n: `Checked on ${p.backtest.n} club matches since ${p.backtest.test_from.slice(0, 4)}: Brier ${p.backtest.brier} vs ${p.backtest.brier_base_rate} for the home-win rate` };
}

/** pure: an ESPN rugby scoreboard (a year of one league) -> its finished games */
export function rugbyResultsFrom(j: { events?: unknown[] }): RugbyResult[] {
  const out: RugbyResult[] = [];
  for (const e of (j.events ?? []) as { id?: string; date?: string; competitions?: { neutralSite?: boolean; status?: { type?: { state?: string } }; competitors?: { homeAway?: string; score?: string; team?: { displayName?: string } }[] }[] }[]) {
    const c = e.competitions?.[0];
    if (!c || c.status?.type?.state !== 'post' || !e.id || !e.date) continue;
    const h = c.competitors?.find((x) => x.homeAway === 'home'), a = c.competitors?.find((x) => x.homeAway === 'away');
    if (!h?.team?.displayName || !a?.team?.displayName) continue;
    out.push({ id: e.id, date: e.date, home: h.team.displayName, away: a.team.displayName, hs: Number(h.score), as: Number(a.score), neutral: !!c.neutralSite });
  }
  return out;
}
