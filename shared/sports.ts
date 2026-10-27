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
  L('soccer', 'uefa.europa', 'Europa League', 'UEFA Europa League', 'Soccer'),
  L('soccer', 'mex.1', 'Liga MX', 'Mexican Liga MX', 'Soccer'),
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
  olympics: { a: '#0081c8', b: '#f4c300', tagline: 'Five rings, one world' },
};
export const leagueTheme = (id: string): LeagueTheme => THEME[id] ?? { a: '#26324a', b: '#4aa3ff', tagline: '' };

export interface LeaderRow { rank: number; name: string; headshot?: string; team?: string; teamLogo?: string; teamId?: string; value: string }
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
const CH_WORDS: Record<string, string> = {
  nba: 'nba|tnt|espn|abc|nbc|peacock|prime|bally|nba tv|spectrum sportsnet|fanduel',
  wnba: 'wnba|espn|abc|cbs|ion|nba tv|prime',
  nfl: 'nfl|red zone|redzone|espn|abc|cbs|fox|nbc|prime|nfl network|espn2|espn 2',
  mlb: 'mlb|espn|fox|tbs|apple|fs1|mlb network|bally|fanduel',
  nhl: 'nhl|espn|tnt|abc|nhl network|trutv|tbs|hockey',
  'college-football': 'espn|abc|cbs|fox|nbc|sec network|acc network|big ten|btn|fs1|espn2|cbs sports|college',
  'mens-college-basketball': 'espn|cbs|tnt|fox|fs1|sec network|acc network|big ten|btn|college',
  'womens-college-basketball': 'espn|abc|fox|fs1|sec network|acc network|big ten|btn|college',
  f1: 'f1|formula|sky sports f1|espn|abc|apple|racing|motor',
  'nascar-premier': 'nascar|fox|fs1|nbc|usa network|prime|racing|motor',
  irl: 'indycar|fox|nbc|usa network|racing|motor',
  ufc: 'ufc|espn|fight|paramount|cbs|combat|mma|dazn|wwe',
  pga: 'golf|pga|cbs|nbc|espn|usa network',
  atp: 'tennis|espn|tnt|prime|cbs|nbc',
  wta: 'tennis|espn|tnt|prime|cbs|nbc',
  'eng.1': 'premier|nbc|usa network|peacock|sky sports|bein|fox soccer|soccer|futbol|tnt|espn|cbs',
  'usa.1': 'mls|apple|fox|fs1|fs2|espn|soccer',
  'esp.1': 'laliga|la liga|espn|bein|fox soccer|soccer|futbol|movistar',
  'ger.1': 'bundesliga|espn|bein|fox soccer|soccer|futbol|sky sport',
  'ita.1': 'serie a|cbs|paramount|bein|fox soccer|soccer|futbol|dazn|sky sport',
  'fra.1': 'ligue|bein|fox soccer|soccer|futbol|canal|dazn',
  'uefa.champions': 'champions|cbs|paramount|tnt|bein|fox soccer|soccer|futbol|dazn|sky sport|bt sport',
  'uefa.europa': 'europa|cbs|paramount|tnt|bein|fox soccer|soccer|futbol|dazn|sky sport',
  'mex.1': 'liga mx|fox deportes|univision|telemundo|tudn|azteca|futbol|soccer',
};
const GENERIC_SPORT = /^(espn|abc|nbc|cbs|fox|usa|tnt|tbs)$/;
/** channels that carry this league: the league's own channels first (name or what they air now), then the networks of today's games */
export function channelsForLeague<T extends ChanLike>(league: League, channels: T[], gameBroadcasts: (string | undefined)[], now = Date.now()): { c: T; why: 'game' | 'league' | 'airing' }[] {
  const words = (CH_WORDS[league.id] ?? league.short).toLowerCase().split('|').map((w) => w.trim()).filter(Boolean);
  const nm = (c: T) => c.name.toLowerCase();
  const airing = (c: T) => (c.programs ?? []).find((p) => Date.parse(p.start) <= now && Date.parse(p.end) > now);
  const specific = words.filter((w) => !GENERIC_SPORT.test(w));
  const out = new Map<string, { c: T; why: 'game' | 'league' | 'airing' }>();
  for (const b of gameBroadcasts) {
    const c = channelForBroadcast(b, channels);
    if (c) out.set(c.id, { c, why: 'game' });
  }
  const pat = new RegExp(`\\b(${[league.short, league.name, ...(CH_WORDS[league.id] ? [] : [])].map((x) => x.toLowerCase().replace(/[^a-z0-9 ]/g, '')).filter(Boolean).join('|')})\\b`, 'i');
  for (const c of channels) {
    if (out.has(c.id)) continue;
    const a = airing(c);
    const title = (a?.title ?? '').toLowerCase();
    if (specific.some((w) => nm(c).includes(w))) out.set(c.id, { c, why: 'league' });
    else if (a && (pat.test(title) || (isSportsChannel(c, now) && specific.some((w) => title.includes(w))))) out.set(c.id, { c, why: 'airing' });
  }
  const rank = { game: 0, airing: 1, league: 2 } as const;
  return [...out.values()].sort((a, b) => rank[a.why] - rank[b.why] || Number(!!airing(b.c)) - Number(!!airing(a.c)) || a.c.name.localeCompare(b.c.name)).slice(0, 24);
}
