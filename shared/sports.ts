// Sports hub model (round 21): scoreboards, standings and headlines for every league the hub covers, in ONE shape the
// UI can draw for any sport: a match between two sides (team sports, tennis, a fight), a field ranked by position
// (F1, NASCAR, golf), or a card of bouts (UFC). The server (server/src/sports/espn.ts) normalises ESPN's public site API into
// this; the mock source builds the same shapes. Nothing is stored: scoreboards are cached for seconds, standings for minutes.

import { fromAmerican } from './odds-math';

export type SportKind = 'match' | 'field' | 'card';
export type SportGroup = 'Football' | 'Basketball' | 'Baseball' | 'Hockey' | 'Soccer' | 'Racing' | 'Combat' | 'Golf & Tennis' | 'College' | 'Rugby';

export interface League {
  /** stable id used in URLs: "nba", "eng.1" */
  id: string;
  sport: string;
  /** ESPN slug within the sport ("nba", "eng.1") */
  slug: string;
  name: string;
  short: string;
  group: SportGroup;
  kind: SportKind;
  /** standings are published for this league */
  standings: boolean;
}

const L = (sport: string, slug: string, short: string, name: string, group: SportGroup, kind: SportKind = 'match', standings = true): League => ({ id: slug, sport, slug, name, short, group, kind, standings });

/** the leagues the hub covers, in the order the chips show (a profile's followed teams float their league first) */
export const LEAGUES: League[] = [
  L('football', 'nfl', 'NFL', 'National Football League', 'Football'),
  L('basketball', 'nba', 'NBA', 'National Basketball Association', 'Basketball'),
  L('baseball', 'mlb', 'MLB', 'Major League Baseball', 'Baseball'),
  L('hockey', 'nhl', 'NHL', 'National Hockey League', 'Hockey'),
  L('soccer', 'eng.1', 'Premier League', 'English Premier League', 'Soccer'),
  L('soccer', 'usa.1', 'MLS', 'Major League Soccer', 'Soccer'),
  L('soccer', 'esp.1', 'La Liga', 'Spanish La Liga', 'Soccer'),
  L('soccer', 'ger.1', 'Bundesliga', 'German Bundesliga', 'Soccer'),
  L('soccer', 'ita.1', 'Serie A', 'Italian Serie A', 'Soccer'),
  L('soccer', 'fra.1', 'Ligue 1', 'French Ligue 1', 'Soccer'),
  L('soccer', 'uefa.champions', 'Champions League', 'UEFA Champions League', 'Soccer'),
  L('soccer', 'uefa.europa', 'Europa League', 'UEFA Europa League', 'Soccer'),
  L('soccer', 'mex.1', 'Liga MX', 'Mexican Liga MX', 'Soccer'),
  L('rugby', '267979', 'Premiership', 'Gallagher Premiership Rugby', 'Rugby'),
  L('rugby', '180659', 'Six Nations', 'Six Nations Championship', 'Rugby'),
  L('rugby', '164205', 'Rugby World Cup', 'Rugby World Cup', 'Rugby'),
  L('rugby-league', '3', 'NRL', 'National Rugby League', 'Rugby'),
  L('basketball', 'wnba', 'WNBA', "Women's National Basketball Association", 'Basketball'),
  L('football', 'college-football', 'College Football', 'NCAA Football', 'College'),
  L('basketball', 'mens-college-basketball', 'College Hoops', "NCAA Men's Basketball", 'College'),
  L('basketball', 'womens-college-basketball', "Women's Hoops", "NCAA Women's Basketball", 'College'),
  L('racing', 'f1', 'Formula 1', 'Formula 1', 'Racing', 'field', true),
  L('racing', 'nascar-premier', 'NASCAR', 'NASCAR Cup Series', 'Racing', 'field', true),
  L('racing', 'irl', 'IndyCar', 'IndyCar Series', 'Racing', 'field', true),
  L('mma', 'ufc', 'UFC', 'Ultimate Fighting Championship', 'Combat', 'card', false),
  L('golf', 'pga', 'PGA Tour', 'PGA Tour', 'Golf & Tennis', 'field', false),
  L('tennis', 'atp', 'ATP', 'ATP Tour', 'Golf & Tennis', 'card', false),
  L('tennis', 'wta', 'WTA', 'WTA Tour', 'Golf & Tennis', 'card', false),
];
/** leagues whose table is a ranking (ESPN publishes rankings, not standings): golf = FedExCup points, tennis = ATP / WTA, mma = UFC by weight class */
export type RankingKind = 'golf' | 'tennis' | 'mma';
export const rankingKind = (l: League): RankingKind | undefined => (l.sport === 'golf' ? 'golf' : l.sport === 'tennis' ? 'tennis' : l.sport === 'mma' ? 'mma' : undefined);
/** the league has something for the Standings tab: a standings table or a ranking */
export const hasTable = (l: League): boolean => l.standings || !!rankingKind(l);

/** R5 live freshness (sports audit, Dec 2026; target: scores at most 15 s behind ESPN). The BFF keeps today's scoreboard and a game summary
 *  LIVE_TTL_MS and never serves a copy older than LIVE_MAX_STALE_MS; a page with something live asks again every LIVE_REFRESH_MS while it is on screen.
 *  Worst case behind ESPN: refresh + TTL + one fetch, about 13 s; typical about 6 s. */
export const LIVE_TTL_MS = 6_000;
export const LIVE_MAX_STALE_MS = 12_000;
export const LIVE_REFRESH_MS = 7_000;
export const leagueById = (id: string): League | undefined => LEAGUES.find((l) => l.id === id);

/** one side of a match: a team (logo + colour) or an athlete (flag) */
export interface SportSide {
  name: string;
  short: string;
  logo?: string;
  /** hex without # — the team colour: the badge fallback and the card accent */
  color?: string;
  score?: string;
  /** "12-3", "7-7-0" */
  record?: string;
  winner?: boolean;
  /** an athlete's country flag */
  flag?: string;
  /** an athlete's picture (a signed /api/img/portrait URL for adult profiles): the event pages draw it as a large cutout, falling back to the flag */
  headshot?: string;
  /** set-by-set scores (tennis) */
  sets?: string[];
  /** stable team id for following */
  teamId?: string;
}

export interface FieldEntry {
  pos: number;
  name: string;
  flag?: string;
  /** the driver's / player's picture (signed portrait URL), when the feed has one */
  headshot?: string;
  /** "−16", "1:31.204", "+4.2 s" */
  value?: string;
  /** the athlete's ESPN id, when the row is an athlete: the row opens their player page */
  athleteId?: string;
}

export type GameState = 'pre' | 'in' | 'post';

export interface SportGame {
  id: string;
  name: string;
  start: string;
  state: GameState;
  /** "Q3 4:12", "Final", "Top 7th", "73'", "Sun 8:20 PM" */
  detail: string;
  venue?: string;
  broadcast?: string;
  /** every broadcast the feed lists, national first */
  broadcasts?: import('./sports-data').BroadcastInfo[];
  /** sides[0] = away / first, sides[1] = home / second */
  sides?: [SportSide, SportSide];
  field?: FieldEntry[];
  /** the bouts of a card (UFC) or a tournament's matches (tennis), most important first */
  bouts?: SportGame[];
  /** a one-line story ("Newcastle dealt Crystal Palace a 2–0 defeat") */
  headline?: string;
  /** round / week / group label */
  note?: string;
  /** a playoff game (espn.ts isPlayoff: the postseason, the NBA / WNBA play-in, MLS's playoff rounds; in college only the College
   *  Football Playoff and the NCAA tournaments): sports-autorec.ts, "record every playoff game" */
  postseason?: boolean;
}

export interface Scoreboard {
  league: string;
  date: string;
  games: SportGame[];
}

export interface StandingColumn { key: string; label: string; title: string }
export interface StandingRow {
  rank: number;
  /** the playoff seed ESPN lists (basketball, football), when it lists one */
  seed?: number;
  team: SportSide;
  values: Record<string, string>;
  teamId?: string;
  /** places gained (+) or lost (-) in its group since the previous day's table */
  move?: number;
  /** ESPN's qualification / relegation band for this row ("Champions League"); colour is a hex without # when ESPN sends one */
  note?: { label: string; color?: string };
  /** record over the last ten games, "7-3", where ESPN publishes it (NBA, NHL, MLB) */
  l10?: string;
  /** the extra columns' values (Standings.moreColumns keys) */
  more?: Record<string, string>;
}
export interface StandingGroup { name: string; rows: StandingRow[] }
export interface Standings {
  league: string;
  columns: StandingColumn[];
  groups: StandingGroup[];
  /** columns beyond the default few (home / road, vs division, points for / against, playoff chance …); each row carries `more` keyed the same way */
  moreColumns?: StandingColumn[];
}

export interface SportNewsItem { id: string; headline: string; summary?: string; published: string; image?: string; url?: string; byline?: string }
/** a silent game-footage clip for the Leagues rows' video panel (server/src/sports/clips.ts): an HLS master on ESPN's clip CDN */
export interface SportClip { id: string; league: string; hls: string; published: string; duration?: number }

/** columns of a ranking table (the response carries them, so the table needs no per-sport knowledge) */
export function rankingColumns(kind: RankingKind): StandingColumn[] {
  switch (kind) {
    case 'golf':
      return [{ key: 'cupPoints', label: 'Pts', title: 'FedExCup points' }, { key: 'wins', label: 'W', title: 'Wins' }, { key: 'topTen', label: 'T10', title: 'Top-10 finishes' }, { key: 'events', label: 'Evt', title: 'Events played' }];
    case 'tennis':
      return [{ key: 'points', label: 'Pts', title: 'Ranking points' }, { key: 'trend', label: 'Chg', title: 'Change since the last ranking' }];
    default:
      return [{ key: 'record', label: 'Rec', title: 'Record (W-L-D)' }, { key: 'defenses', label: 'Def', title: 'Title defenses' }];
  }
}

/** columns by sport family; keys are ESPN stat names, read by the normaliser (and generated by the mock) */
export function standingColumns(sport: string): StandingColumn[] {
  switch (sport) {
    case 'soccer':
      return [
        { key: 'gamesPlayed', label: 'P', title: 'Played' }, { key: 'wins', label: 'W', title: 'Won' }, { key: 'ties', label: 'D', title: 'Drawn' }, { key: 'losses', label: 'L', title: 'Lost' },
        { key: 'pointDifferential', label: 'GD', title: 'Goal difference' }, { key: 'points', label: 'Pts', title: 'Points' },
      ];
    case 'rugby':
    case 'rugby-league':
      return [
        { key: 'gamesPlayed', label: 'P', title: 'Played' }, { key: 'gamesWon', label: 'W', title: 'Won' }, { key: 'gamesDrawn', label: 'D', title: 'Drawn' }, { key: 'gamesLost', label: 'L', title: 'Lost' },
        { key: 'pointsDifference', label: 'PD', title: 'Points difference' }, { key: 'points', label: 'Pts', title: 'Table points' },
      ];
    case 'hockey':
      return [{ key: 'gamesPlayed', label: 'GP', title: 'Games played' }, { key: 'wins', label: 'W', title: 'Wins' }, { key: 'losses', label: 'L', title: 'Losses' }, { key: 'otLosses', label: 'OTL', title: 'Overtime losses' }, { key: 'points', label: 'Pts', title: 'Points' }, { key: 'streak', label: 'Strk', title: 'Streak' }];
    case 'racing':
      return [{ key: 'pts', label: 'Pts', title: 'Championship points' }, { key: 'wins', label: 'Wins', title: 'Race wins' }];
    case 'football':
      return [{ key: 'wins', label: 'W', title: 'Wins' }, { key: 'losses', label: 'L', title: 'Losses' }, { key: 'ties', label: 'T', title: 'Ties' }, { key: 'winPercent', label: 'Pct', title: 'Win percentage' }, { key: 'pointDifferential', label: 'Diff', title: 'Point differential' }, { key: 'streak', label: 'Strk', title: 'Streak' }];
    default:
      return [{ key: 'wins', label: 'W', title: 'Wins' }, { key: 'losses', label: 'L', title: 'Losses' }, { key: 'winPercent', label: 'Pct', title: 'Win percentage' }, { key: 'gamesBehind', label: 'GB', title: 'Games behind' }, { key: 'streak', label: 'Strk', title: 'Streak' }];
  }
}

/** a stable key for a followed team: "nba:30" */
export const teamKey = (league: string, teamId?: string): string | undefined => (teamId ? `${league}:${teamId}` : undefined);

// ---------- game page (round 21): the per-game "summary" ----------
export interface Performer { athleteId?: string; name: string; short?: string; headshot?: string; pos?: string; line: string }
export interface LeaderPair { label: string; away?: Performer; home?: Performer }
export interface StatPair { label: string; away: string; home: string; awayN: number; homeN: number }
export interface BoxRow { athleteId?: string; name: string; pos?: string; headshot?: string; values: string[]; /** basketball: in the starting five (the feed's `starter` flag) */ starter?: boolean; /** basketball: did not play, with the feed's reason ("COACH'S DECISION") */ dnp?: string }
export interface BoxGroup { label: string; /** the feed's own group name ("passing", "rushing", "defensive"), when it gives one */ key?: string; columns: string[]; rows: BoxRow[]; totals?: string[] }
export interface TimelineItem { id: string; clock: string; period?: string; text: string; side?: 'away' | 'home'; score?: string; scoring: boolean; kind?: string }
/** one shot with a measured location (ESPN play coordinates). hockey: x -100..100 along the rink, y -42.5..42.5; basketball: x 0..50 across, y 0..47 up from the baseline (basket at 25,0), feet. */
export interface ShotPoint { id: string; x: number; y: number; side: 'away' | 'home'; /** goal / basket */ made: boolean; /** hockey: shot on goal / missed / blocked */ result?: 'goal' | 'save' | 'miss' | 'block' | 'make' | 'hr' | 'hit' | 'out'; value?: number; player?: string; text: string; period?: string; clock?: string }
/** baseball: balls in play on the 250×250 Gameday field (home plate near 125,203; up the field = smaller y) */
export interface ShotMapData { kind: 'hockey' | 'basketball' | 'baseball'; points: ShotPoint[] }

/** one pitch of the current at-bat (MLB, ESPN play feed): where it crossed the plate in ESPN's pitch frame (x 0..250 across, y 0..300 down; the plate is near x 117 and the typical zone y 150..200, orientation not asserted), what it was and how fast */
export interface PitchPoint { id: string; /** pitch number within the at-bat, 1-based */ n: number; x: number; y: number; result: 'ball' | 'strike' | 'foul' | 'inplay' | 'other'; /** ESPN's own label, "Four-seam FB" */ type?: string; abbr?: string; mph?: number; /** balls / strikes after this pitch */ balls: number; strikes: number; text: string }
export interface PitchMapData {
  atBatId: string;
  /** the at-bat has a result already (the next batter has not started): nothing is "current" any more */
  ended: boolean;
  side?: 'away' | 'home';
  bats?: 'L' | 'R' | 'S';
  points: PitchPoint[];
  /** the feed's own live count (summary situation), when it gave one: the gate checks the pitches against it */
  count?: { balls: number; strikes: number };
}

/** MLB, in progress: the bases, outs and count, and who is up (ESPN summary situation). Drawn as the diamond on the Summary tab. */
export interface BaseSituation { outs: number; balls: number; strikes: number; /** runner on first, second, third */ bases: [boolean, boolean, boolean]; batter?: string; pitcher?: string; /** the team at bat */ side?: 'away' | 'home' }
/** NFL / college football, in progress: where the ball is. `progress` is yards gained from the offence's own goal line (0) towards the end zone it attacks (100). */
export interface BallSpot { side: 'away' | 'home'; progress: number; down?: number; distance?: number; text?: string }
/** one drive of a football game (ESPN summary drives). start/end are `progress` values: yards from the offence's own goal line, so the bar always points the way the team attacks. */
export interface Drive { id: string; side: 'away' | 'home'; period?: number; start: number; end: number; plays?: number; yards?: number; /** "4:50" */ time?: string; /** ESPN's short result: "TD", "FG", "PUNT", "INT", "FUMBLE", "DOWNS", "END HALF" */ result: string; kind: 'td' | 'fg' | 'turnover' | 'punt' | 'other'; scoring: boolean }
/** one soccer shot ESPN located on the pitch (commentary plays with fieldPositionX/Y, 0..100). x runs towards the goal the team attacks, y across the pitch. */
export interface SoccerShot { id: string; x: number; y: number; side: 'away' | 'home'; result: 'goal' | 'on' | 'off' | 'block'; /** whole minutes played, stoppage added to its half */ minute: number; clock: string; player?: string }

/** one scoring change: elapsed game seconds (regulation periods first, then overtime), the running score after it and the period it fell in */
export interface ScoreStep { e: number; a: number; h: number; p: number }
/** `per` = seconds in one regulation period, `n` = regulation periods (4 quarters, or 2 halves), `ot` = seconds in one overtime */
export interface ScoreTrack { per: number; n: number; ot: number; steps: ScoreStep[] }

export interface GameDetail {
  league: string;
  game: SportGame;
  /** column labels (Q1…, 1st half…, innings) and one row per side */
  periods?: { labels: string[]; rows: { side: SportSide; scores: string[]; total?: string }[] };
  /** team stat comparison (game stats once played; season averages before) */
  stats?: StatPair[];
  statsLabel?: string;
  leaders?: LeaderPair[];
  boxscore?: { team: SportSide; groups: BoxGroup[] }[];
  /** home win probability 0..1 across the game */
  winProb?: number[];
  /** normalised market data (shared/odds.ts); present only when the request asked for it (Settings → Sports → Odds / Win probability) */
  odds?: import('./odds').GameOdds;
  winProbSeries?: import('./odds').WinProbSeries;
  timeline?: TimelineItem[];
  /** where the shots were taken — only the events ESPN located; never implies where anyone else stood */
  shots?: ShotMapData;
  /** MLB, in progress only: the pitches of the current at-bat (pitch location, type, speed) */
  pitches?: PitchMapData;
  /** MLB, in progress only: bases, outs and count */
  bases?: BaseSituation;
  /** football, in progress only: the ball's spot and the down */
  ball?: BallSpot;
  /** football: every drive of the game so far, oldest first */
  drives?: Drive[];
  /** basketball / football: every scoring change of the game on one clock (elapsed seconds), for the lead tracker; from the play-by-play, exact arithmetic */
  track?: ScoreTrack;
  /** soccer: the shots ESPN gave a pitch location */
  soccerShots?: SoccerShot[];
  info: { venue?: string; attendance?: string; weather?: string; officials?: string[]; broadcast?: string; /** every network the feed lists, national ones first */ broadcasts?: string[] };
  /** where the scoring plays sit on the win-probability line (position 0..1 along it) — lets the chart mark goals/baskets and scrub through them */
  winProbMarks?: WinProbMark[];
  /** every play of the game (newest last, capped) — the "All plays" filter of the play-by-play */
  allPlays?: TimelineItem[];
  /** live games: the most recent play, and the situation lines ESPN gives (down & distance, count, outs …) */
  live?: { lastPlay?: TimelineItem; situation?: string[] };
  recap?: { headline: string; summary?: string };
  /** the matchup before / around the game: ESPN's projection, the betting line, each side's last five, the season series */
  matchup?: Matchup;
  /** venue facts; `venue.weather` only for outdoor venues (server/src/sports/weather.ts) */
  venue?: import('./sports-data').VenueInfo;
  /** every broadcast the feed lists, national first */
  broadcasts?: import('./sports-data').BroadcastInfo[];
  /** model estimates (shared/models.ts): only for adult profiles with the win-probability toggle on, always flagged est. */
  models?: import('./sports-data').GameModels;
}
/** one scoring play on the win-probability line: `at` is its position along the line (0 = start, 1 = end), `wp` the home win chance right after it */
export interface WinProbMark { at: number; wp: number; side?: 'away' | 'home'; text: string; clock?: string; period?: string; /** "away–home" after the play */ score?: string }
export interface Matchup {
  /** win chance 0..1 for each side, and where it came from */
  prob?: { away: number; home: number; /** soccer: the draw chance (home + draw + away = 1) when the chance came from a three-way betting line */ draw?: number; source: 'projection' | 'odds' };
  odds?: { provider?: string; line?: string; total?: number; mlAway?: number; mlHome?: number; /** soccer draw price (American) */ mlDraw?: number };
  /** last five results per side, oldest first: 'W' | 'L' | 'D' */
  form?: { away: string[]; home: string[] };
  series?: { summary: string; games: { date: string; text: string }[] };
}
/** moneylines → win chances with the bookmaker's margin removed (they sum to 1): multiplicative for two outcomes, Shin for home / draw / away. `threeWay` (soccer) without a draw price gives undefined: a two-way line for a three-outcome sport is wrong. */
export function probFromMoneylines(away: number, home: number, draw?: number, threeWay = false): { away: number; home: number; draw?: number } | undefined {
  if (!Number.isFinite(away) || !Number.isFinite(home) || away === 0 || home === 0) return undefined;
  const hasDraw = draw !== undefined && Number.isFinite(draw) && draw !== 0;
  if (threeWay && !hasDraw) return undefined;
  const m = fromAmerican(hasDraw ? [home, draw!, away] : [home, away]);
  if (!m) return undefined;
  return hasDraw ? { home: m.fair[0]!, draw: m.fair[1]!, away: m.fair[2]! } : { home: m.fair[0]!, away: m.fair[1]! };
}

// ---------- team page (round 22) ----------
export interface TeamPage {
  league: string;
  id: string;
  name: string;
  short: string;
  logo?: string;
  color?: string;
  /** the second team colour (hero gradient), when the feed has one */
  alt?: string;
  /** "41-41" */
  record?: string;
  /** "3rd in Atlantic Division" */
  standing?: string;
  location?: string;
  /** results and fixtures, oldest first */
  games: SportGame[];
  /** the squad, grouped by position (absent when the feed has none) */
  roster?: RosterPlayer[];
  coach?: string;
  /** season team stats (points per game, goals against …) */
  teamStats?: { label: string; value: string; rank?: string; /** rank as a number (1 = best) */ rankNum?: number; perGame?: string; name?: string }[];
  /** every stat of the core feed by category (ranked where the feed ranks), headline set excluded nothing: the full list */
  teamStatsAll?: import('./sports-data').TeamStatGroup[];
  /** where teamStats came from: the core feed carries ranks, the site feed does not */
  teamStatsSource?: 'core' | 'site';
  injuries?: import('./sports-data').InjuryItem[];
  results?: import('./sports-data').TeamResults;
  /** home arena / stadium */
  venue?: string;
  /** the team's latest headlines */
  news?: SportNewsItem[];
}
export interface RosterPlayer { id: string; name: string; jersey?: string; pos?: string; headshot?: string; age?: number; height?: string; weight?: string; group?: string; /** "Injured Reserve", "Day-To-Day" … when the feed lists one */ status?: string }

/** teams per league, to turn a rank ("5th") into a position on the scale; a league missing here just shows the rank chip */
export const LEAGUE_TEAMS: Record<string, number> = { nfl: 32, nba: 30, wnba: 13, mlb: 30, nhl: 32, 'eng.1': 20, 'usa.1': 30, 'esp.1': 20, 'ger.1': 18, 'ita.1': 20, 'fra.1': 18, '267979': 10, '180659': 6, '3': 17 };
/** "Tied-22nd" / "5th" → 22 / 5 */
export function rankNumber(rank?: string): number | undefined {
  const m = /(\d+)/.exec(rank ?? '');
  return m ? Number(m[1]) : undefined;
}
/** rank 1 of N → 1 (best), rank N → 0 (worst) */
export function rankFraction(rank: number | undefined, of: number | undefined): number | undefined {
  if (!rank || !of || of < 2 || rank > of) return undefined;
  return (of - rank) / (of - 1);
}
/** the current win/loss run from results oldest → newest ('W'/'L'/'T'): { kind: 'W', n: 3 } */
export function streakOf(results: string[]): { kind: string; n: number } | undefined {
  const last = results[results.length - 1];
  if (!last) return undefined;
  let n = 0;
  for (let i = results.length - 1; i >= 0 && results[i] === last; i--) n++;
  return { kind: last, n };
}

/** one athlete's page: bio, season line, career line, game log, honours (ESPN athlete overview + gamelog) */
export interface PlayerPage {
  league: string;
  id: string;
  name: string;
  headshot?: string;
  jersey?: string;
  pos?: string;
  /** "G", "QB" … (used for the league comparison pool) */
  posAbbr?: string;
  team?: { id?: string; name: string; short?: string; logo?: string; color?: string; alt?: string };
  active?: boolean;
  /** "6' 8"", "230 lbs", "27", "Ljubljana, Slovenia", draft, experience … */
  bio: { label: string; value: string }[];
  /** the headline numbers of the current season, with the player's league rank when ESPN gives one */
  headline: { label: string; value: string; rank?: string; n?: number }[];
  headlineTitle?: string;
  /** season / career rows over shared columns */
  table?: { columns: string[]; rows: { label: string; values: string[] }[] };
  /** recent games, newest first; `chart` is the index of the column that drives the bar chart */
  gamelog?: { columns: string[]; chart: number; games: { id: string; date: string; opp: string; oppLogo?: string; home: boolean; result?: string; score?: string; values: string[]; n: number }[] };
  awards: { name: string; count?: string }[];
  note?: { headline: string; text?: string };
  news: SportNewsItem[];
  next?: { id: string; start: string; opp: string; home: boolean; broadcast?: string };
  /** how the player's numbers stand against the league's qualified players (only when ESPN's league table lists the player) */
  vsLeague?: LeagueCompare;
  /** set when the photo is not ESPN's (soccer: Wikimedia Commons): author, licence and source, shown with the photo */
  photoCredit?: string;
}
/** one row per stat: the player's value, the league average, and where the player sits (percentile 0..100, 100 = best; rank of `pool`) */
export interface LeagueCompare {
  title: string;
  pool: number;
  rows: { label: string; value: string; avg: string; pct: number; rank: number; lower?: boolean }[];
}

// ---------- sports on TV (round 22): which live channels / recordings are sports, and which channel carries a game ----------
const SPORTS_WORDS = /\b(nfl|nba|wnba|mlb|nhl|mls|ncaa|ufc|mma|wwe|boxing|f1|formula ?1|nascar|indycar|motogp|golf|pga|tennis|atp|wta|soccer|rugby|cricket|premier league|la liga|bundesliga|serie a|champions league|world cup|olympics?|espn|sportscenter|sports?|racing|grand prix|playoffs?|super bowl|world series|stanley cup|march madness)\b/i;
const SPORTS_CHANNEL = /\b(espn|sports?net|sky sports|bein|dazn|nfl|nba|mlb|nhl|golf|tennis|racing|f1|ufc|wwe|fight|stadium|bally|fanduel|outdoor|motor|fox sports|cbs sports|nbc sports|tnt sports|big ten|acc network|sec network|pac-?12)/i;

interface ChanLike { id: string; name: string; number?: number | string; group?: string; programs?: { start: string; end: string; isSports?: boolean; title?: string }[] }

/** a channel is "sports" when its category says so, its name does, or what it airs now is flagged / named as sports */
export function isSportsChannel(c: ChanLike, now = Date.now()): boolean {
  if (c.group && /sport/i.test(c.group)) return true;
  if (SPORTS_CHANNEL.test(c.name)) return true;
  return (c.programs ?? []).some((p) => Date.parse(p.start) <= now && Date.parse(p.end) > now && (p.isSports || SPORTS_WORDS.test(p.title ?? '')));
}
/** a recording / timer is sports by its title, or because it was taped from a sports channel */
export function isSportsRecording(r: { title: string; episode?: string; channelName?: string }, channelIsSports = false): boolean {
  return channelIsSports || SPORTS_WORDS.test(`${r.title} ${r.episode ?? ''}`) || SPORTS_CHANNEL.test(r.channelName ?? '');
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
/** the channel that carries a game, from ESPN's "ESPN, ABC" style broadcast string: first network that matches a channel by name */
export function channelForBroadcast<T extends ChanLike>(broadcast: string | undefined, channels: T[]): T | undefined {
  if (!broadcast) return undefined;
  for (const net of broadcast.split(/,|\/| and |&/).map((x) => norm(x)).filter((x) => x.length >= 3)) {
    const hit = channels.find((c) => norm(c.name) === net) ?? channels.find((c) => norm(c.name).startsWith(net) && !/news|deportes|plus|\+/i.test(c.name)) ?? channels.find((c) => norm(c.name).includes(net) && !/news|deportes/i.test(c.name));
    if (hit) return hit;
  }
  return undefined;
}

// ---------- league pages (round 26): theme, stat leaders ----------
export interface LeagueTheme { a: string; b: string; tagline: string }
const THEME: Record<string, LeagueTheme> = {
  nfl: { a: '#013369', b: '#d50a0a', tagline: 'Every snap, every Sunday' },
  nba: { a: '#1d428a', b: '#c8102e', tagline: 'Hardwood, highlights and the race to June' },
  mlb: { a: '#041e42', b: '#bf0d3e', tagline: 'Pitch by pitch, the long season' },
  nhl: { a: '#0b2a4a', b: '#6cb4ee', tagline: 'Fast, physical, Stanley Cup bound' },
  wnba: { a: '#c8102e', b: '#ff7a1a', tagline: 'The best women’s basketball on the planet' },
  'eng.1': { a: '#3d195b', b: '#00ff85', tagline: 'Twenty clubs, one title' },
  'usa.1': { a: '#0a2240', b: '#e4002b', tagline: 'Major League Soccer' },
  'esp.1': { a: '#8a1538', b: '#ffb400', tagline: 'La Liga' },
  'ger.1': { a: '#c8102e', b: '#111111', tagline: 'Bundesliga' },
  'ita.1': { a: '#024494', b: '#12a5a8', tagline: 'Serie A' },
  'fra.1': { a: '#091c3e', b: '#dae025', tagline: 'Ligue 1' },
  'uefa.champions': { a: '#0a1a4d', b: '#4f7bff', tagline: 'Europe’s biggest nights' },
  'uefa.europa': { a: '#f26a00', b: '#1b1b2f', tagline: 'UEFA Europa League' },
  'mex.1': { a: '#006847', b: '#ce1126', tagline: 'Liga MX' },
  'college-football': { a: '#7a1f1f', b: '#d4a017', tagline: 'Saturdays in the fall' },
  'mens-college-basketball': { a: '#1a3a7a', b: '#ff6a13', tagline: 'Madness starts in November' },
  'womens-college-basketball': { a: '#4a1e6e', b: '#ff6a13', tagline: 'Women’s college hoops' },
  f1: { a: '#e10600', b: '#15151e', tagline: 'Twenty-four rounds at the limit' },
  'nascar-premier': { a: '#f2c200', b: '#1a1a1a', tagline: 'Cup Series' },
  irl: { a: '#0b4f9c', b: '#e4002b', tagline: 'IndyCar Series' },
  ufc: { a: '#d20a0a', b: '#111111', tagline: 'Fight cards and rankings' },
  pga: { a: '#0d5c2e', b: '#b7d84b', tagline: 'PGA Tour' },
  atp: { a: '#1a5a2c', b: '#c9e265', tagline: 'ATP Tour' },
  wta: { a: '#5b2a86', b: '#c9e265', tagline: 'WTA Tour' },
  '267979': { a: '#0a2a5e', b: '#e30613', tagline: 'Premiership Rugby' },
  '180659': { a: '#0c3b2e', b: '#e8c547', tagline: 'The Six Nations' },
  '164205': { a: '#1a1f5c', b: '#c9a227', tagline: 'Rugby World Cup' },
  '3': { a: '#00493a', b: '#f4b400', tagline: 'National Rugby League' },
  olympics: { a: '#0081c8', b: '#f4c300', tagline: 'Five rings, one world' },
};
export const leagueTheme = (id: string): LeagueTheme => THEME[id] ?? { a: '#26324a', b: '#4aa3ff', tagline: '' };

export interface LeaderRow { athleteId?: string; rank: number; name: string; headshot?: string; team?: string; teamLogo?: string; teamId?: string; value: string }
export interface LeaderBoard { key: string; label: string; rows: LeaderRow[] }
export interface LeagueLeaders { league: string; boards: LeaderBoard[]; season?: string }
export interface LeaderDef { key: string; label: string; cat: string; stat: string }
const D = (label: string, cat: string, stat: string): LeaderDef => ({ key: `${cat}.${stat}`, label, cat, stat });
/** which stat boards a league page shows (ESPN byathlete category.stat names); soccer reads the core API instead */
export function leaderDefs(league: League): LeaderDef[] {
  switch (league.id) {
    case 'nba': case 'wnba': case 'mens-college-basketball': case 'womens-college-basketball':
      return [D('Points', 'offensive', 'avgPoints'), D('Rebounds', 'general', 'avgRebounds'), D('Assists', 'offensive', 'avgAssists'), D('Steals', 'defensive', 'avgSteals'), D('Blocks', 'defensive', 'avgBlocks')];
    case 'nfl': case 'college-football':
      return [D('Passing yards', 'passing', 'passingYards'), D('Rushing yards', 'rushing', 'rushingYards'), D('Receiving yards', 'receiving', 'receivingYards'), D('Total touchdowns', 'scoring', 'totalTouchdowns'), D('Sacks', 'defensive', 'sacks'), D('Tackles', 'defensive', 'totalTackles')];
    case 'nhl':
      return [D('Points', 'offensive', 'points'), D('Goals', 'offensive', 'goals'), D('Assists', 'offensive', 'assists'), D('Saves', 'defensive', 'saves')];
    case 'mlb':
      return [D('Home runs', 'batting', 'homeRuns'), D('Hits', 'batting', 'hits'), D('RBI', 'batting', 'RBIs'), D('Stolen bases', 'batting', 'stolenBases'), D('Strikeouts', 'pitching', 'strikeouts'), D('Wins', 'pitching', 'wins')];
    default:
      return [];
  }
}

// ---------- channels for a league (round 27): which live channels show it ----------
/**
 * Channels whose own NAME is this league's (or its sport's dedicated channel): only these are listed for the league on
 * their name alone. A general network (ESPN, ABC, TNT, Peacock …) carries every sport, so it is listed only when it
 * broadcasts one of today's games or is airing this league right now — an NBA page used to list every channel with
 * "espn", "abc" or "nbc" in its name, ABC News and MSNBC included.
 */
const OWN_CHANNEL: Record<string, string[]> = {
  nba: ['nba', 'nba tv'],
  wnba: ['wnba'],
  nfl: ['nfl', 'red zone', 'redzone'],
  mlb: ['mlb'],
  nhl: ['nhl'],
  'college-football': ['sec network', 'acc network', 'big ten', 'btn', 'espnu', 'college football'],
  'mens-college-basketball': ['sec network', 'acc network', 'big ten', 'btn', 'espnu', 'college basketball'],
  'womens-college-basketball': ['sec network', 'acc network', 'big ten', 'btn', 'espnu', 'college basketball'],
  f1: ['f1', 'formula 1', 'formula one', 'sky sports f1'],
  'nascar-premier': ['nascar'],
  irl: ['indycar'],
  ufc: ['ufc', 'fight network', 'combat', 'dazn'],
  pga: ['golf', 'pga'],
  atp: ['tennis'],
  wta: ['tennis'],
  'eng.1': ['premier league', 'sky sports premier', 'nbc sports'],
  'usa.1': ['mls'],
  'esp.1': ['laliga', 'la liga'],
  'ger.1': ['bundesliga'],
  'ita.1': ['serie a'],
  'fra.1': ['ligue 1', 'ligue1'],
  'uefa.champions': ['champions league'],
  'uefa.europa': ['europa league'],
  'mex.1': ['liga mx', 'tudn'],
};
const wordRe = (ws: string[]) => (ws.length ? new RegExp(`\\b(?:${ws.map((w) => w.replace(/[^a-z0-9 ]/gi, '').trim().replace(/ +/g, '\\s+')).filter(Boolean).join('|')})\\b`, 'i') : /$^/);
/** a title / channel name that mentions this league (short or full name, or one of its own channels) */
export const leagueMention = (league: League): RegExp => wordRe([league.short.toLowerCase(), league.name.toLowerCase(), ...(OWN_CHANNEL[league.id] ?? [])]);
/** a channel whose own name is this league's (NBA TV, NFL Network, Premier League TV): everything it airs counts */
export const leagueOwnChannel = (league: League): RegExp => wordRe([league.short.toLowerCase()]);

/** the words that put a title or channel in a sport group (the sport chips on the timeline) */
export const GROUP_WORDS: Record<SportGroup, string[]> = {
  Football: ['nfl', 'football', 'red zone', 'redzone', 'super bowl'],
  Basketball: ['nba', 'wnba', 'basketball', 'hoops'],
  Baseball: ['mlb', 'baseball', 'world series'],
  Hockey: ['nhl', 'hockey', 'stanley cup'],
  Soccer: ['soccer', 'mls', 'premier league', 'la liga', 'laliga', 'bundesliga', 'serie a', 'ligue 1', 'champions league', 'europa league', 'liga mx', 'futbol', 'fifa', 'world cup'],
  Racing: ['f1', 'formula 1', 'formula one', 'nascar', 'indycar', 'motogp', 'racing', 'grand prix', 'rally'],
  Combat: ['ufc', 'mma', 'boxing', 'wwe', 'fight', 'wrestling', 'bellator'],
  'Golf & Tennis': ['golf', 'pga', 'tennis', 'atp', 'wta', 'wimbledon', 'us open'],
  College: ['ncaa', 'college', 'big ten', 'sec network', 'acc network', 'espnu', 'march madness'],
  Rugby: ['rugby', 'six nations', 'premiership rugby', 'nrl', 'super rugby', 'rugby world cup'],
};
export const groupMention = (g: SportGroup): RegExp => wordRe(GROUP_WORDS[g]);

/** channels that carry this league: the league's own channels, the networks of today's games, and a channel airing the league now */
export function channelsForLeague<T extends ChanLike>(league: League, channels: T[], gameBroadcasts: (string | undefined)[], now = Date.now()): { c: T; why: 'game' | 'league' | 'airing' }[] {
  const own = wordRe(OWN_CHANNEL[league.id] ?? [league.short.toLowerCase()]);
  // what a title must mention to count as this league airing: its short name / full name / own channel words
  const mention = wordRe([league.short.toLowerCase(), league.name.toLowerCase(), ...(OWN_CHANNEL[league.id] ?? [])]);
  const airing = (c: T) => (c.programs ?? []).find((p) => Date.parse(p.start) <= now && Date.parse(p.end) > now);
  const out = new Map<string, { c: T; why: 'game' | 'league' | 'airing' }>();
  for (const b of gameBroadcasts) {
    const c = channelForBroadcast(b, channels);
    if (c) out.set(c.id, { c, why: 'game' });
  }
  for (const c of channels) {
    if (out.has(c.id)) continue;
    const a = airing(c);
    if (own.test(c.name)) out.set(c.id, { c, why: 'league' });
    else if (a && mention.test(a.title ?? '') && (isSportsChannel(c, now) || own.test(a.title ?? ''))) out.set(c.id, { c, why: 'airing' });
  }
  const rank = { game: 0, airing: 1, league: 2 } as const;
  return [...out.values()].sort((a, b) => rank[a.why] - rank[b.why] || Number(!!airing(b.c)) - Number(!!airing(a.c)) || a.c.name.localeCompare(b.c.name)).slice(0, 24);
}

// ---------- Formula 1 season analytics (round 29): Jolpica (Ergast successor) through the BFF ----------
export interface F1Driver { id: string; code: string; name: string; team: string; color: string; points: number; wins: number; podiums: number; /** cumulative points after each completed round */ progression: number[] }
export interface F1Result { pos: string; grid: number; driver: string; code: string; team: string; color: string; time: string; fastest?: string; /** 1 = the race's fastest lap (Jolpica FastestLap.rank) */ flRank?: number; points: number; status: string; /** places gained from the grid (negative = lost) */ delta: number }
export interface F1Season {
  season: string;
  rounds: F1Round[];
  drivers: F1Driver[];
  /** the latest completed race, in finishing order */
  last?: { round: number; name: string; circuit: string; locality: string; date: string; results: F1Result[] };
  constructors: { name: string; color: string; points: number; wins: number; /** cumulative points after each completed round (race + sprint) */ progression?: number[] }[];
}
/** one weekend session, start as an ISO instant (UTC) from the Jolpica schedule */
export interface F1Session { key: 'fp1' | 'fp2' | 'fp3' | 'sq' | 'sprint' | 'quali' | 'race'; name: string; start: string }
export interface F1Round { round: number; name: string; short: string; date: string; circuit: string; country: string; done: boolean; /** race start (ISO, UTC) when the schedule gives a time */ start?: string; locality?: string; lat?: number; lng?: number; sessions?: F1Session[] }
