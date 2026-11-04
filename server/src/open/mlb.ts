// MLB Stats API (statsapi.mlb.com) player lines and Baseball Savant expected statistics. Savant's terms are non-commercial and it rate-limits
// bulk crawls, so this reads ONE leaderboard file per season and type (cached 24 h on disk) and answers per player from it: never a crawl.
import { numOrU, parseCsv } from './csv';
import { OpenCtx, ShapeError, type Loaded } from './ctx';

export interface MlbLine { season: string; group: 'hitting' | 'pitching'; kind: 'season' | 'career'; stat: Record<string, string | number> }
export interface MlbPlayer { id: number; name: string; position?: string; team?: string; bats?: string; throws?: string; birthDate?: string; lines: MlbLine[] }

/** pure: statsapi people payload → one player. OPS is the API's own figure (OBP + SLG, each rounded to 3 places, as MLB prints it). */
export function shapeMlbPlayer(j: any): MlbPlayer {
  const p = j?.people?.[0];
  if (!p?.id) throw new ShapeError('mlb: no player');
  const lines: MlbLine[] = [];
  for (const s of p.stats ?? []) {
    const kind = s.type?.displayName === 'career' ? 'career' : 'season';
    const group = s.group?.displayName === 'pitching' ? 'pitching' : 'hitting';
    const sp = s.splits?.[s.splits.length - 1];
    if (sp?.stat) lines.push({ season: String(sp.season ?? ''), group, kind, stat: sp.stat });
  }
  return { id: p.id, name: p.fullName, position: p.primaryPosition?.abbreviation, team: p.currentTeam?.name, bats: p.batSide?.code, throws: p.pitchHand?.code, birthDate: p.birthDate, lines };
}

export const mlbPlayerUrl = (id: string, season: number): string =>
  `https://statsapi.mlb.com/api/v1/people/${id}?hydrate=${encodeURIComponent(`stats(group=[hitting,pitching],type=[season,career],season=${season})`)}`;

export function mlbPlayer(ctx: OpenCtx, id: string, season: number): Promise<Loaded<MlbPlayer>> {
  return ctx.load('mlb', `mlb:player:${id}:${season}`, 'player', async () => shapeMlbPlayer(await ctx.json(mlbPlayerUrl(id, season))));
}

export interface SavantRow { playerId: string; name: string; year: number; pa?: number; ba?: number; estBa?: number; slg?: number; estSlg?: number; woba?: number; estWoba?: number; /** est. minus actual: positive = unlucky */ wobaGap?: number }
export interface SavantExpected extends SavantRow { est: true; method: string }

/** pure: the expected-statistics leaderboard → rows by player id */
export function parseSavantExpected(csv: string): Map<string, SavantRow> {
  const rows = parseCsv(csv);
  if (rows.length && !('player_id' in rows[0]!)) throw new ShapeError('savant: columns changed');
  const m = new Map<string, SavantRow>();
  for (const r of rows) {
    m.set(r.player_id!, {
      playerId: r.player_id!, name: r['last_name, first_name'] ?? '', year: Number(r.year), pa: numOrU(r.pa), ba: numOrU(r.ba), estBa: numOrU(r.est_ba), slg: numOrU(r.slg), estSlg: numOrU(r.est_slg),
      woba: numOrU(r.woba), estWoba: numOrU(r.est_woba), wobaGap: numOrU(r.est_woba_minus_woba_diff),
    });
  }
  return m;
}
export const savantUrl = (type: 'batter' | 'pitcher', year: number): string => `https://baseballsavant.mlb.com/leaderboard/expected_statistics?type=${type}&year=${year}&position=&team=&min=q&csv=true`;

export async function statcast(ctx: OpenCtx, id: string, year: number, type: 'batter' | 'pitcher'): Promise<Loaded<SavantExpected | null>> {
  // the file is stored once per season and type (as a plain object); the player is picked out of it
  const file = await ctx.load('savant', `savant:${type}:${year}`, 'statcast', async () => Object.fromEntries(parseSavantExpected(await ctx.text(savantUrl(type, year)))));
  const row = (file.value as Record<string, SavantRow>)[id];
  return { value: row ? { ...row, est: true, method: 'Expected statistics from Baseball Savant: quality of contact and launch angle, not results' } : null, stale: file.stale, at: file.at };
}
