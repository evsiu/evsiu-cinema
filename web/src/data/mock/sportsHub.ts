// Demo data for the Sports hub: deterministic per league + day, every sport family (team match, ranked field, fight card,
// tennis draw), live / final / upcoming by the clock. Invented clubs and athletes; badges are drawn from the team colour.
import { fromMoneylines } from '../../../../shared/odds';
import { mockBasketBox, mockFootballBox, mockScoringPlays, mockTeamInjuries, mockTeamStatGroups, mockTrack } from './sportsB4';
import { mockQuiet } from './quiet';
import { mockCutout } from '../../components/sportsArtMock';
import type { Recording, Timer } from '../../../../shared/types';
import { channelForBroadcast, teamKey as keyOf, leagueById, rankingColumns, rankingKind, type RankingKind, type League, leaderDefs, type PlayerPage, type RosterPlayer, standingColumns, type LeagueLeaders, type FieldEntry, type GameState, type Scoreboard, type SportGame, type SportNewsItem, type SportSide, type Standings, type TeamPage } from '../../../../shared/sports';

export const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
export const rng = (seed: string) => {
  let a = hash(seed);
  return () => ((a = (Math.imul(a ^ (a >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 4294967296);
};

export type T = [name: string, abbr: string, color: string];
const GENERIC: T[] = [
  ['Harbor City', 'HAR', '1d6fa5'], ['Summit Peaks', 'SUM', '7a3fb0'], ['Ironworks', 'IRN', '8a8f98'], ['Cedar Falls', 'CED', '2f8f4e'], ['Redwood Rangers', 'RWD', 'b3392f'], ['Lakeshore Gulls', 'LAK', '2a9fb8'],
  ['Prairie Hawks', 'PRH', 'c98a1a'], ['Granite State', 'GRN', '4b5563'], ['Copper Canyon', 'COP', 'b8602a'], ['Bayview Pilots', 'BAY', '1f4e8c'], ['Northgate', 'NTG', '23704f'], ['Riverside Kings', 'RIV', 'a1275a'],
  ['Foxhollow', 'FOX', 'd2641e'], ['Stonebridge', 'STB', '5b6b7b'],
];
const POOLS: Record<string, T[]> = {
  nba: [['Boston Comets', 'BOS', '1f7a4d'], ['Brooklyn Wardens', 'BKN', '333333'], ['Chicago Gales', 'CHI', 'c8102e'], ['Denver Summit', 'DEN', '0e2240'], ['Golden Bay Mariners', 'GSB', '1d428a'], ['Houston Orbit', 'HOU', 'ce1141'], ['Miami Surge', 'MIA', '98002e'], ['Phoenix Dunes', 'PHX', '5f259f'], ['Seattle Rain', 'SEA', '00653a'], ['Toronto Frost', 'TOR', '753bbd']],
  nfl: [['Austin Armadillos', 'AUS', 'bf5700'], ['Boston Minutemen', 'BOM', '002244'], ['Chicago Packers', 'CHP', '0b162a'], ['Denver Elk', 'DNV', 'fb4f14'], ['Kansas City Scouts', 'KCS', 'e31837'], ['Miami Tide', 'MIT', '008e97'], ['Seattle Orcas', 'SEO', '002244'], ['Tampa Corsairs', 'TPA', 'd50a0a']],
  mlb: [['Boston Lanterns', 'BLN', 'bd3039'], ['Chicago Lakers', 'CLK', '0e3386'], ['Houston Rockets', 'HRK', 'eb6e1f'], ['LA Sunbirds', 'LAS', '005a9c'], ['New York Skyliners', 'NYS', '0c2340'], ['Seattle Mariners', 'SEM', '005c5c'], ['St. Louis Rivermen', 'STL', 'c41e3a'], ['Texas Wranglers', 'TXW', '003278']],
  nhl: [['Boston Bruisers', 'BBR', 'fcb514'], ['Colorado Avalanche', 'COL', '6f263d'], ['Dallas Stars', 'DAL', '006847'], ['Edmonton Forge', 'EDM', 'fc4c02'], ['Montreal Voyageurs', 'MTL', 'af1e2d'], ['New Jersey Pines', 'NJP', 'ce1126'], ['Toronto Maples', 'TML', '00205b'], ['Vegas Aces', 'VGA', 'b4975a']],
  'eng.1': [['Arsenal Gunners', 'ARS', 'ef0107'], ['Chelsea Blues', 'CHE', '034694'], ['Liverpool Reds', 'LIV', 'c8102e'], ['Manchester Sky', 'MCI', '6cabdd'], ['Newcastle Magpies', 'NEW', '241f20'], ['Spurs', 'TOT', '132257'], ['Villa', 'AVL', '670e36'], ['Brighton Seagulls', 'BHA', '0057b8']],
};
/** the NFL and NBA pools padded with the generic clubs to 24 (two 12-team conferences) for the tables that need a whole league: standings and the league team statistics */
export const teamsPadded = (league: string): T[] => { const base = teamsFor(league); return league === 'nfl' || league === 'nba' ? [...base, ...GENERIC.filter((g) => !base.some((b) => b[1] === g[1]))].slice(0, 24) : base; };
export const teamsFor = (league: string): T[] => POOLS[league] ?? POOLS[league === 'usa.1' || league.endsWith('.1') ? 'eng.1' : ''] ?? GENERIC;
/** a crest picture as an inline SVG for most clubs; every third has no logo URL at all (the feed does not always have one), so the badge fallback is exercised too */
const crest = (t: T) => (hash(t[1]) % 3 === 0 ? undefined : `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="19" fill="#${t[2]}"/><path d="M8 24l12-14 12 14z" fill="#fff" opacity=".85"/></svg>`)}`);
const side = (t: T, score?: number, record?: string, winner?: boolean): SportSide => ({ name: t[0], short: t[1], color: t[2], teamId: t[1], logo: crest(t), score: score == null ? undefined : String(score), record, winner });

const DRIVERS = ['M. Halvorsen', 'C. Ferrante', 'L. Okafor', 'J. Lind', 'S. Moreau', 'A. Tanaka', 'R. Castellan', 'P. Novak', 'E. Duarte', 'T. Whitfield', 'K. Brandt', 'N. Alvarez', 'D. Kessler', 'F. Oyelaran', 'H. Sato', 'B. Lindqvist'];
const FLAGS = ['usa', 'gbr', 'fra', 'esp', 'ger', 'ita', 'jpn', 'bra', 'aus', 'can', 'mon', 'ned'];
const flagUrl = (c: string) => `https://a.espncdn.com/i/teamlogos/countries/500/${c}.png`;

const stateAt = (startMs: number, durMs: number, now: number): GameState => (now < startMs ? 'pre' : now < startMs + durMs ? 'in' : 'post');
const DUR: Record<string, number> = { football: 3.4, basketball: 2.5, baseball: 3.1, hockey: 2.6, soccer: 2, racing: 2.2, golf: 96, mma: 4, tennis: 3 };

function clockDetail(sport: string, state: GameState, start: number, now: number, r: () => number): string {
  if (state === 'pre') return new Date(start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (state === 'post') return sport === 'soccer' ? 'FT' : 'Final';
  const frac = Math.min(0.99, (now - start) / ((DUR[sport] ?? 2.5) * 3600_000));
  if (sport === 'basketball' || sport === 'football') return `Q${Math.min(4, 1 + Math.floor(frac * 4))} ${Math.floor(r() * 12)}:${String(Math.floor(r() * 60)).padStart(2, '0')}`;
  if (sport === 'hockey') return `P${Math.min(3, 1 + Math.floor(frac * 3))} ${Math.floor(r() * 20)}:${String(Math.floor(r() * 60)).padStart(2, '0')}`;
  if (sport === 'baseball') return `${r() > 0.5 ? 'Top' : 'Bot'} ${Math.min(9, 1 + Math.floor(frac * 9))}`;
  if (sport === 'soccer') return `${Math.min(90, Math.floor(frac * 95))}'`;
  return 'Live';
}

export function mockScoreboard(leagueId: string, date: string | undefined, now = Date.now()): Scoreboard {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const today = new Date(now - 5 * 3600_000).toISOString().slice(0, 10);
  const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
  const r = rng(`${l.id}:${d}`);
  const base = new Date(`${d}T17:00:00-05:00`).getTime();
  // a quiet day (mockQuiet): nothing is in progress today, whatever the clock says; what would be live starts later
  const quiet = mockQuiet() && d === today;
  const games: SportGame[] = [];
  if (l.kind === 'match') {
    const pool = [...teamsFor(l.id)];
    // the mock college-hoops league runs a tournament: round notes by day so the Bracket view has something to show
    const dayOff = Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400_000);
    const round = l.id === 'mens-college-basketball' && dayOff >= -3 && dayOff <= 3 ? [['Round of 16', 4], ['Round of 16', 4], ['Quarterfinal', 2], ['Quarterfinal', 2], ['Semifinal', 1], ['Semifinal', 1], ['National Championship', 1]][dayOff + 3] as [string, number] : undefined;
    const n = round ? round[1] : Math.min(Math.floor(pool.length / 2), l.sport === 'football' ? 4 : 5);
    for (let i = 0; i < n; i++) {
      const a = pool.splice(Math.floor(r() * pool.length), 1)[0]!;
      const h = pool.splice(Math.floor(r() * pool.length), 1)[0]!;
      const start0 = base + i * 75 * 60_000 + Math.floor(r() * 3) * 900_000;
      const start = quiet && stateAt(start0, (DUR[l.sport] ?? 2.5) * 3600_000, now) === 'in' ? Math.round((now + (1.5 + i * 0.5) * 3600_000) / 900_000) * 900_000 : start0;
      const st = d < today ? 'post' : d > today ? 'pre' : stateAt(start, (DUR[l.sport] ?? 2.5) * 3600_000, now);
      const hi = l.sport === 'basketball' ? 112 : l.sport === 'football' ? 27 : l.sport === 'baseball' ? 6 : l.sport === 'hockey' ? 4 : 3;
      // basketball and football finish in real-looking ranges (a 7-point NBA final looked wrong beside the new score-track modules)
      const pts = () => (l.sport === 'basketball' ? 84 + Math.round(r() * 40) : l.sport === 'football' ? 6 + Math.round(r() * 34) : Math.round(r() * hi));
      const sa = pts(), sh = pts();
      const rec = () => `${Math.floor(r() * 9)}-${Math.floor(r() * 9)}`;
      games.push({
        id: `${l.id}-${d}-${i}`, name: `${a[0]} at ${h[0]}`, start: new Date(start).toISOString(), state: st, detail: clockDetail(l.sport, st, start, now, r), venue: `${h[0].split(' ')[0]} Arena`, broadcast: ['ESPN', 'ABC', 'TNT', 'NBC', 'Peacock'][i % 5],
        sides: [side(a, st === 'pre' ? undefined : sa, rec(), st === 'post' ? sa > sh : undefined), side(h, st === 'pre' ? undefined : sh, rec(), st === 'post' ? sh >= sa : undefined)],
        headline: st === 'post' ? `${sh >= sa ? h[0] : a[0]} close it out ${Math.max(sa, sh)}–${Math.min(sa, sh)}` : undefined,
        ...(round ? { note: round[0], postseason: true } : {}),
      });
    }
  } else if (l.kind === 'field') {
    const st = d < today ? 'post' : d > today ? 'pre' : quiet ? 'pre' : 'in';
    const names = DRIVERS.map((n, i) => ({ n, f: FLAGS[(i * 5 + hash(l.id)) % FLAGS.length]! }));
    const order = names.sort(() => r() - 0.5);
    const field: FieldEntry[] = order.map((o, i) => ({ pos: i + 1, name: o.n, athleteId: String(300000 + DRIVERS.indexOf(o.n)), flag: flagUrl(o.f), headshot: mockCutout(o.n), value: st === 'pre' ? undefined : l.sport === 'golf' ? (i - 12 < 0 ? String(i - 12) : i === 12 ? 'E' : `+${i - 12}`) : i === 0 ? 'Leader' : `+${(i * 2.3 + r()).toFixed(1)}s` }));
    games.push({ id: `${l.id}-${d}`, name: l.sport === 'golf' ? 'Harbor Classic · Round 3' : l.sport === 'racing' ? 'Grand Prix of the Prairie' : 'Championship', start: new Date(base).toISOString(), state: st, detail: st === 'in' ? (l.sport === 'golf' ? 'Round 3' : 'Lap 41/57') : st === 'post' ? 'Final' : 'Sun 2:00 PM', venue: 'Prairie Motorsport Park', broadcast: 'Apple TV', field: st === 'pre' ? order.map((o, i) => ({ pos: i + 1, name: o.n, flag: flagUrl(o.f) })) : field });
  } else {
    const names = [...DRIVERS];
    const bouts: SportGame[] = Array.from({ length: l.sport === 'mma' ? 6 : 4 }, (_, i) => {
      const a = names.splice(Math.floor(r() * names.length), 1)[0]!;
      const b = names.splice(Math.floor(r() * names.length), 1)[0]!;
      const st: GameState = d < today ? 'post' : d > today ? 'pre' : i < 2 ? 'post' : i === 2 && !quiet ? 'in' : 'pre';
      const w = r() > 0.5;
      const mk = (n: string, win: boolean): SportSide => ({ name: n, short: n, flag: flagUrl(FLAGS[hash(n) % FLAGS.length]!), headshot: mockCutout(n), winner: st === 'post' ? win : undefined, record: l.sport === 'mma' ? `${10 + (hash(n) % 14)}-${hash(n) % 4}-0` : undefined, sets: l.sport === 'tennis' && st !== 'pre' ? ['6', '4', st === 'post' ? '7' : '2'] : undefined });
      return { id: `${l.id}-${d}-b${i}`, name: l.sport === 'mma' ? (i === 5 ? 'Main event' : i === 4 ? 'Co-main' : 'Prelim') : "Men's Singles", start: new Date(base + i * 3600_000).toISOString(), state: st, detail: st === 'post' ? (l.sport === 'mma' ? 'KO/TKO · R2' : 'Final') : st === 'in' ? 'Live now' : new Date(base + i * 3600_000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), sides: [mk(a, w), mk(b, !w)] };
    });
    const ordered = l.sport === 'mma' ? [...bouts].reverse() : bouts;
    games.push({ id: `${l.id}-${d}`, name: l.sport === 'mma' ? 'Fight Night: Okafor vs. Lind' : 'Harbor Open', start: new Date(base).toISOString(), state: bouts.some((b) => b.state === 'in') ? 'in' : bouts.every((b) => b.state === 'post') ? 'post' : 'pre', detail: 'Card', venue: 'Meridian Arena', broadcast: 'Paramount+', bouts: ordered });
  }
  const rank = (g: SportGame) => (g.state === 'in' ? 0 : g.state === 'pre' ? 1 : 2);
  return { league: l.id, date: d, games: games.sort((a, b) => rank(a) - rank(b) || a.start.localeCompare(b.start)) };
}

/**
 * Demo recordings of games (quiet.ts mockSportsRec): in five leagues, three games of the last two days recorded, today's first live game being
 * recorded and tomorrow's first game set to record, on the channel that carries each (the mock guide's ESPN / ABC / TNT / NBC). Titled the way a
 * guide lists a game: "NBA Basketball", episode "Chicago Gales at Brooklyn Wardens".
 */
export function mockSportsDvr(now: number, channels: readonly { id: string; name: string }[]): { recordings: Recording[]; scheduled: Timer[] } {
  const recordings: Recording[] = [];
  const scheduled: Timer[] = [];
  const board = (k: number) => new Date(now - 5 * 3600_000 + k * 86_400_000).toISOString().slice(0, 10);
  const WORD: Record<string, string> = { basketball: 'Basketball', hockey: 'Hockey', football: 'Football', baseball: 'Baseball', soccer: 'Soccer' };
  for (const id of ['nba', 'nhl', 'nfl', 'mlb', 'eng.1']) {
    const l = leagueById(id)!;
    const title = `${l.short} ${WORD[l.sport] ?? ''}`.trim();
    const on = (g: SportGame) => channelForBroadcast(g.broadcast, [...channels]);
    const air = (g: SportGame) => ({ start: g.start, end: new Date(Date.parse(g.start) + (DUR[l.sport] ?? 2.5) * 3600_000).toISOString(), episode: g.name });
    const carried = (k: number) => mockScoreboard(id, board(k), now).games.filter((g) => g.sides && on(g));
    const past = [...carried(-1).filter((g) => g.state === 'post').slice(0, 2), ...carried(-2).filter((g) => g.state === 'post').slice(0, 1)];
    for (const g of past) recordings.push({ id: `rec-sx-${g.id}`, title, ...air(g), channelId: on(g)!.id, channelName: on(g)!.name, status: 'completed' });
    const live = carried(0).find((g) => g.state === 'in');
    if (live) recordings.push({ id: `rec-sx-${live.id}`, title, ...air(live), channelId: on(live)!.id, channelName: on(live)!.name, status: 'recording' });
    const next = carried(1).find((g) => g.state === 'pre');
    if (next) scheduled.push({ id: `tm-sx-${next.id}`, programId: `sx-${next.id}`, channelId: on(next)!.id, channelName: on(next)!.name, title: `${title}: ${next.name}`, start: next.start, end: air(next).end, status: 'scheduled' });
  }
  return { recordings, scheduled };
}

/**
 * the demo's networks per game (with mockSportsRec on, the Sports v2 Games list's open row): ESPN's feed names a national broadcast and,
 * for many games, each team's own (its home market). Sample markets on the demo guide's ESPN / ABC / TNT / NBC, and the networks no channel
 * of the demo carries (Peacock, ESPN+), so every kind of choice shows: "Watch on ESPN", "Watch <team> broadcast", "not in your channels".
 */
export function withMockBroadcasts(games: SportGame[]): SportGame[] {
  return games.map((g) => {
    if (!g.sides || !g.broadcast || g.broadcasts) return g;
    const i = Number(g.id.split('-').pop()) || 0;
    const extra: { market: string; names: string[] }[] =
      i % 5 === 0 ? [{ market: 'home', names: ['NBC'] }] : i % 5 === 1 ? [{ market: 'national', names: ['ESPN+'] }] : i % 5 === 4 ? [{ market: 'away', names: ['ABC'] }] : [];
    return { ...g, broadcasts: [{ market: 'national', names: [g.broadcast] }, ...extra] };
  });
}

/** a ranking table for the leagues ESPN publishes rankings for (golf FedExCup, tennis, UFC divisions) */
function mockRankings(l: League, kind: RankingKind): Standings {
  const columns = rankingColumns(kind);
  const r = rng(`rk:${l.id}`);
  const mkRows = (n: number, vals: (i: number) => Record<string, string>) => Array.from({ length: n }, (_, i) => {
    const nm = DRIVERS[i % DRIVERS.length]!;
    const id = `${l.id}-${i + 1}`;
    return { rank: i + 1, teamId: id, team: { name: nm, short: nm, teamId: id, flag: flagUrl(FLAGS[(i * 5 + 1) % FLAGS.length]!) } as SportSide, values: vals(i), ...(kind === 'tennis' && i % 4 === 1 ? { move: 1 } : {}) };
  });
  if (kind === 'golf') return { league: l.id, columns, groups: [{ name: 'FedExCup 2026', rows: mkRows(16, (i) => ({ cupPoints: String(4900 - i * 230 - Math.floor(r() * 40)), wins: String(Math.max(0, 3 - (i >> 2))), topTen: String(12 - (i >> 1)), events: String(20 + (i % 5)) })) }] };
  if (kind === 'tennis') return { league: l.id, columns, groups: [{ name: `${l.short} Rankings`, rows: mkRows(20, (i) => ({ points: (9550 - i * 410).toLocaleString('en-US'), trend: i % 4 === 1 ? '+1' : '–' })) }] };
  return { league: l.id, columns, groups: ['Pound for Pound', 'Heavyweight', 'Lightweight'].map((name) => ({ name, rows: mkRows(10, (i) => ({ record: `${24 - i}-${3 + (i >> 1)}-0`, defenses: String(Math.max(0, 3 - i)) })) })) };
}

/** the teams a `?mockFollow=1` viewer follows: the home side of the first game today in four leagues (keys as the app stores them, `league:teamId`) */
export function mockFollowedTeams(now = Date.now()): string[] {
  const out: string[] = [];
  for (const id of ['nba', 'nhl', 'mlb', 'nfl']) {
    const g = mockScoreboard(id, undefined, now).games.find((x) => x.sides);
    const k = keyOf(id, g?.sides?.[1]?.teamId);
    if (k) out.push(k);
  }
  return out;
}

export function mockStandings(leagueId: string): Standings {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const rk = rankingKind(l);
  if (rk) return mockRankings(l, rk);
  if (!l.standings) return { league: l.id, columns: [], groups: [] };
  const columns = standingColumns(l.sport);
  const r = rng(`st:${l.id}`);
  // the NFL and NBA tables are padded to two 12-team conferences (the playoff picture needs seven / ten seeds a side); other leagues keep their small pool
  const pool = teamsPadded(l.id);
  const half = Math.ceil(pool.length / 2);
  // a table that reads like a real one in mid-December: every team has played about as many games (the NFL 14, the NBA 25 or 26, a finished
  // MLB season, soccer 15), a tie counts half a win in the Pct, games behind never goes below nought, the point / goal difference follows
  // the record, and a streak fits it (an unbeaten team is on a winning one)
  const played = l.sport === 'football' ? 14 : l.sport === 'basketball' ? 25 : l.sport === 'baseball' ? 162 : l.sport === 'hockey' ? 31 : 15;
  const sign = (n: number) => (n > 0 ? `+${n}` : String(n));
  const mk = (ts: T[]) => {
    const recs = ts.map((t) => {
      const g = played + (l.sport === 'basketball' || l.sport === 'hockey' ? Math.floor(r() * 2) : 0);
      const skill = 0.18 + r() * 0.64;
      const tie = l.sport === 'soccer' ? Math.floor(r() * 5) : l.id === 'nfl' && r() < 0.15 ? 1 : 0; // (college football has had no ties since 1996)
      const otl = l.sport === 'hockey' ? Math.floor(r() * 5) : 0;
      const w = Math.max(0, Math.min(g - tie - otl, Math.round((g - tie - otl) * skill + (r() - 0.5) * 2)));
      const lo = g - tie - otl - w;
      const pct = (w + (l.sport === 'football' ? tie / 2 : 0)) / Math.max(1, w + lo + (l.sport === 'football' ? tie : 0));
      const pts = l.sport === 'hockey' ? w * 2 + otl : w * 3 + tie;
      const diff = Math.round((pct - 0.5) * (l.sport === 'soccer' ? 30 : l.sport === 'football' ? 160 : l.sport === 'basketball' ? 220 : 120) + (r() - 0.5) * (l.sport === 'soccer' ? 8 : 30));
      return { t, w, lo, tie, otl, pct, pts, diff };
    }).sort((x, y) => (l.sport === 'soccer' || l.sport === 'hockey' ? y.pts - x.pts || y.diff - x.diff : y.pct - x.pct || y.w - x.w)); // the order the table shows: Pts for soccer / hockey, otherwise Pct (highest first)
    const lead = recs[0]!;
    return recs.map(({ t, w, lo, tie, otl, pct, pts, diff }, i) => {
      const winning = lo === 0 || (w > 0 && r() < pct);
      const streak = `${winning ? 'W' : 'L'}${1 + Math.floor(r() * Math.min(4, winning ? w : lo))}`;
      const gb = (lead.w - w + lo - lead.lo) / 2;
      const vals: Record<string, string> = { wins: String(w), losses: String(lo), ties: String(tie), gamesPlayed: String(w + lo + tie + otl), winPercent: pct.toFixed(3).replace(/^0/, ''), gamesBehind: i === 0 ? '–' : gb <= 0 ? '–' : String(gb.toFixed(1).replace(/\.0$/, '')), streak, pointDifferential: sign(diff), points: String(pts), otLosses: String(otl), pts: String(w * 25 + tie * 3) };
      const note = l.sport === 'soccer' ? (i < 2 ? { label: 'Champions League', color: '81d6ac' } : i === 2 ? { label: 'Europa League', color: '4a9fe0' } : i >= ts.length - 1 ? { label: 'Relegation', color: 'ff7f7f' } : undefined) : undefined;
      const w10 = Math.max(0, Math.min(10, Math.round(pct * 10 + (r() - 0.5) * 3)));
      const l10 = l.sport === 'soccer' || l.sport === 'football' ? undefined : `${w10}-${10 - w10}`;
      return { rank: i + 1, ...(l.sport === 'football' || l.sport === 'basketball' ? { seed: i + 1 } : {}), teamId: t[1], team: side(t), values: Object.fromEntries(columns.map((c) => [c.key, vals[c.key] ?? '–'])), ...(note ? { note } : {}), ...(l10 ? { l10 } : {}) };
    });
  };
  const groups = l.sport === 'soccer' ? [{ name: l.short, rows: mk(pool) }] : [{ name: l.sport === 'football' ? 'AFC' : 'East', rows: mk(pool.slice(0, half)) }, { name: l.sport === 'football' ? 'NFC' : 'West', rows: mk(pool.slice(half)) }];
  return { league: l.id, columns, groups };
}

export function mockSportsNews(leagueId: string, now = Date.now()): SportNewsItem[] {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const t = teamsFor(l.id);
  const lines = [
    `${t[0]![0]} extend win streak behind a dominant second half`, `Injury report: ${t[1]![0]} star questionable for the weekend`, `Power rankings: who's climbing and who's slipping in the ${l.short}`,
    `${t[2]![0]} rookie turns heads with a record-setting debut`, `Trade talk heats up around the ${l.short} deadline`, `Five things we learned from this week in the ${l.short}`,
  ];
  return lines.map((h, i) => ({ id: `${l.id}-n${i}`, headline: h, summary: 'A quick read on what changed this week and what to watch next.', published: new Date(now - (i + 1) * 2.4 * 3600_000).toISOString(), byline: 'evsiu Sports Desk' }));
}

export function mockLeaders(leagueId: string): LeagueLeaders {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const pool = teamsFor(l.id);
  const defs = l.sport === 'soccer' ? [{ key: 'goalsLeaders', label: 'Goals', cat: '', stat: '' }, { key: 'assistsLeaders', label: 'Assists', cat: '', stat: '' }] : leaderDefs(l);
  // each category's leader at a believable figure for mid-December (a finished season for MLB), the next four a little behind:
  // [the leader's figure, the usual gap to the next, decimals]
  const SCALE: Record<string, [number, number, number]> = {
    avgPoints: [32.4, 1.1, 1], avgRebounds: [12.8, .6, 1], avgAssists: [10.6, .55, 1], avgSteals: [2.2, .14, 1], avgBlocks: [3.1, .28, 1],
    passingYards: [3984, 125, 0], rushingYards: [1388, 70, 0], receivingYards: [1406, 72, 0], totalTouchdowns: [17, 1.2, 0], sacks: [14.5, 1, 1], totalTackles: [131, 6, 0],
    points: [47, 3, 0], goals: [24, 2, 0], assists: [33, 2, 0], saves: [812, 38, 0],
    homeRuns: [54, 4, 0], hits: [211, 7, 0], RBIs: [138, 6, 0], stolenBases: [62, 5, 0], strikeouts: [268, 11, 0], wins: [19, 1, 0],
    goalsLeaders: [16, 1.3, 0], assistsLeaders: [10, 1, 0],
  };
  const fmt = (n: number, dp: number) => (dp ? n.toFixed(dp) : Math.round(n).toLocaleString('en-US'));
  const boards = defs.map((d, di) => {
    const r = rng(`ld:${l.id}:${d.key}`);
    const [top, gap, dp] = SCALE[d.stat || d.key] ?? [24, 1.5, 0];
    let v = top * (0.94 + r() * 0.12);
    return { key: d.key, label: d.label, rows: Array.from({ length: 5 }, (_, i) => { if (i) v = Math.max(0, v - gap * (0.4 + r() * 1.2)); const t = pool[Math.floor(r() * pool.length)]!; const nm = `${'JMTDKAR'[(i + di) % 7]}. ${['Okafor', 'Lind', 'Halvorsen', 'Ferrante', 'Moreau', 'Tanaka', 'Castellan'][(i * 3 + di) % 7]}`; return { athleteId: mockPlayerId(nm), rank: i + 1, name: nm, team: t[1], teamId: t[1], value: fmt(v, dp) }; }) };
  });
  return { league: l.id, boards };
}

// ---------- game page demo ----------
import type { F1Season, GameDetail, LeaderPair, StatPair, TimelineItem } from '../../../../shared/sports';

export const NAMES = ['J. Okafor', 'M. Lind', 'T. Halvorsen', 'D. Ferrante', 'K. Moreau', 'A. Tanaka', 'R. Castellan', 'P. Novak', 'E. Duarte', 'S. Whitfield', 'B. Brandt', 'C. Alvarez'];

export function mockGameDetail(leagueId: string, id: string, now = Date.now()): GameDetail {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  // an id ending "~in" asks for that game as if it were in progress (demo and tests: whether a game is live otherwise depends on the clock);
  // a game that has not started yet, or stands 0-0, gets a 2-1 so far (a 0-0 left the match timeline and the scoring plays empty, depending on the day)
  const forceLive = id.endsWith('~in');
  if (forceLive) id = id.slice(0, -3);
  const date = /(\d{4}-\d{2}-\d{2})/.exec(id)?.[1];
  const found = mockScoreboard(l.id, date, now).games.find((g) => g.id === id) ?? mockScoreboard(l.id, date, now).games[0]!;
  const game: SportGame = forceLive ? { ...found, state: 'in', detail: l.sport === 'baseball' ? 'Top 7th' : l.sport === 'football' ? 'Q3 4:12' : l.sport === 'hockey' ? 'P2 8:31' : l.sport === 'soccer' ? "67'" : l.sport === 'basketball' ? 'Q3 5:42' : found.detail, headline: undefined, sides: found.sides?.map((s, k) => ({ ...s, winner: undefined, score: found.state === 'pre' || !found.sides?.some((x) => Number(x.score) > 0) ? (k ? '1' : '2') : s.score })) as SportGame['sides'] } : found;
  const r = rng(`gd:${id}`);
  const sides = game.sides!;
  const total = sides.map((s) => Number(s.score ?? 0));
  const split = (t: number, n: number) => {
    const out: number[] = [];
    let left = t;
    for (let i = 0; i < n; i++) {
      const v = i === n - 1 ? left : Math.min(left, Math.round((t / n) * (0.6 + r() * 0.8)));
      out.push(v);
      left -= v;
    }
    return out;
  };
  const n = l.sport === 'soccer' ? 2 : l.sport === 'baseball' ? 9 : l.sport === 'hockey' ? 3 : 4;
  const lab = (i: number) => (l.sport === 'soccer' ? (i === 0 ? '1st' : '2nd') : l.sport === 'baseball' ? String(i + 1) : l.sport === 'hockey' ? `P${i + 1}` : `Q${i + 1}`);
  const detail: GameDetail = { league: l.id, game, info: { venue: game.venue, broadcast: game.broadcast, attendance: game.state === 'pre' ? undefined : `${(14000 + Math.floor(r() * 40000)).toLocaleString('en-US')}`, officials: ['A. Rivera', 'M. Chen', 'D. Osei'] } };
  // outdoor sports only: the BFF adds `venue.weather` (Open-Meteo) to the payload; indoor games carry none
  if (l.sport === 'baseball' || l.sport === 'football' || l.sport === 'soccer') {
    const conds = ['clear', 'rain', 'snow', 'storm', 'partly', 'fog', 'cloudy'];
    const labels: Record<string, string> = { clear: 'Clear sky', rain: 'Rain', snow: 'Snow', storm: 'Thunderstorm', partly: 'Partly cloudy', fog: 'Fog', cloudy: 'Overcast' };
    const cond = conds[Math.floor(r() * conds.length)]!;
    (detail as unknown as { venue: unknown }).venue = { name: game.venue ?? 'Stadium', roof: 'open', weather: { cond, intensity: 2, icy: false, isDay: r() > 0.35, label: labels[cond], tempF: 38 + Math.round(r() * 50), windMph: 2 + Math.round(r() * 18), precipIn: 0, at: Date.now(), source: 'open-meteo', attribution: 'Weather data by Open-Meteo.com' } };
  }
  if (game.state !== 'pre') detail.periods = { labels: [...Array.from({ length: n }, (_, i) => lab(i)), 'T'], rows: sides.map((s, i) => ({ side: s, scores: split(total[i]!, n).map(String), total: s.score })) };
  const stat = (label: string, base: number, pct = false): StatPair => {
    const a = Math.round(base * (0.7 + r() * 0.6)), b = Math.round(base * (0.7 + r() * 0.6));
    return { label, away: pct ? `${a}%` : String(a), home: pct ? `${b}%` : String(b), awayN: a, homeN: b };
  };
  detail.statsLabel = game.state === 'pre' ? 'Season averages' : 'Team stats';
  detail.stats = l.sport === 'soccer' ? [stat('Possession', 50, true), stat('Shots', 12), stat('Shots on target', 5), stat('Corners', 5), stat('Fouls', 11), stat('Yellow cards', 2)]
    : l.sport === 'basketball' ? [stat('Field goal %', 46, true), stat('3-point %', 36, true), stat('Rebounds', 44), stat('Assists', 24), stat('Steals', 8), stat('Turnovers', 13)]
    : l.sport === 'football' ? [stat('Total yards', 340), stat('Passing yards', 230), stat('Rushing yards', 110), stat('1st downs', 20), stat('Turnovers', 1), stat('Time of possession', 30)]
    : l.sport === 'hockey' ? [stat('Shots on goal', 30), stat('Power play %', 20, true), stat('Hits', 22), stat('Faceoff %', 50, true), stat('Takeaways', 6)]
    : [stat('Hits', 8), stat('Runs', 5), stat('Errors', 1), stat('Strikeouts', 8), stat('Walks', 3)];
  const perf = (i: number, line: string): LeaderPair['away'] => ({ athleteId: mockPlayerId(NAMES[(i * 3 + hash(id)) % NAMES.length]!), name: NAMES[(i * 3 + hash(id)) % NAMES.length]!, pos: ['G', 'F', 'QB', 'WR', 'C', 'P'][i % 6], headshot: mockCutout(NAMES[(i * 3 + hash(id)) % NAMES.length]!), line });
  detail.leaders = (l.sport === 'basketball' ? ['Points', 'Rebounds', 'Assists'] : l.sport === 'football' ? ['Passing yards', 'Rushing yards', 'Receiving yards'] : l.sport === 'soccer' ? ['Goals', 'Shots', 'Saves'] : l.sport === 'hockey' ? ['Goals', 'Assists', 'Saves'] : ['Hits', 'Home runs', 'Strikeouts']).map((label, i) => ({ label, away: perf(i, `${10 + Math.floor(r() * 25)} ${label.toLowerCase()}`), home: perf(i + 5, `${10 + Math.floor(r() * 25)} ${label.toLowerCase()}`) }));
  if (game.state !== 'pre') {
    detail.boxscore = l.sport === 'basketball' ? sides.map((s, k) => ({ team: s, groups: [mockBasketBox(s.short, total[k]!, r)] }))
      : l.sport === 'football' ? sides.map((s) => ({ team: s, groups: mockFootballBox(s.short, r) }))
      : sides.map((s, k) => ({ team: s, groups: [{ label: 'Skaters', columns: ['MIN', 'PTS', 'REB', 'AST'], rows: NAMES.slice(k * 5, k * 5 + 5).map((nm) => ({ athleteId: mockPlayerId(nm), name: nm, pos: 'F', values: [String(18 + Math.floor(r() * 18)), String(Math.floor(r() * 28)), String(Math.floor(r() * 12)), String(Math.floor(r() * 9))] })), totals: ['240', s.score ?? '0', '44', '24'] }] }));
    // basketball / football: every scoring change on one clock (the lead tracker), and the scoring plays that go with it
    const track = l.sport === 'basketball' || l.sport === 'football' ? mockTrack(l.id, [total[0]!, total[1]!], r, game.state, game.detail) : undefined;
    if (track) detail.track = track;
    let p = 0.5;
    detail.winProb = Array.from({ length: 80 }, () => (p = Math.max(0.03, Math.min(0.97, p + (r() - 0.5) * 0.12))));
    if (game.state === 'post') detail.winProb[79] = total[1]! >= total[0]! ? 1 : 0;
    let a = 0, h = 0;
    const tl: TimelineItem[] = [];
    const evs = Math.min(total[0]! + total[1]!, 14);
    for (let i = 0; i < evs; i++) {
      const home = r() > 0.5;
      const pts = l.sport === 'basketball' ? 2 + Math.floor(r() * 2) : 1;
      if (home) h += pts; else a += pts;
      tl.push({ id: `e${i}`, clock: l.sport === 'soccer' || l.sport.startsWith('rugby') ? `${5 + i * 6}'` : `${11 - (i % 12)}:${String(10 + i * 3).padStart(2, '0')}`, period: String(1 + Math.floor((i / evs) * n)), text: `${NAMES[i % NAMES.length]} ${l.sport === 'soccer' ? 'scores' : l.sport === 'basketball' ? `makes ${pts}-pt shot` : 'scores'}`, side: home ? 'home' : 'away', score: `${a}–${h}`, scoring: true, kind: l.sport === 'soccer' ? 'goal' : undefined });
    }
    if (track) tl.splice(0, tl.length, ...mockScoringPlays(track, sides[0].short, sides[1].short, l.id, r));
    detail.timeline = tl;
    // demo extras for the redesigned page (generated, like the rest of the mock): scoring markers on the win-probability line, every play, the live situation
    detail.winProbMarks = tl.map((t, i) => { const idx = Math.min(79, Math.round(((i + 1) / (tl.length + 1)) * 79)); return { at: idx / 79, wp: detail.winProb![idx]!, side: t.side, text: t.text, clock: t.clock, period: t.period, score: t.score }; });
    const filler = ['Defensive rebound', 'Turnover', 'Foul called', 'Missed shot', 'Substitution', 'Timeout'];
    detail.allPlays = tl.flatMap((t, i) => [{ id: `f${i}a`, clock: t.clock, period: t.period, text: `${NAMES[(i + 3) % NAMES.length]} ${filler[i % filler.length]!.toLowerCase()}`, side: t.side === 'home' ? 'away' as const : 'home' as const, scoring: false }, { id: `f${i}b`, clock: t.clock, period: t.period, text: `${NAMES[(i + 5) % NAMES.length]} ${filler[(i + 2) % filler.length]!.toLowerCase()}`, scoring: false }, t]);
    if (game.state === 'in') detail.live = { lastPlay: detail.allPlays[detail.allPlays.length - 1], situation: l.sport === 'baseball' ? ['1-2 count, 1 out', 'Runners on 1st, 3rd'] : l.sport === 'football' ? ['2nd & 7 at SEA 31'] : undefined };
    // demo shot locations (generated, in the same coordinate system as ESPN's)
    if (l.sport === 'hockey') {
      detail.shots = { kind: 'hockey', points: Array.from({ length: 44 }, (_, i) => {
        const side = i % 2 ? 'home' as const : 'away' as const;
        const made = r() > 0.78;
        const x = (side === 'away' ? 1 : -1) * (55 + r() * 40);
        const y = (r() - 0.5) * 60;
        return { id: `s${i}`, x, y, side, made, result: made ? 'goal' as const : r() > 0.5 ? 'save' as const : 'miss' as const, text: 'Shot', period: String(1 + (i % 3)), clock: '5:00' };
      }) };
    }
    if (l.sport === 'basketball') {
      // located shots across every zone (at the rim, paint, mid-range, corner three, above the break), in the feed's feet: x across 0..50, y up from the baseline
      detail.shots = { kind: 'basketball', points: Array.from({ length: 84 }, (_, i) => {
        const side = i % 2 ? 'home' as const : 'away' as const;
        const z = r();
        let x: number, y: number, value: number, p: number;
        if (z < 0.3) { x = 25 + (r() - 0.5) * 7; y = 3 + r() * 4; value = 2; p = 0.64; }
        else if (z < 0.42) { x = 25 + (r() - 0.5) * 14; y = 9 + r() * 9; value = 2; p = 0.42; }
        else if (z < 0.58) { const a = r() * Math.PI; const d = 10 + r() * 11; x = 25 + Math.cos(a) * d; y = 5.25 + Math.sin(a) * d; value = 2; p = 0.4; }
        else if (z < 0.68) { x = r() > 0.5 ? 1.5 + r() * 1.5 : 47 + r() * 1.5; y = 1 + r() * 12; value = 3; p = 0.39; }
        else { const a = (0.18 + r() * 0.64) * Math.PI; const d = 24.5 + r() * 3; x = 25 + Math.cos(a) * d; y = 5.25 + Math.sin(a) * d; value = 3; p = 0.35; }
        const made = r() < p;
        return { id: `s${i}`, x: Math.max(0.5, Math.min(49.5, x)), y: Math.max(0.5, y), side, made, result: made ? 'make' as const : 'miss' as const, value, text: 'Shot', period: String(1 + (i % 4)), clock: '5:00' };
      }) };
    }
    // demo situation / drive / shot-position data for the per-sport centrepieces (generated, same shapes as the normaliser's)
    if (l.sport === 'baseball' && game.state === 'in') detail.bases = { outs: 1, balls: 2, strikes: 1, bases: [true, false, true], batter: 'R. Alvarado', pitcher: 'L. Hendricks', side: 'away' };
    if (l.sport === 'football') {
      const kinds = ['td', 'punt', 'fg', 'turnover', 'punt', 'td', 'fg', 'punt', 'td', 'turnover'] as const;
      detail.drives = kinds.map((k, i) => {
        const start = 15 + Math.floor(r() * 40);
        const gain = k === 'td' ? 100 - start : k === 'fg' ? Math.min(100 - start - 8, 35 + Math.floor(r() * 20)) : Math.floor(r() * 25);
        return { id: `dr${i}`, side: i % 2 ? 'home' as const : 'away' as const, period: 1 + Math.floor(i / 3), start, end: start + gain, plays: 3 + Math.floor(r() * 9), yards: gain, time: `${1 + Math.floor(r() * 5)}:${String(10 + Math.floor(r() * 49))}`, result: k === 'td' ? 'TD' : k === 'fg' ? 'FG' : k === 'punt' ? 'PUNT' : 'INT', kind: k, scoring: k === 'td' || k === 'fg' };
      });
      if (game.state === 'in') detail.ball = { side: 'home', progress: 62, down: 2, distance: 7, text: '2nd & 7 at SEA 31' };
    }
    if (l.sport === 'soccer') {
      const res = ['goal', 'on', 'off', 'block', 'on', 'off', 'off', 'goal', 'block', 'on', 'on', 'off'] as const;
      detail.soccerShots = res.map((rs, i) => ({ id: `ss${i}`, side: i % 2 ? 'home' as const : 'away' as const, result: rs, x: 70 + r() * 27, y: 20 + r() * 60, minute: 4 + i * 7, clock: `${4 + i * 7}'`, player: NAMES[i % NAMES.length] }));
    }
  }
  detail.info.broadcasts = game.broadcast ? [game.broadcast, 'ESPN+'] : ['ESPN+'];
  const pa = 0.3 + r() * 0.4;
  const ml = (p: number) => Math.round(p >= 0.5 ? -(p / (1 - p)) * 100 : ((1 - p) / p) * 100);
  const formOf = () => Array.from({ length: 5 }, () => (r() > 0.45 ? 'W' : 'L'));
  detail.matchup = { prob: { away: pa, home: 1 - pa, source: 'projection' }, odds: { provider: 'Demo book', line: `${sides[1].short} -${(1 + Math.floor(r() * 9) + 0.5).toFixed(1)}`, total: 210 + Math.floor(r() * 20) + 0.5, mlAway: ml(pa), mlHome: ml(1 - pa) }, form: { away: formOf(), home: formOf() }, series: { summary: `${sides[1].short} lead the season series 1-0`, games: [{ date: 'Oct 14', text: `${sides[1].short} 112, ${sides[0].short} 104` }] } };
  {
    const f = fromMoneylines(ml(Math.min(0.95, 1 - pa + 0.023)), ml(Math.min(0.95, pa + 0.023))); // each side priced a little over its chance: the margin the page reports
    const line = -(1 + Math.floor(r() * 9) + 0.5);
    const tline = 210 + Math.floor(r() * 20) + 0.5;
    detail.odds = { provider: 'Demo book', asOf: now - Math.floor(r() * 4) * 60_000, spread: { line, homePrice: 1.91, awayPrice: 1.91 }, total: { line: tline, overPrice: 1.91, underPrice: 1.91 }, ...(f ?? {}), movement: { spread: { open: line + 1, now: line }, total: { open: tline - 2, now: tline }, moneyline: { open: { home: -135, away: 115 }, now: { home: -150, away: 128 } } } };
    detail.winProbSeries = { source: game.state === 'pre' ? 'predictor' : 'live', asOf: now, points: detail.winProb?.length ? detail.winProb : [1 - pa], predictor: { home: 1 - pa, away: pa } };
  }
  detail.recap = game.state === 'post' ? { headline: game.headline ?? `${sides[1].name} finish strong`, summary: 'A late run decided it after a back-and-forth middle stretch.' } : undefined;
  return detail;
}

/** a demo team page: the team's last results and next fixtures against the rest of the league's pool */
export function mockTeamPage(leagueId: string, id: string, now = Date.now()): TeamPage {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const pool = teamsFor(l.id);
  const me = pool.find((t) => t[1] === id) ?? pool[0]!;
  const others = pool.filter((t) => t !== me);
  const r = rng(`team:${l.id}:${me[1]}`);
  const games: SportGame[] = [];
  let w = 0;
  let lo = 0;
  for (let i = -6; i <= 4; i++) {
    const opp = others[Math.floor(r() * others.length)]!;
    const start = now + i * 3 * 86400_000 + Math.floor(r() * 6) * 3600_000;
    const state: GameState = i < 0 ? 'post' : 'pre';
    const home = r() > 0.5;
    const a = Math.floor(80 + r() * 40);
    const b = Math.floor(80 + r() * 40);
    const mine = home ? a : b;
    const theirs = home ? b : a;
    if (state === 'post') mine > theirs ? w++ : lo++;
    const mineSide = side(me, state === 'post' ? mine : undefined, undefined, state === 'post' ? mine > theirs : undefined);
    const oppSide = side(opp, state === 'post' ? theirs : undefined, undefined, state === 'post' ? theirs > mine : undefined);
    const sides: [SportSide, SportSide] = home ? [oppSide, mineSide] : [mineSide, oppSide];
    games.push({ id: String(900000 + hash(`${me[1]}${i}`) % 90000), name: `${sides[0].name} at ${sides[1].name}`, start: new Date(start).toISOString(), state, detail: state === 'post' ? 'Final' : new Date(start).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), broadcast: ['ESPN', 'ABC', 'TNT', 'NBC', 'Peacock'][(i + 6) % 5], sides });
  }
  const roster: RosterPlayer[] = Array.from({ length: 12 }, (_, i) => ({ id: mockPlayerId(NAMES[i % NAMES.length]!), name: NAMES[i % NAMES.length]!.replace(/^(\w)\./, (_m, c: string) => `${c}.`), jersey: String(3 + i * 4), pos: (POS[l.sport]?.abbr ?? ['G', 'F', 'C'])[i % 3], ...(i % 5 === 4 ? {} : { headshot: mockCutout(NAMES[i % NAMES.length]!, l.id === 'nfl' ? undefined : undefined) }), ...(i === 6 ? { status: 'Day-To-Day' } : {}), age: 20 + ((i * 3) % 14), height: `6' ${(i * 5) % 11}"`, weight: `${190 + i * 6} lbs` }));
  const TS: Record<string, string[][]> = {
    baseball: [['Runs', '4.8', '6th'], ['Home runs', '1.3', '9th'], ['Batting avg', '.254', '11th'], ['ERA', '3.92', '7th'], ['Strikeouts', '8.9', '4th'], ['OPS', '.741', '8th']],
    hockey: [['Goals', '3.1', '8th'], ['Goals against', '2.8', '5th'], ['Power play %', '22.4', '10th'], ['Penalty kill %', '81.3', '12th'], ['Shots', '31.2', '6th'], ['Save %', '.912', '9th']],
    soccer: [['Goals', '1.9', '4th'], ['Goals against', '1.1', '3rd'], ['Possession %', '56.2', '5th'], ['Shots', '14.1', '6th'], ['Pass %', '86.4', '4th'], ['Corners', '5.8', '9th']],
    football: [['Points', '24.1', '9th'], ['Pass yards', '231.0', '12th'], ['Rush yards', '118.4', '7th'], ['Sacks', '2.6', '5th'], ['Takeaways', '1.4', '10th'], ['Third down %', '41.2', '11th']],
    rugby: [['Points', '28.4', '2nd'], ['Tries', '3.6', '2nd'], ['Conversions', '2.8', '3rd'], ['Penalties', '1.9', '5th'], ['Tackles', '142.0', '4th'], ['Lineout win %', '88.1', '3rd']],
  };
  const teamStats = (TS[l.sport] ?? [['Points', '112.4', '5th'], ['Rebounds', '44.1', '12th'], ['Assists', '26.8', '3rd'], ['Steals', '7.9', '9th'], ['Blocks', '5.2', '14th'], ['FG%', '47.6', '4th']]).map(([label, value, rank]) => ({ label: label!, value: value!, rank }));
  const doneGames = games.filter((g) => g.state === 'post');
  const results = {
    items: doneGames.map((g) => { const m = g.sides!.find((x) => x.short === me[1])!; const o = g.sides!.find((x) => x !== m)!; const margin = Number(m.score) - Number(o.score); return { id: g.id, date: g.start, opp: o.short, home: g.sides![1] === m, result: (margin > 0 ? 'W' : margin < 0 ? 'L' : 'D') as 'W' | 'L' | 'D', score: `${m.score}-${o.score}`, margin }; }),
    streak: { kind: 'W' as const, n: 2 },
  };
  return { league: l.id, id: me[1], name: me[0], short: me[1], color: me[2], alt: pool[(pool.indexOf(me) + 7) % pool.length]![2], venue: `${me[0].split(' ')[0]} Arena`, record: `${w + 20}-${lo + 14}`, standing: '3rd in the division', games, roster, coach: 'A. Whitfield', teamStats, teamStatsAll: mockTeamStatGroups(l.id, me[1]), teamStatsSource: 'core' as const, injuries: mockTeamInjuries(l.id, me[1], now).items, results };
}


/** the demo's positions per sport (team roster and player page) */
const POS: Record<string, { names: string[]; abbr: string[] }> = {
  baseball: { names: ['Pitcher', 'Catcher', 'Outfielder'], abbr: ['P', 'C', 'OF'] },
  hockey: { names: ['Center', 'Winger', 'Defenseman'], abbr: ['C', 'W', 'D'] },
  soccer: { names: ['Forward', 'Midfielder', 'Defender'], abbr: ['FW', 'MF', 'DF'] },
  football: { names: ['Quarterback', 'Receiver', 'Linebacker'], abbr: ['QB', 'WR', 'LB'] },
  rugby: { names: ['Fly-half', 'Centre', 'Prop'], abbr: ['FH', 'C', 'PR'] },
  'rugby-league': { names: ['Halfback', 'Centre', 'Prop'], abbr: ['HB', 'C', 'PR'] },
};
/** the demo's season columns, base values, headline picks (label, column index), game-log columns and the charted one, per sport; basketball keeps the original arrays */
const PSTAT: Record<string, { cols: string[]; base: number[]; head: [string, number][]; gl: string[]; chart: number; unit: string }> = {
  baseball: { cols: ['GP', 'AB', 'H', 'HR', 'RBI', 'AVG', 'OPS'], base: [140, 520, 140, 24, 78, 0.268, 0.79], head: [['AVG', 5], ['HR', 3], ['RBI', 4], ['OPS', 6]], gl: ['AB', 'H', 'HR', 'RBI'], chart: 1, unit: 'game' },
  hockey: { cols: ['GP', 'G', 'A', 'PTS', '+/-', 'SOG'], base: [70, 24, 32, 56, 6, 190], head: [['Goals', 1], ['Assists', 2], ['Points', 3], ['+/-', 4]], gl: ['G', 'A', 'SOG'], chart: 1, unit: 'night' },
  soccer: { cols: ['GP', 'G', 'A', 'SH', 'SOT', 'YC'], base: [30, 14, 8, 70, 31, 3], head: [['Goals', 1], ['Assists', 2], ['Shots', 3], ['On target', 4]], gl: ['G', 'A', 'SH'], chart: 0, unit: 'match' },
  football: { cols: ['GP', 'CMP', 'ATT', 'YDS', 'TD', 'INT'], base: [16, 330, 510, 3900, 27, 10], head: [['Yards', 3], ['TD', 4], ['INT', 5], ['Cmp', 1]], gl: ['C/ATT', 'YDS', 'TD'], chart: 1, unit: 'game' },
  rugby: { cols: ['GP', 'T', 'CON', 'PEN', 'PTS', 'TKL'], base: [14, 6, 22, 14, 91, 120], head: [['Points', 4], ['Tries', 1], ['Conv', 2], ['Tackles', 5]], gl: ['T', 'PTS', 'TKL'], chart: 1, unit: 'match' },
};
PSTAT['rugby-league'] = PSTAT['rugby']!;
// ---------- player page demo ----------
export const mockPlayerId = (name: string) => String(100000 + (hash(`pl:${name}`) % 800000));
export function mockPlayerPage(leagueId: string, id: string, now = Date.now()): PlayerPage {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const pool = teamsFor(l.id);
  const name = NAMES.find((n) => mockPlayerId(n) === id) ?? NAMES[hash(id) % NAMES.length]!;
  const r = rng(`player:${l.id}:${id}`);
  const team = pool[hash(id) % pool.length]!;
  const stat = (base: number) => (base * (0.6 + r() * 0.9)).toFixed(base < 1 ? 3 : base >= 100 ? 0 : 1);
  const sp = PSTAT[l.sport];
  const cols = sp ? sp.cols : ['GP', 'MIN', 'FG%', '3P%', 'FT%', 'REB', 'AST', 'STL', 'PTS'];
  const season = sp ? sp.base.map((b, i) => (i === 0 ? '11' : stat(b))) : ['11', stat(30), stat(45), stat(35), stat(80), stat(8), stat(6), stat(1.4), stat(24)];
  const career = sp ? sp.base.map((b, i) => (i === 0 ? '312' : stat(b * 0.95))) : ['312', stat(30), stat(45), stat(35), stat(80), stat(8), stat(6), stat(1.4), stat(22)];
  const games = Array.from({ length: 16 }, (_, i) => {
    const opp = pool.filter((t) => t !== team)[Math.floor(r() * (pool.length - 1))]!;
    const win = r() > 0.4;
    const pts = Math.floor(8 + r() * 32);
    return { id: String(800000 + i + (hash(id) % 1000)), date: new Date(now - (i + 1) * 2 * 86400_000).toISOString(), opp: opp[1], home: r() > 0.5, result: win ? 'W' : 'L', score: win ? '118-104' : '99-107', values: sp ? sp.gl.map((_c, k) => String(Math.floor(r() * (k === sp.chart ? 4 : 3)))) : [String(Math.floor(24 + r() * 14)), `${Math.floor(r() * 12)}-${Math.floor(12 + r() * 10)}`, '45.0', '33.3', '80.0', String(Math.floor(r() * 12)), String(Math.floor(r() * 10)), String(Math.floor(r() * 4)), String(pts)], n: sp ? Math.floor(r() * 4) : pts };
  });
  return {
    league: l.id, id, name, headshot: mockCutout(name), jersey: `#${3 + (hash(id) % 40)}`, pos: (POS[l.sport]?.names ?? ['Guard', 'Forward', 'Center'])[hash(id) % 3], posAbbr: (POS[l.sport]?.abbr ?? ['G', 'F', 'C'])[hash(id) % 3],
    team: { id: team[1], name: team[0], short: team[1], color: team[2] }, active: true,
    bio: [{ label: 'Height', value: `6' ${hash(id) % 11}"` }, { label: 'Weight', value: `${190 + (hash(id) % 50)} lbs` }, { label: 'Age', value: String(21 + (hash(id) % 12)) }, { label: 'Born', value: 'Lisbon, Portugal' }, { label: 'Experience', value: `${1 + (hash(id) % 10)}th Season` }, { label: 'Draft', value: '2019: Rd 1, Pk 7' }],
    headline: sp ? sp.head.map(([label, k], i) => ({ label: label!, value: season[Number(k)]!, rank: ['4th', '21st', '12th', '30th'][i]!, n: Number(season[Number(k)]) })) : [{ label: 'PPG', value: season[8]!, rank: '4th', n: Number(season[8]) }, { label: 'RPG', value: season[5]!, rank: '21st', n: Number(season[5]) }, { label: 'APG', value: season[6]!, rank: '12th', n: Number(season[6]) }, { label: 'FG%', value: season[2]!, rank: '30th', n: Number(season[2]) }],
    headlineTitle: 'Regular season stats',
    table: { columns: cols, rows: [{ label: 'Regular Season', values: season }, { label: 'Career', values: career }] },
    gamelog: { columns: sp ? sp.gl : ['MIN', 'FG', 'FG%', '3P%', 'FT%', 'REB', 'AST', 'STL', 'PTS'], chart: sp ? sp.chart : 8, games },
    awards: [{ name: 'All-Star', count: '3x' }, { name: 'All-League 1st Team', count: '2x' }],
    note: { headline: sp ? `${name} had a ${sp.unit} to build on` : `${name} posted ${games[0]!.n} points over the weekend`, text: sp ? 'A steady stretch continues.' : 'A steady stretch continues for the guard.' },
    vsLeague: sp ? undefined : { title: 'vs league average', pool: 214, rows: [['PTS', season[8]!, 21.4, 91], ['REB', season[5]!, 4.6, 78], ['AST', season[6]!, 3.9, 84], ['STL', season[7]!, 0.9, 66], ['BLK', stat(0.7), 0.5, 41], ['FG%', season[2]!, 46.8, 58], ['3P%', season[3]!, 35.9, 47], ['FT%', season[4]!, 78.1, 72]].map(([label, value, _avg, pct]) => ({ label: String(label), value: String(value), avg: (Number(value) * (1.25 - 0.5 * Number(pct) / 100)).toFixed(1), pct: Number(pct), rank: Math.max(1, Math.round(214 * (1 - Number(pct) / 100))) })) },
    news: [], next: { id: '900001', start: new Date(now + 86400_000).toISOString(), opp: pool.find((t) => t !== team)![0], home: true, broadcast: 'EVS' },
    // the BFF credits a Wikimedia photo for soccer players ESPN has none for (demo line, so the page's credit is exercised)
    ...(l.sport === 'soccer' ? { photoCredit: 'Photo: Demo Photographer, CC BY-SA 4.0, Wikimedia Commons' } : {}),
  };
}


// ---- Formula 1 season (round 29) ----
export function mockF1Season(): F1Season {
  const teams: [string, string][] = [['Mercedes', '#27f4d2'], ['Ferrari', '#e8002d'], ['Red Bull', '#3671c6'], ['McLaren', '#ff8000'], ['Aston Martin', '#229971'], ['Williams', '#64c4ff']];
  const names: [string, string][] = [['Kimi Antonelli', 'ANT'], ['Charles Leclerc', 'LEC'], ['Max Verstappen', 'VER'], ['Lewis Hamilton', 'HAM'], ['Lando Norris', 'NOR'], ['George Russell', 'RUS'], ['Oscar Piastri', 'PIA'], ['Fernando Alonso', 'ALO']];
  const DAY = 86_400_000;
  const t0 = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const rounds = Array.from({ length: 12 }, (_, i) => {
    const raceMs = t0 + (i - 9) * 14 * DAY + 3 * DAY; // round 10 is three days out, round 9 eleven days back
    const sessions = [['fp1', 'Practice 1', -2 * DAY], ['fp2', 'Practice 2', -2 * DAY + 4 * 3_600_000], ['fp3', 'Practice 3', -DAY], ['quali', 'Qualifying', -DAY + 4 * 3_600_000], ['race', 'Race', 0]].map(([key, name, off]) => ({ key: key as 'race', name: String(name), start: iso(raceMs + Number(off)) }));
    return { round: i + 1, name: `Round ${i + 1} Grand Prix`, short: `R${i + 1} GP`, date: iso(raceMs).slice(0, 10), circuit: 'Mock Circuit', country: 'Mockland', done: i < 9, start: iso(raceMs), locality: 'Mocktown', lat: 45.62, lng: 9.28, sessions };
  });
  const drivers = names.map(([name, code], k) => {
    let run = 0;
    const progression = Array.from({ length: 9 }, (_, r) => (run += Math.max(0, 25 - ((k * 3 + r * (k % 3 + 1)) % 22))));
    const t = teams[k % teams.length]!;
    return { id: code.toLowerCase(), code, name, team: t[0], color: t[1], points: run, wins: Math.max(0, 5 - k), podiums: Math.max(1, 8 - k), progression };
  }).sort((a, b) => b.points - a.points);
  return {
    season: '2026', rounds, drivers,
    last: { round: 9, name: 'Mock Grand Prix', circuit: 'Mock Circuit', locality: 'Mocktown, Mockland', date: '2026-09-19', results: drivers.map((d, i) => ({ pos: String(i + 1), grid: ((i * 5 + 3) % 8) + 1, driver: d.name, code: d.code, team: d.team, color: d.color, time: i === 0 ? '1:35:16.650' : `+${(i * 6.4).toFixed(3)}`, fastest: i === 2 ? '1:39.086' : undefined, flRank: i === 2 ? 1 : undefined, points: [25, 18, 15, 12, 10, 8, 6, 4][i] ?? 0, status: 'Finished', delta: ((i * 5 + 3) % 8) + 1 - (i + 1) })) },
    constructors: teams.map(([name, color], i) => ({ name, color, points: 300 - i * 41, wins: Math.max(0, 5 - i), progression: Array.from({ length: 9 }, (_, r) => (r === 8 ? 300 - i * 41 : i === 2 && r === 7 ? 240 : Math.round(((300 - i * 41) * (r + 1)) / 9))) })), // the 3rd team led the 2nd before the last round, so one arrow each way
  };
}
