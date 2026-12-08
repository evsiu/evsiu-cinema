// NHL api-web (api-web.nhle.com) player pages and MoneyPuck team expected goals. MoneyPuck publishes season CSVs once a day: one request, cached 12 h.
import { numOrU, parseCsv } from './csv';
import { OpenCtx, ShapeError, type Loaded } from './ctx';

export interface NhlPlayer { id: number; name: string; team?: string; position?: string; sweater?: number; season?: { goals: number; assists: number; points: number; gp: number; shots?: number; plusMinus?: number }; career?: { goals: number; assists: number; points: number; gp: number }; last5: Array<{ date: string; opp: string; g: number; a: number; p: number }> }

export function shapeNhlPlayer(j: any): NhlPlayer {
  if (!j?.playerId) throw new ShapeError('nhl: no player');
  const sub = j.featuredStats?.regularSeason?.subSeason, car = j.careerTotals?.regularSeason;
  return {
    id: j.playerId, name: `${j.firstName?.default ?? ''} ${j.lastName?.default ?? ''}`.trim(), team: j.currentTeamAbbrev, position: j.position, sweater: j.sweaterNumber,
    ...(sub ? { season: { goals: sub.goals ?? 0, assists: sub.assists ?? 0, points: sub.points ?? 0, gp: sub.gamesPlayed ?? 0, shots: sub.shots, plusMinus: sub.plusMinus } } : {}),
    ...(car ? { career: { goals: car.goals ?? 0, assists: car.assists ?? 0, points: car.points ?? 0, gp: car.gamesPlayed ?? 0 } } : {}),
    last5: (j.last5Games ?? []).map((g: any) => ({ date: g.gameDate, opp: g.opponentAbbrev, g: g.goals ?? 0, a: g.assists ?? 0, p: g.points ?? 0 })),
  };
}
export function nhlPlayer(ctx: OpenCtx, id: string): Promise<Loaded<NhlPlayer>> {
  return ctx.load('nhl', `nhl:player:${id}`, 'player', async () => shapeNhlPlayer(await ctx.json(`https://api-web.nhle.com/v1/player/${id}/landing`)));
}

export interface TeamXg { team: string; gp: number; xGF: number; xGA: number; xGPct: number; GF: number; GA: number }
export interface TeamXgTable { season: number; est: true; method: string; teams: TeamXg[] }
/** pure: MoneyPuck teams.csv (all situations) → table sorted by expected-goals share */
export function parseMoneyPuckTeams(csv: string, season: number): TeamXgTable {
  const rows = parseCsv(csv).filter((r) => r.situation === 'all');
  if (!rows.length || !('xGoalsPercentage' in rows[0]!)) throw new ShapeError('moneypuck: columns changed');
  const teams = rows.map((r) => ({ team: r.team!, gp: numOrU(r.games_played) ?? 0, xGF: numOrU(r.xGoalsFor) ?? 0, xGA: numOrU(r.xGoalsAgainst) ?? 0, xGPct: numOrU(r.xGoalsPercentage) ?? 0, GF: numOrU(r.goalsFor) ?? 0, GA: numOrU(r.goalsAgainst) ?? 0 }))
    .sort((a, b) => b.xGPct - a.xGPct);
  return { season, est: true, method: 'Expected goals from MoneyPuck\'s shot-quality model (all situations), not a measured count', teams };
}
export const moneyPuckUrl = (season: number): string => `https://moneypuck.com/moneypuck/playerData/seasonSummary/${season}/regular/teams.csv`;
/** MoneyPuck names a season by its start year */
export function nhlXg(ctx: OpenCtx, season: number): Promise<Loaded<TeamXgTable>> {
  return ctx.load('moneypuck', `mp:teams:${season}`, 'sourceFile', async () => parseMoneyPuckTeams(await ctx.text(moneyPuckUrl(season)), season));
}
