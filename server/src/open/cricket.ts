// Cricsheet ball-by-ball data (ODC-By). The "recently added" zip is fetched once a day, reduced to match summaries and stored; the zip itself is not kept.
import { OpenCtx, ShapeError, type Loaded } from './ctx';
import { readZip } from './zip';

export interface CricketInnings { team: string; runs: number; wickets: number; balls: number; overs: string }
export interface CricketMatch { id: string; date: string; type: string; teams: string[]; venue?: string; event?: string; winner?: string; margin?: string; playerOfMatch?: string; innings: CricketInnings[] }

/** pure: one Cricsheet match JSON → summary. Legal deliveries are those without a wide or no-ball extra. */
export function summariseMatch(id: string, j: any): CricketMatch {
  const info = j?.info;
  if (!info || !Array.isArray(j.innings)) throw new ShapeError('cricsheet: no match');
  const innings: CricketInnings[] = j.innings.filter((i: any) => !i.super_over).map((i: any): CricketInnings => {
    let runs = 0, wk = 0, balls = 0;
    for (const o of i.overs ?? []) for (const d of o.deliveries ?? []) {
      runs += d.runs?.total ?? 0;
      wk += (d.wickets ?? []).length;
      if (!d.extras?.wides && !d.extras?.noballs) balls++;
    }
    return { team: i.team, runs, wickets: wk, balls, overs: `${Math.floor(balls / 6)}.${balls % 6}` };
  });
  const by = info.outcome?.by;
  return {
    id, date: info.dates?.[info.dates.length - 1] ?? '', type: info.match_type ?? '', teams: info.teams ?? [], venue: info.venue, event: info.event?.name, winner: info.outcome?.winner,
    margin: by ? (by.runs ? `${by.runs} runs` : by.wickets ? `${by.wickets} wickets` : undefined) : info.outcome?.result,
    playerOfMatch: info.player_of_match?.[0], innings,
  };
}
export const cricsheetUrl = 'https://cricsheet.org/downloads/recently_added_2_json.zip';
export function parseCricsheetZip(buf: Buffer, limit = 40): CricketMatch[] {
  return readZip(buf, (n) => /^\d+\.json$/.test(n), limit).map((e) => summariseMatch(e.name.replace('.json', ''), JSON.parse(e.data.toString('utf8')))).sort((a, b) => b.date.localeCompare(a.date));
}
export function cricketRecent(ctx: OpenCtx): Promise<Loaded<CricketMatch[]>> {
  return ctx.load('cricsheet', 'cricsheet:recent', 'sourceFile', async () => parseCricsheetZip(await ctx.buffer(cricsheetUrl)));
}
