// /api/sports/open?kind=...: the free open-data modules behind one validated entry point. Adult profiles only (the route checks); every answer names
// its source and credit line, says when it is the stored copy (stale), and a module that is off or hidden answers `available:false` so the page leaves the panel out.
import { HttpError } from '../../errors';
import { NflverseStore } from '../sync/nflverse';
import { cricketRecent } from './cricket';
import { cricketLive } from './cricket-live';
import { mmaCard } from './mma';
import { gamesById, olympicsMedals, olympicsSchedule } from './olympics';
import { OpenCtx, OpenUnavailable, answer, type OpenAnswer } from './ctx';
import { f1Results, f1Standings, f1Stints } from './f1';
import { mlbPlayer, statcast } from './mlb';
import { nhlPlayer, nhlXg } from './nhl';
import { statsbombCompetitions, statsbombMatches } from './statsbomb';
import { SOURCES } from '../source-health';

export const OPEN_KINDS = ['mlb-player', 'statcast', 'nhl-player', 'nhl-xg', 'f1-results', 'f1-standings', 'f1-stints', 'cricket-recent', 'cricket-live', 'mma-card', 'olympics-medals', 'olympics-schedule', 'statsbomb-competitions', 'statsbomb-matches', 'nfl-games'] as const;
export type OpenKind = (typeof OPEN_KINDS)[number];
/** kinds that never throw to the client: any failure (upstream down, shape changed, nothing stored) is an `available:false` answer with a reason */
export const SOFT_KINDS: readonly string[] = ['cricket-live', 'mma-card', 'olympics-medals', 'olympics-schedule'];
const credit = (id: string): string => SOURCES.find((s) => s.id === id)?.credit ?? '';
type Q = Record<string, string | undefined>;

const digits = (v: string | undefined, name: string, max = 10): string => { if (!v || !new RegExp(`^\\d{1,${max}}$`).test(v)) throw new HttpError(400, `Bad ${name}`); return v; };
const year = (v: string | undefined, fallback: number): number => { if (v === undefined || v === '') return fallback; if (!/^(19|20)\d{2}$/.test(v)) throw new HttpError(400, 'Bad season'); return Number(v); };

export class OpenData {
  constructor(private ctx: OpenCtx, private nfl?: NflverseStore) {}
  private thisYear(): number { return new Date(this.ctx.now()).getUTCFullYear(); }
  /** the most recent finished baseball season (the new one starts in spring) */
  private mlbSeason(): number { const d = new Date(this.ctx.now()); return d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; }
  async handle(kind: string, q: Q): Promise<OpenAnswer<unknown> | { kind: string; available: false; reason?: string }> {
    if (!(OPEN_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, 'Unknown data kind');
    try {
      switch (kind as OpenKind) {
        case 'mlb-player': return answer(kind, 'mlb', credit('mlb'), await mlbPlayer(this.ctx, digits(q.player, 'player', 8), year(q.season, this.mlbSeason())));
        case 'statcast': {
          const type = q.type === 'pitcher' ? 'pitcher' : 'batter';
          return answer(kind, 'savant', credit('savant'), await statcast(this.ctx, digits(q.player, 'player', 8), year(q.season, this.mlbSeason()), type));
        }
        case 'nhl-player': return answer(kind, 'nhl', credit('nhl'), await nhlPlayer(this.ctx, digits(q.player, 'player', 8)));
        case 'nhl-xg': return answer(kind, 'moneypuck', credit('moneypuck'), await nhlXg(this.ctx, year(q.season, this.thisYear() - (new Date(this.ctx.now()).getUTCMonth() < 9 ? 1 : 0))));
        case 'f1-results': {
          const round = q.round === 'last' || q.round === undefined || q.round === '' ? 'last' : digits(q.round, 'round', 2);
          return answer(kind, 'jolpica', credit('jolpica'), await f1Results(this.ctx, String(year(q.season, this.thisYear())), round));
        }
        case 'f1-standings': return answer(kind, 'jolpica', credit('jolpica'), await f1Standings(this.ctx, String(year(q.season, this.thisYear()))));
        case 'f1-stints': return answer(kind, 'openf1', credit('openf1'), await f1Stints(this.ctx, digits(q.session, 'session', 8)));
        case 'cricket-live': return answer(kind, 'espn', credit('espn'), await cricketLive(this.ctx));
        case 'mma-card': {
          const date = q.date ?? '';
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Bad date');
          return answer(kind, 'espn', credit('espn'), await mmaCard(this.ctx, date, q.id ? digits(q.id, 'id', 12) : undefined));
        }
        case 'olympics-medals': {
          if (q.id !== undefined && q.id !== '' && !/^[a-z0-9-]{3,40}$/.test(q.id)) throw new HttpError(400, 'Bad games');
          if (q.id && !gamesById(q.id)) throw new HttpError(400, 'Unknown games');
          return answer(kind, 'wikipedia', credit('wikipedia'), await olympicsMedals(this.ctx, q.id || undefined));
        }
        case 'olympics-schedule': return answer(kind, 'wikipedia', credit('wikipedia'), await olympicsSchedule(this.ctx));
        case 'cricket-recent': return answer(kind, 'cricsheet', credit('cricsheet'), await cricketRecent(this.ctx));
        case 'statsbomb-competitions': return answer(kind, 'statsbomb', credit('statsbomb'), await statsbombCompetitions(this.ctx));
        case 'statsbomb-matches': return answer(kind, 'statsbomb', credit('statsbomb'), await statsbombMatches(this.ctx, digits(q.competition, 'competition', 4), digits(q.season, 'season', 4)));
        case 'nfl-games': {
          const team = q.team && /^[A-Za-z]{2,4}$/.test(q.team) ? q.team.toUpperCase() : undefined;
          if (q.team && !team) throw new HttpError(400, 'Bad team');
          const week = q.week ? Number(digits(q.week, 'week', 2)) : undefined;
          const season = year(q.season, this.thisYear());
          if (!this.nfl) return { kind, available: false, reason: 'not synced' };
          const m = this.nfl.meta();
          if (!m.syncedAt) return { kind, available: false, reason: 'not synced yet' };
          return { kind, available: true, source: 'nflverse', credit: credit('nflverse'), asOf: m.syncedAt, ...(this.ctx.now() - m.syncedAt > 3 * 86_400_000 ? { stale: true } : {}), data: this.nfl.games({ season, team, week }) };
        }
      }
    } catch (e) {
      if (e instanceof OpenUnavailable) return { kind, available: false, reason: e.message };
      if (SOFT_KINDS.includes(kind) && !(e instanceof HttpError)) return { kind, available: false, reason: 'upstream unavailable' };
      throw e;
    }
  }
}
