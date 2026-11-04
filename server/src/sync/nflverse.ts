// nflverse schedules and results (CC BY 4.0), synced nightly into SQLite (node:sqlite, no native addon) and queried locally. One download of
// games.csv (about 1.5 MB), never per request. A failed sync leaves the previous table in place (the module then reports stale, not empty).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { numOrU, parseCsv } from '../open/csv';
import { OpenCtx, OpenUnavailable, ShapeError } from '../open/ctx';
import { isEnabled, type HealthBook } from '../source-health';

export const NFLVERSE_GAMES = 'https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv';
export interface NflGame { id: string; season: number; type: string; week: number; date: string; away: string; home: string; awayScore: number | null; homeScore: number | null; roof?: string; surface?: string; tempF?: number; windMph?: number; spread?: number; total?: number; stadium?: string }

export class NflverseStore {
  private db: DatabaseSync;
  constructor(path: string, private now: () => number = Date.now) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, season INTEGER, type TEXT, week INTEGER, date TEXT, away TEXT, home TEXT, away_score INTEGER, home_score INTEGER, roof TEXT, surface TEXT, temp INTEGER, wind INTEGER, spread REAL, total REAL, stadium TEXT);
      CREATE INDEX IF NOT EXISTS games_season ON games (season, week);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);
  }
  /** replace the table in one transaction */
  replace(rows: NflGame[]): void {
    const ins = this.db.prepare('INSERT OR REPLACE INTO games VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM games');
      for (const g of rows) ins.run(g.id, g.season, g.type, g.week, g.date, g.away, g.home, g.awayScore, g.homeScore, g.roof ?? null, g.surface ?? null, g.tempF ?? null, g.windMph ?? null, g.spread ?? null, g.total ?? null, g.stadium ?? null);
      this.db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run('syncedAt', String(this.now()));
      this.db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run('rows', String(rows.length));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  meta(): { syncedAt?: number; rows: number } {
    const get = (k: string) => (this.db.prepare('SELECT v FROM meta WHERE k=?').get(k) as { v: string } | undefined)?.v;
    return { syncedAt: get('syncedAt') ? Number(get('syncedAt')) : undefined, rows: Number(get('rows') ?? 0) };
  }
  games(q: { season: number; team?: string; week?: number }): NflGame[] {
    const where = ['season=?']; const args: Array<string | number> = [q.season];
    if (q.team) { where.push('(away=? OR home=?)'); args.push(q.team, q.team); }
    if (q.week) { where.push('week=?'); args.push(q.week); }
    const rows = this.db.prepare(`SELECT * FROM games WHERE ${where.join(' AND ')} ORDER BY date, id LIMIT 400`).all(...args) as Array<Record<string, any>>;
    return rows.map((r) => ({ id: r.id, season: r.season, type: r.type, week: r.week, date: r.date, away: r.away, home: r.home, awayScore: r.away_score, homeScore: r.home_score, roof: r.roof ?? undefined, surface: r.surface ?? undefined, tempF: r.temp ?? undefined, windMph: r.wind ?? undefined, spread: r.spread ?? undefined, total: r.total ?? undefined, stadium: r.stadium ?? undefined }));
  }
  close(): void { this.db.close(); }
}

/** pure: games.csv → rows. Scores stay null until a game is played. */
export function parseNflGames(csv: string): NflGame[] {
  const rows = parseCsv(csv);
  if (!rows.length || !('game_id' in rows[0]!) || !('away_team' in rows[0]!)) throw new ShapeError('nflverse: columns changed');
  return rows.map((r): NflGame => ({
    id: r.game_id!, season: Number(r.season), type: r.game_type!, week: Number(r.week), date: r.gameday!, away: r.away_team!, home: r.home_team!,
    awayScore: numOrU(r.away_score) ?? null, homeScore: numOrU(r.home_score) ?? null, roof: r.roof || undefined, surface: r.surface || undefined,
    tempF: numOrU(r.temp), windMph: numOrU(r.wind), spread: numOrU(r.spread_line), total: numOrU(r.total_line), stadium: r.stadium || undefined,
  }));
}

/** download and store. Returns the number of rows, or throws (the old table stays). Health is recorded either way. */
export async function syncNflverse(ctx: OpenCtx, store: NflverseStore, health?: HealthBook): Promise<number> {
  if (!isEnabled('nflverse')) throw new OpenUnavailable('nflverse', 'switched off');
  if (health && !health.mayFetch('nflverse')) throw new OpenUnavailable('nflverse', 'hidden or backing off');
  try {
    const rows = parseNflGames(await ctx.text(NFLVERSE_GAMES, 60_000));
    if (rows.length < 100) throw new ShapeError('nflverse: too few rows');
    store.replace(rows);
    health?.success('nflverse');
    return rows.length;
  } catch (e) { health?.failure('nflverse', e, (e as Error)?.name === 'ShapeError'); throw e; }
}
