// Sports data (batch 1): the shapes of the extra ESPN-backed endpoints (team stats with ranks, player career / splits / game log, injuries,
// depth charts, venue + weather) and of the source-health report. The server (server/src/sports/espn-data.ts, server/src/sports/sports-routes.ts) builds
// them; nothing here has behaviour. Every module is optional: a payload without a field simply has no such panel.

/** one cell of a stat table: `value` is the feed's display string; `rank` is the league rank (1 = best) when the feed ranks that stat */
export interface StatCell {
  name: string;
  label: string;
  value: string;
  /** per-game value where the feed gives one ("122.5") */
  perGame?: string;
  rank?: number;
  /** "1st", "Tied-18th" */
  rankText?: string;
  /** the feed's description (tooltips) */
  desc?: string;
}
export interface TeamStatGroup { key: string; label: string; stats: StatCell[] }

/** league-wide team statistics in ONE call (ESPN statistics/byteam): own and opponent values with ranks, one row per team */
export interface LeagueTeamStats {
  league: string;
  season: string;
  /** columns: the stat names shown, in order */
  columns: { key: string; label: string; cat: string }[];
  teams: { id: string; name: string; short: string; logo?: string; values: Record<string, { v: string; rank?: number; opp?: string; oppRank?: number }> }[];
  asOf: number;
  source: 'espn';
}

/** a table of rows with a label column and per-sport columns (career by year, splits, game log) */
export interface CareerRow { label: string; season?: number; team?: string; teamId?: string; pos?: string; values: string[] }
export interface CareerTable { key: string; label: string; columns: string[]; rows: CareerRow[] }
export interface PlayerCareer { league: string; id: string; tables: CareerTable[]; asOf: number; source: 'espn' }

export interface SplitRow { label: string; abbr?: string; values: string[] }
export interface SplitGroup { key: string; label: string; rows: SplitRow[] }
export interface PlayerSplits { league: string; id: string; season?: string; columns: string[]; groups: SplitGroup[]; asOf: number; source: 'espn' }

export interface GameLogRow { id: string; date: string; opp: string; oppLogo?: string; home: boolean; result?: string; score?: string; values: string[] }
export interface GameLogType {
  key: 'regular' | 'post' | 'pre' | 'other';
  label: string;
  games: GameLogRow[];
  /** the feed's season averages / totals rows (same columns), when present */
  averages?: string[];
  totals?: string[];
}
export interface PlayerGameLog { league: string; id: string; season: number; seasons: number[]; columns: string[]; types: GameLogType[]; asOf: number; source: 'espn' }

export interface InjuryItem {
  athleteId?: string;
  name: string;
  short?: string;
  pos?: string;
  headshot?: string;
  status: string;
  /** ISO date-time of the report */
  date?: string;
  type?: string;
  /** "Left Hip" */
  detail?: string;
  /** the feed's expected return date, "2026-11-06" */
  returnDate?: string;
  /** the feed's one-line report and the longer analysis */
  comment?: string;
  longComment?: string;
}
export interface TeamInjuries { league: string; teamId: string; items: InjuryItem[]; asOf: number; source: 'espn' }

export interface DepthSlot { id: string; name: string; jersey?: string; pos?: string; headshot?: string; injury?: string }
export interface DepthPosition { key: string; label: string; athletes: DepthSlot[] }
export interface DepthFormation { name: string; positions: DepthPosition[] }
export interface TeamDepth { league: string; teamId: string; formations: DepthFormation[]; asOf: number; source: 'espn' }

/** results with margins and the run the team is on, from the schedule the team page already reads */
export interface TeamResults {
  /** newest last */
  items: { id: string; date: string; opp: string; home: boolean; result: 'W' | 'L' | 'D'; score: string; margin: number }[];
  streak?: { kind: 'W' | 'L' | 'D'; n: number };
  /** wins-losses at home and on the road over the games listed */
  home?: string;
  away?: string;
  avgMargin?: number;
}

/** weather as the venue reports it (ESPN's own block; NFL / college football) or as Open-Meteo gives it (server/src/sports/weather.ts) */
export type WeatherCondition = 'clear' | 'partly' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog';
export interface VenueWeather {
  cond: WeatherCondition;
  /** 1 light .. 3 heavy (rain, snow, storm) */
  intensity: 1 | 2 | 3;
  icy: boolean;
  isDay: boolean;
  label: string;
  tempF?: number;
  windMph?: number;
  precipIn?: number;
  /** epoch ms of the reading */
  at: number;
  source: 'open-meteo' | 'espn';
  /** shown next to the data: required by Open-Meteo's licence */
  attribution?: string;
  /** the last good reading is older than its TTL (the source failed) */
  stale?: boolean;
}
export interface VenueInfo {
  name: string;
  city?: string;
  state?: string;
  country?: string;
  indoor?: boolean;
  grass?: boolean;
  /** 'open' air, 'retractable' roof or 'dome' (server/src/sports/data/venues.json); weather only for 'open' */
  roof?: 'open' | 'retractable' | 'dome';
  capacity?: number;
  attendance?: number;
  /** only for outdoor venues */
  weather?: VenueWeather;
  /** the game's officials: "Referee: Scott Foster" */
  officials?: { role: string; name: string }[];
  /** "Weather data by Open-Meteo.com" whenever `weather.source` is open-meteo */
  weatherAttribution?: string;
}
export interface BroadcastInfo { market?: string; names: string[] }

// ---------- model outputs (shared/models.ts) carried on the game payload for adult profiles with the win-probability toggle on ----------
export interface ModelBadge {
  /** always true: a model output is an estimate, never a measured fact */
  est: true;
  /** "Poisson goals model, pregame line and score" */
  method: string;
  /** size of the data the model was checked on, "620 games" */
  n: string;
  /** the label the page prints, "Win probability (est.) - score, time and pregame spread" */
  label: string;
  /** the page adds "Informational only" */
  informational: true;
}
export interface GameModels {
  winProb?: ModelBadge & { home: number; away: number; draw?: number; variant?: string };
  xg?: ModelBadge & { home: number; away: number; shots: number };
  /** exact arithmetic on the play-by-play, not a model: no est. flag */
  runs?: { method: string; runs: { team: 'home' | 'away'; pts: number; start: string; end: string }[] };
  recentChances?: ModelBadge & { value: number };
}

// ---------- source health (server/src/sports/source-health.ts) ----------
export type SourceState = 'ok' | 'stale' | 'hidden';
export interface SourceHealth {
  id: string;
  label: string;
  state: SourceState;
  /** epoch ms of the last good probe or fetch */
  lastOk?: number;
  lastFail?: number;
  consecutiveFail: number;
  /** seconds since lastOk */
  ageSec?: number;
  note?: string;
  /** the attribution line the page must show while the source feeds a panel */
  credit?: string;
  killSwitch: string;
  enabled: boolean;
}
export interface SourceHealthReport { asOf: number; sources: SourceHealth[] }

// ---------- Elo ratings (server/src/sports/models/elo.ts eloTable) ----------
export interface EloTable {
  league: string;
  /** false: the study found no skill, nothing is shown */
  shipped: boolean;
  /** "rank" = rating and rank only; "pregame" = may also be turned into a pregame chance */
  use: 'rank' | 'pregame' | 'none';
  est: true;
  method: string;
  caveat: string;
  asOf?: string;
  ratings: { team: string; rating: number; rank: number }[];
}

export type ExtraQuery = { league: string; id?: string; season?: number; /** /api/sports/open only: which open-data module */ kind?: string; /** /api/sports/open only: YYYY-MM-DD (mma-card: the day of the card) */ date?: string };
/** one finished cricket match from Cricsheet's ball-by-ball files (server/src/sports/open/cricket.ts) */
export interface CricketInnings { team: string; runs: number; wickets: number; balls: number; overs: string }
export interface CricketMatch { id: string; date: string; type: string; teams: string[]; venue?: string; event?: string; winner?: string; margin?: string; playerOfMatch?: string; innings: CricketInnings[] }
export interface OpenAnswer<T> { kind: string; available: boolean; /** why a module is unavailable (switched off, hidden, backing off, upstream failed) */ reason?: string; source?: string; credit?: string; stale?: boolean; asOf?: number; data?: T }

/** live and upcoming cricket from ESPN's scoreboard header feed (server/src/sports/open/cricket-live.ts, kind=cricket-live) */
export interface CricketLiveTeam { name: string; short: string; /** "290 & 134/5 (46 ov) (f/o)", ESPN's own score line; empty before the team bats */ score: string; winner?: boolean; logo?: string }
export interface CricketLiveMatch {
  id: string;
  leagueId: string;
  /** series or competition, "Sri Lanka tour of Pakistan 2026/27" */
  league: string;
  name: string;
  state: 'pre' | 'in' | 'post';
  /** ESPN's short status: "Live", "Stumps", "Scheduled", "Result" ... */
  status: string;
  /** one line of state: "Sri Lanka lead by 193 runs with 4 wickets remaining", or the start time before the toss */
  note: string;
  start: string;
  venue?: string;
  /** "Group B, Quaid-e-Azam Trophy Silver League at Rahim Yar Khan, Nov 3-6 2026" */
  description?: string;
  /** "3,4,5,6 November 2026 (4-day match)" */
  matchDays?: string;
  /** last close-of-play line, multi-day matches */
  closeOfPlay?: string;
  teams: CricketLiveTeam[];
  link?: string;
}
export interface CricketLive { matches: CricketLiveMatch[]; live: number }

/** MMA round state for one UFC card (server/src/sports/open/mma.ts, kind=mma-card) */
export interface MmaBoutState {
  /** ESPN competition id: the same id as the bout on the scoreboard */
  id: string;
  state: 'pre' | 'in' | 'post';
  weightClass?: string;
  /** scheduled rounds, 3 or 5 */
  rounds?: number;
  /** current round (live) or the round the fight ended in (final) */
  round?: number;
  clock?: string;
  /** "Round 2 of 3 · 3:41" while live */
  live?: string;
  /** how a finished fight ended */
  result?: { method: string; detail?: string; round?: number; time?: string };
}
export interface MmaCard { event: { id: string; name: string; state: 'pre' | 'in' | 'post' }; bouts: MmaBoutState[]; live: number }

/** Olympic and Paralympic medal tables of past Games (server/src/sports/open/olympics.ts, kind=olympics-medals) */
export interface OlympicsGamesOption { id: string; label: string; kind: 'summer' | 'winter'; para: boolean; year: number }
export interface MedalRow { code: string; name: string; gold: number; silver: number; bronze: number; total: number; /** IOC ordering; absent for an NOC the IOC leaves out of its table (listed for comparison) */ rank?: number; unofficial?: boolean }
export interface MedalTable { games: OlympicsGamesOption; options: OlympicsGamesOption[]; rows: MedalRow[]; totals: { gold: number; silver: number; bronze: number; nocs: number } }
/** the LA 2028 competition schedule (kind=olympics-schedule): gold-medal events per sport per day, Pacific time */
export interface OlympicsDay { date: string; gold: number; sports: { name: string; gold: number }[] }
export interface OlympicsSchedule { games: string; zone: string; days: OlympicsDay[]; sports: { name: string; events: number; days: number }[]; totalEvents: number }
/** the batch 4 endpoints by route name (/api/sports/<kind>): what source.sx(kind, league, id?, season?) answers */
export interface SportsExtra {
  'player/career': PlayerCareer;
  'player/splits': PlayerSplits;
  'player/gamelog': PlayerGameLog;
  'team/depth': TeamDepth;
  'team/injuries': TeamInjuries;
  'league/team-stats': LeagueTeamStats;
  ratings: EloTable;
  /** the open-data modules (kind in the query): cricket-recent, cricket-live, mma-card, olympics-medals, olympics-schedule. The data type depends on `kind`, so each page names it */
  open: OpenAnswer<any>;
}
