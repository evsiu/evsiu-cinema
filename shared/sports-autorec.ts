// Sports recording rules (Sports v2 › Recording, 14 Dec 2026): record every game of the teams picked and every playoff game of the leagues
// picked, off the channels in the guide, and let each recording the rules made go after `keepDays` (default 7: a game goes stale fast).
// Pure: the server's runner (server/src/sports/autorec.ts, every 30 min, no one needs the app open) and the demo (MockSource) feed it the
// leagues' boards, the guide and the DVR.
// - a game is scheduled once: the ledger (`made`) remembers it, so a recording someone cancels is not scheduled again
// - a game already recorded or scheduled by hand is left alone (recForGame)
// - only the game's own airing is recorded (gameCarriers → airingOn: a guide programme that names the game), national broadcast first
// - retention deletes only recordings in the ledger: never one made by hand, never one being recorded or played
import { leagueById, LEAGUES, type SportGame } from './sports';
import { gameCarriers, recForGame } from './sports-games';
import type { LiveChannel, Recording, RecordingsData } from './types';

export interface AutoRecTeam {
  league: string;
  teamId: string;
  name: string;
  /** short name / abbreviation, for chips */
  short?: string;
  logo?: string;
  /** hex without # (the badge's colour when there is no logo) */
  color?: string;
}

export interface AutoRecRules {
  teams: AutoRecTeam[];
  /** league ids whose every playoff game is recorded */
  playoffs: string[];
  /** days a recording the rules made is kept after it ends; 0 = until someone deletes it */
  keepDays: number;
}

export const AUTOREC_DEFAULT: AutoRecRules = { teams: [], playoffs: [], keepDays: 7 };
/** the choices the page offers (0 = keep until deleted) */
export const KEEP_DAYS = [3, 7, 14, 30, 0] as const;
export const AUTOREC_MAX_TEAMS = 40;
/** leagues whose feed flags its playoff games (ESPN season type 3); soccer's season types carry no such flag */
export const PLAYOFF_LEAGUES = ['nfl', 'nba', 'nhl', 'mlb', 'wnba', 'usa.1', 'college-football', 'mens-college-basketball', 'womens-college-basketball'].filter((id) => !!leagueById(id));
/** leagues with teams to pick (a match league: two sides a game) */
export const TEAM_LEAGUES = LEAGUES.filter((l) => l.kind === 'match' && l.sport !== 'tennis' && l.sport !== 'mma').map((l) => l.id);

const DAY = 86_400_000;
const str = (x: unknown, max: number): string | undefined => (typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : undefined);

/**
 * the rules from a request body or a stored copy: unknown leagues, duplicates and bad values dropped. A team's logo is kept only from the
 * feed's own CDN (ESPN) or the app's image proxy, since every profile's browser loads it; `inlineLogos`: the demo's inline SVG crests too
 */
export function cleanAutoRecRules(x: unknown, o: { inlineLogos?: boolean } = {}): AutoRecRules {
  const src = (x ?? {}) as unknown;
  const b = (src && typeof src === 'object' ? src : {}) as Record<string, unknown>;
  const teams: AutoRecTeam[] = [];
  for (const t of Array.isArray(b.teams) ? b.teams : []) {
    const r = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    const league = str(r.league, 40);
    const teamId = str(r.teamId, 40);
    const name = str(r.name, 80);
    if (!league || !teamId || !name || !TEAM_LEAGUES.includes(league)) continue;
    if (teams.some((y) => y.league === league && y.teamId === teamId)) continue;
    const short = str(r.short, 24);
    const logo = typeof r.logo === 'string' && (/^(https:\/\/[a-z0-9.-]*espncdn\.com\/|\/api\/img\/)/i.test(r.logo) ? r.logo.length <= 600 : !!o.inlineLogos && r.logo.startsWith('data:image/svg+xml,') && r.logo.length <= 4000) ? r.logo : undefined;
    const color = typeof r.color === 'string' && /^[0-9a-f]{6}$/i.test(r.color) ? r.color : undefined;
    teams.push({ league, teamId, name, ...(short ? { short } : {}), ...(logo ? { logo } : {}), ...(color ? { color } : {}) });
    if (teams.length >= AUTOREC_MAX_TEAMS) break;
  }
  const playoffs = [...new Set((Array.isArray(b.playoffs) ? b.playoffs : []).filter((p): p is string => typeof p === 'string' && PLAYOFF_LEAGUES.includes(p)))];
  const k = Number(b.keepDays);
  const keepDays = (KEEP_DAYS as readonly number[]).includes(k) ? k : AUTOREC_DEFAULT.keepDays;
  return { teams, playoffs, keepDays };
}

export type AutoRecWhy = 'team' | 'playoffs';

/** why the rules want this game, if they do: one of the teams plays in it, or it is a playoff game of a league picked */
export function whyRecord(rules: AutoRecRules, league: string, g: SportGame): AutoRecWhy | undefined {
  if (g.sides && rules.teams.some((t) => t.league === league && g.sides!.some((s) => !!s.teamId && s.teamId === t.teamId))) return 'team';
  if (g.postseason && rules.playoffs.includes(league)) return 'playoffs';
  return undefined;
}

/** one recording the rules scheduled (the ledger): kept 60 days past its end, so retention can still find it */
export interface AutoRecMade {
  league: string;
  gameId: string;
  programId: string;
  title: string;
  channelName: string;
  start: string;
  end: string;
  why: AutoRecWhy;
  /** ms epoch it was scheduled */
  at: number;
}

export interface AutoRecBoard {
  league: string;
  games: readonly SportGame[];
}

export interface AutoRecWanted {
  league: string;
  game: SportGame;
  why: AutoRecWhy;
}
/** a game to schedule now: its airing on one of our channels */
export interface AutoRecAdd extends AutoRecWanted {
  programId: string;
  channelName: string;
  start: string;
  end: string;
}
/** a game the rules want that no channel of ours carries in the guide (yet): the networks the feed lists */
export interface AutoRecMissing extends AutoRecWanted {
  nets: string[];
}

/** how far ahead the rules look: the guide reaches about 48 h */
export const AUTOREC_AHEAD_MS = 48 * 3600_000;

const gameTitle = (g: SportGame): string => (g.sides ? `${g.sides[0].name} at ${g.sides[1].name}` : g.name);

/**
 * what to schedule: each wanted game that has not started more than 3 h ago and starts within 48 h, is not already recorded or scheduled
 * (by hand or by the rules before), on the first channel of ours that carries it (the feed lists the national broadcast first)
 */
export function planAutoRec(rules: AutoRecRules, boards: readonly AutoRecBoard[], guide: readonly LiveChannel[], dvr: RecordingsData, made: readonly AutoRecMade[], now: number): { add: AutoRecAdd[]; missing: AutoRecMissing[] } {
  const add: AutoRecAdd[] = [];
  const missing: AutoRecMissing[] = [];
  const seen = new Set<string>();
  const done = new Set(made.map((m) => `${m.league}:${m.gameId}`));
  const taken = new Set([...made.map((m) => m.programId), ...dvr.scheduled.map((t) => t.programId)]);
  for (const b of boards) {
    for (const g of b.games) {
      const key = `${b.league}:${g.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const at = Date.parse(g.start);
      if (g.state === 'post' || !Number.isFinite(at) || at > now + AUTOREC_AHEAD_MS || at < now - 3 * 3600_000) continue;
      const why = whyRecord(rules, b.league, g);
      if (!why || done.has(key)) continue;
      const carriers = gameCarriers(g, guide);
      const ids = carriers.map((c) => c.program?.id).filter((x): x is string => !!x);
      if (recForGame(g, dvr, ids)) continue;
      const pick = carriers.find((c) => c.program && c.channel && !taken.has(c.program.id));
      if (!pick?.program || !pick.channel) {
        if (!ids.length) missing.push({ league: b.league, game: g, why, nets: carriers.map((c) => c.net) });
        continue;
      }
      taken.add(pick.program.id);
      add.push({ league: b.league, game: g, why, programId: pick.program.id, channelName: pick.channel.name, start: pick.program.start, end: pick.program.end });
    }
  }
  return { add, missing };
}

/** the ledger entry for a newly scheduled game */
export const madeFrom = (a: AutoRecAdd, now: number): AutoRecMade => ({ league: a.league, gameId: a.game.id, programId: a.programId, title: gameTitle(a.game), channelName: a.channelName, start: a.start, end: a.end, why: a.why, at: now });

/** the ledger entry behind a recording: its programme, else the same channel and start (Jellyfin does not always keep the programme id) */
export function madeFor(r: Pick<Recording, 'programId' | 'channelName' | 'start'>, made: readonly AutoRecMade[]): AutoRecMade | undefined {
  if (r.programId) {
    const m = made.find((x) => x.programId === r.programId);
    if (m) return m;
  }
  const s = Date.parse(r.start);
  return made.find((x) => x.channelName === r.channelName && Math.abs(Date.parse(x.start) - s) <= 5 * 60_000);
}

/**
 * the recordings whose time is up: made by the rules (in the ledger), finished, ended `keepDays` ago or more, and not being played.
 * `playing`: the ids of what someone is playing now, as Recording.id or the bare Jellyfin id. keepDays 0 keeps everything.
 */
export function autoRecDue(rules: Pick<AutoRecRules, 'keepDays'>, recordings: readonly Recording[], made: readonly AutoRecMade[], now: number, playing: ReadonlySet<string> = new Set()): { rec: Recording; made: AutoRecMade; at: number }[] {
  if (!rules.keepDays) return [];
  const out: { rec: Recording; made: AutoRecMade; at: number }[] = [];
  for (const r of recordings) {
    if (r.status === 'recording') continue;
    if (playing.has(r.id) || playing.has(r.id.replace(/^jf-/, ''))) continue;
    const m = madeFor(r, made);
    if (!m) continue;
    const end = Date.parse(r.end);
    if (!Number.isFinite(end)) continue;
    const at = end + rules.keepDays * DAY;
    if (at <= now) out.push({ rec: r, made: m, at });
  }
  return out;
}

/** the ledger, trimmed: entries that ended more than 60 days ago go (retention is at most 30 days) */
export const pruneMade = (made: readonly AutoRecMade[], now: number): AutoRecMade[] => made.filter((m) => !(Date.parse(m.end) < now - 60 * DAY)).slice(-2000);

/** a scheduled game on the page */
export interface AutoRecUpcoming {
  league: string;
  gameId: string;
  title: string;
  channelName: string;
  start: string;
  why: AutoRecWhy;
}

/** what the Recording page shows */
export interface AutoRecStatus {
  rules: AutoRecRules;
  /** the server can schedule on its own (live mode: a Jellyfin API key and an administrator); otherwise `note` says why not */
  available: boolean;
  note?: string;
  /** the rules' recordings still to come or under way, soonest first */
  upcoming: AutoRecUpcoming[];
  /** games the rules want that no channel of ours carries (in the next 48 h) */
  missing: { league: string; gameId: string; title: string; start: string; why: AutoRecWhy; nets: string[] }[];
  /** ms epoch of the last run */
  lastRun?: number;
}

/** the ledger's games still to come or under way that are still scheduled (a cancelled timer drops out) */
export function autoRecUpcoming(made: readonly AutoRecMade[], dvr: RecordingsData | undefined, now: number): AutoRecUpcoming[] {
  const live = dvr ? new Set([...dvr.scheduled.map((t) => t.programId), ...dvr.recordings.filter((r) => r.status === 'recording').map((r) => r.programId ?? '')]) : undefined;
  return made
    .filter((m) => Date.parse(m.end) > now && (!live || live.has(m.programId)))
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((m) => ({ league: m.league, gameId: m.gameId, title: m.title, channelName: m.channelName, start: m.start, why: m.why }));
}

export const missingView = (m: readonly AutoRecMissing[]): AutoRecStatus['missing'] =>
  m.map((x) => ({ league: x.league, gameId: x.game.id, title: gameTitle(x.game), start: x.game.start, why: x.why, nets: x.nets })).sort((a, b) => a.start.localeCompare(b.start));
