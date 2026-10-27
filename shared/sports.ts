// Sports hub model (round 21): scoreboards, standings and headlines for every league the hub covers, in ONE shape the
// UI can draw for any sport: a match between two sides (team sports, tennis, a fight), a field ranked by position
// (F1, NASCAR, golf), or a card of bouts (UFC). The server (server/src/espn.ts) normalises ESPN's public site API into
// this; the mock source builds the same shapes. Nothing is stored: scoreboards are cached for seconds, standings for minutes.

export type SportKind = 'match' | 'field' | 'card';
export type SportGroup = 'Football' | 'Basketball' | 'Baseball' | 'Hockey' | 'Soccer' | 'Racing' | 'Combat' | 'Golf & Tennis' | 'College';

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
  L('basketball', 'wnba', 'WNBA', "Women's National Basketball Association", 'Basketball'),
  L('football', 'college-football', 'College Football', 'NCAA Football', 'College'),
  L('basketball', 'mens-college-basketball', 'College Hoops', "NCAA Men's Basketball", 'College'),
  L('basketball', 'womens-college-basketball', "Women's Hoops", "NCAA Women's Basketball", 'College'),
  L('racing', 'f1', 'Formula 1', 'Formula 1', 'Racing', 'field', false),
  L('racing', 'nascar-premier', 'NASCAR', 'NASCAR Cup Series', 'Racing', 'field', false),
  L('racing', 'irl', 'IndyCar', 'IndyCar Series', 'Racing', 'field', false),
  L('mma', 'ufc', 'UFC', 'Ultimate Fighting Championship', 'Combat', 'card', false),
  L('golf', 'pga', 'PGA Tour', 'PGA Tour', 'Golf & Tennis', 'field', false),
  L('tennis', 'atp', 'ATP', 'ATP Tour', 'Golf & Tennis', 'card', false),
  L('tennis', 'wta', 'WTA', 'WTA Tour', 'Golf & Tennis', 'card', false),
];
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
  /** set-by-set scores (tennis) */
  sets?: string[];
  /** stable team id for following */
  teamId?: string;
}

export interface FieldEntry {
  pos: number;
  name: string;
  flag?: string;
  /** "−16", "1:31.204", "+4.2 s" */
  value?: string;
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
  /** sides[0] = away / first, sides[1] = home / second */
  sides?: [SportSide, SportSide];
  field?: FieldEntry[];
  /** the bouts of a card (UFC) or a tournament's matches (tennis), most important first */
  bouts?: SportGame[];
  /** a one-line story ("Newcastle dealt Crystal Palace a 2–0 defeat") */
  headline?: string;
  /** round / week / group label */
  note?: string;
}

export interface Scoreboard {
  league: string;
  date: string;
  games: SportGame[];
}

export interface StandingColumn { key: string; label: string; title: string }
export interface StandingRow { rank: number; team: SportSide; values: Record<string, string>; teamId?: string }
export interface StandingGroup { name: string; rows: StandingRow[] }
export interface Standings { league: string; columns: StandingColumn[]; groups: StandingGroup[] }

export interface SportNewsItem { id: string; headline: string; summary?: string; published: string; image?: string; url?: string; byline?: string }

/** columns by sport family; keys are ESPN stat names, read by the normaliser (and generated by the mock) */
export function standingColumns(sport: string): StandingColumn[] {
  switch (sport) {
    case 'soccer':
      return [
        { key: 'gamesPlayed', label: 'P', title: 'Played' }, { key: 'wins', label: 'W', title: 'Won' }, { key: 'ties', label: 'D', title: 'Drawn' }, { key: 'losses', label: 'L', title: 'Lost' },
        { key: 'pointDifferential', label: 'GD', title: 'Goal difference' }, { key: 'points', label: 'Pts', title: 'Points' },
      ];
    case 'hockey':
      return [{ key: 'gamesPlayed', label: 'GP', title: 'Games played' }, { key: 'wins', label: 'W', title: 'Wins' }, { key: 'losses', label: 'L', title: 'Losses' }, { key: 'otLosses', label: 'OTL', title: 'Overtime losses' }, { key: 'points', label: 'Pts', title: 'Points' }, { key: 'streak', label: 'Strk', title: 'Streak' }];
    case 'football':
      return [{ key: 'wins', label: 'W', title: 'Wins' }, { key: 'losses', label: 'L', title: 'Losses' }, { key: 'ties', label: 'T', title: 'Ties' }, { key: 'winPercent', label: 'Pct', title: 'Win percentage' }, { key: 'pointDifferential', label: 'Diff', title: 'Point differential' }, { key: 'streak', label: 'Strk', title: 'Streak' }];
    default:
      return [{ key: 'wins', label: 'W', title: 'Wins' }, { key: 'losses', label: 'L', title: 'Losses' }, { key: 'winPercent', label: 'Pct', title: 'Win percentage' }, { key: 'gamesBehind', label: 'GB', title: 'Games behind' }, { key: 'streak', label: 'Strk', title: 'Streak' }];
  }
}

/** a stable key for a followed team: "nba:30" */
export const teamKey = (league: string, teamId?: string): string | undefined => (teamId ? `${league}:${teamId}` : undefined);

// ---------- game page (round 21): the per-game "summary" ----------
export interface Performer { name: string; short?: string; headshot?: string; pos?: string; line: string }
export interface LeaderPair { label: string; away?: Performer; home?: Performer }
export interface StatPair { label: string; away: string; home: string; awayN: number; homeN: number }
export interface BoxGroup { label: string; columns: string[]; rows: { name: string; pos?: string; headshot?: string; values: string[] }[]; totals?: string[] }
export interface TimelineItem { id: string; clock: string; period?: string; text: string; side?: 'away' | 'home'; score?: string; scoring: boolean; kind?: string }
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
  timeline?: TimelineItem[];
  info: { venue?: string; attendance?: string; weather?: string; officials?: string[]; broadcast?: string };
  recap?: { headline: string; summary?: string };
}

// ---------- team page (round 22) ----------
export interface TeamPage {
  league: string;
  id: string;
  name: string;
  short: string;
  logo?: string;
  color?: string;
  /** "41-41" */
  record?: string;
  /** "3rd in Atlantic Division" */
  standing?: string;
  location?: string;
  /** results and fixtures, oldest first */
  games: SportGame[];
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
    const hit = channels.find((c) => norm(c.name).includes(net));
    if (hit) return hit;
  }
  return undefined;
}
