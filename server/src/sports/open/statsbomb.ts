// StatsBomb open data (static GitHub files): the competition list and a competition-season's matches. Historical only; never live.
import { OpenCtx, ShapeError, type Loaded } from './ctx';
const RAW = 'https://raw.githubusercontent.com/statsbomb/open-data/master/data';
export interface SbCompetition { competitionId: number; seasonId: number; name: string; season: string; country?: string; gender?: string }
export function shapeCompetitions(j: any): SbCompetition[] {
  if (!Array.isArray(j) || (j.length && typeof j[0]?.competition_id !== 'number')) throw new ShapeError('statsbomb: competitions');
  return j.map((c: any) => ({ competitionId: c.competition_id, seasonId: c.season_id, name: c.competition_name, season: c.season_name, country: c.country_name, gender: c.competition_gender }));
}
export const statsbombCompetitions = (ctx: OpenCtx): Promise<Loaded<SbCompetition[]>> => ctx.load('statsbomb', 'sb:competitions', 'pastSeason', async () => shapeCompetitions(await ctx.json(`${RAW}/competitions.json`)));

export interface SbMatch { id: number; date: string; home: string; away: string; homeScore?: number; awayScore?: number; stage?: string; stadium?: string }
export function shapeMatches(j: any): SbMatch[] {
  if (!Array.isArray(j)) throw new ShapeError('statsbomb: matches');
  return j.map((m: any): SbMatch => ({ id: m.match_id, date: m.match_date, home: m.home_team?.home_team_name, away: m.away_team?.away_team_name, homeScore: m.home_score, awayScore: m.away_score, stage: m.competition_stage?.name, stadium: m.stadium?.name }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
export const statsbombMatches = (ctx: OpenCtx, comp: string, season: string): Promise<Loaded<SbMatch[]>> =>
  ctx.load('statsbomb', `sb:matches:${comp}:${season}`, 'pastSeason', async () => shapeMatches(await ctx.json(`${RAW}/matches/${comp}/${season}.json`)));
