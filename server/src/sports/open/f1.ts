// Formula 1: Jolpica (Ergast-compatible results and standings) and OpenF1 (tyre stints). F1 livetiming is unreachable from the NAS and is not used.
import { OpenCtx, ShapeError, type Loaded } from './ctx';

export interface F1Result { pos: number; no?: string; code?: string; driver: string; team: string; grid?: number; laps?: number; status?: string; points: number; time?: string; fastestLap?: { rank?: number; time?: string } }
export interface F1Race { season: string; round: number; name: string; circuit?: string; date: string; results: F1Result[] }
export function shapeJolpicaRace(j: any): F1Race {
  const r = j?.MRData?.RaceTable?.Races?.[0];
  if (!r) throw new ShapeError('jolpica: no race');
  return {
    season: String(r.season), round: Number(r.round), name: r.raceName, circuit: r.Circuit?.circuitName, date: r.date,
    results: (r.Results ?? []).map((x: any): F1Result => ({
      pos: Number(x.position), no: x.number, code: x.Driver?.code, driver: `${x.Driver?.givenName ?? ''} ${x.Driver?.familyName ?? ''}`.trim(), team: x.Constructor?.name ?? '',
      grid: x.grid !== undefined ? Number(x.grid) : undefined, laps: x.laps !== undefined ? Number(x.laps) : undefined, status: x.status, points: Number(x.points ?? 0), time: x.Time?.time,
      ...(x.FastestLap ? { fastestLap: { rank: Number(x.FastestLap.rank), time: x.FastestLap.Time?.time } } : {}),
    })),
  };
}
export function f1Results(ctx: OpenCtx, season: string, round: string): Promise<Loaded<F1Race>> {
  return ctx.load('jolpica', `f1:res:${season}:${round}`, round === 'last' ? 'standings' : 'pastSeason', async () => shapeJolpicaRace(await ctx.json(`https://api.jolpi.ca/ergast/f1/${season}/${round}/results.json`)));
}

export interface F1Standing { pos: number; code?: string; driver: string; team: string; points: number; wins: number }
export function shapeJolpicaStandings(j: any): { season: string; round: number; drivers: F1Standing[] } {
  const l = j?.MRData?.StandingsTable?.StandingsLists?.[0];
  if (!l) throw new ShapeError('jolpica: no standings');
  return {
    season: String(l.season), round: Number(l.round),
    drivers: (l.DriverStandings ?? []).map((x: any): F1Standing => ({ pos: Number(x.position), code: x.Driver?.code, driver: `${x.Driver?.givenName ?? ''} ${x.Driver?.familyName ?? ''}`.trim(), team: x.Constructors?.[0]?.name ?? '', points: Number(x.points), wins: Number(x.wins) })),
  };
}
export function f1Standings(ctx: OpenCtx, season: string) {
  return ctx.load('jolpica', `f1:stand:${season}`, 'standings', async () => shapeJolpicaStandings(await ctx.json(`https://api.jolpi.ca/ergast/f1/${season}/driverStandings.json`)));
}

export interface Stint { driver: number; stint: number; compound: string; lapStart: number; lapEnd: number; ageAtStart: number }
/** pure: OpenF1 stints → per-driver tyre strategy */
export function shapeStints(rows: any[]): Array<{ driver: number; stints: Stint[] }> {
  if (!Array.isArray(rows)) throw new ShapeError('openf1: not a list');
  const by = new Map<number, Stint[]>();
  for (const r of rows) {
    if (typeof r?.driver_number !== 'number') continue;
    (by.get(r.driver_number) ?? by.set(r.driver_number, []).get(r.driver_number)!).push({ driver: r.driver_number, stint: r.stint_number, compound: String(r.compound ?? 'UNKNOWN'), lapStart: r.lap_start, lapEnd: r.lap_end, ageAtStart: r.tyre_age_at_start ?? 0 });
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([driver, stints]) => ({ driver, stints: stints.sort((a, b) => a.stint - b.stint) }));
}
export function f1Stints(ctx: OpenCtx, sessionKey: string) {
  return ctx.load('openf1', `f1:stints:${sessionKey}`, 'pastSeason', async () => shapeStints(await ctx.json(`https://api.openf1.org/v1/stints?session_key=${sessionKey}`)));
}
