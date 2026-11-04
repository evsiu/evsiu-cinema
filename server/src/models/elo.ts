// Elo ratings from the study's parameter files (ratings as of the last game in the study data). Verdicts (models-report section 6):
//   soccer top-5: calibrated pregame fallback, ship with caveat      MLB: rank / trend, small skill, ship with caveat
//   NBA, NFL: measurably worse than the closing line -> rating and RANK only, never shown as a win percentage where a line exists
//   NHL: no skill over a coin -> NOT shipped
import { ELO } from './index';
import { eloSoccer1x2, eloExpected } from '../../../shared/models';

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
  const ratings = Object.entries(p.ratings).sort((a, b) => b[1] - a[1]).map(([team, rating], i) => ({ team, rating: Math.round(rating), rank: i + 1 }));
  const use = k === 'soccer' || k === 'mlb' ? 'pregame' : 'rank';
  return {
    league, shipped: true, use, est: true, ratings,
    method: `Elo rating (K ${p.K}, home edge ${p.hfa}), fitted on past results`,
    caveat: use === 'pregame' ? 'An estimate from results only: injuries, lineups and the betting line are not in it.' : 'Rating and rank only: in testing the betting line beat it, so it is not turned into a win percentage.',
    ...(p.as_of ? { asOf: p.as_of } : {}),
  };
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\b(fc|afc|cf|sc|ac|as|ssc|the)\b/g, '').replace(/[^a-z0-9]+/g, '');
/** pregame home / draw / away from Elo for a soccer fixture, matching team names loosely against the file's names. Undefined when either team is unknown. */
export function eloSoccerPregame(home: string, away: string): { home: number; draw: number; away: number; est: true; method: string } | undefined {
  const r = ELO.soccer as { hfa: number; scale: number; cut: number; ratings: Record<string, number> };
  const index = new Map(Object.entries(r.ratings).map(([n, v]) => [norm(n), v]));
  const find = (n: string): number | undefined => {
    const k = norm(n);
    if (index.has(k)) return index.get(k);
    for (const [name, v] of index) if (name.length > 4 && (name.includes(k) || k.includes(name))) return v;
    return undefined;
  };
  const rh = find(home), ra = find(away);
  if (rh === undefined || ra === undefined) return undefined;
  const [h, d, a] = eloSoccer1x2(rh + r.hfa - ra, r.scale, r.cut);
  return { home: h, draw: d, away: a, est: true, method: 'Elo estimate from past results' };
}
/** pregame home win chance (two-way sports) from Elo; only MLB is allowed to use it */
export function eloMlbPregame(homeRating: number, awayRating: number): number {
  const p = ELO.mlb as { hfa: number };
  return eloExpected(homeRating + p.hfa - awayRating);
}
