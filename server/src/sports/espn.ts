// Sports data for the hub (server/src/sports/espn.ts): ESPN's public site API (no key; undocumented, so every read is defensive and
// a failure just means that panel says "unavailable"). It is normalised into shared/sports.ts shapes and cached in memory for
// seconds (live scores) to minutes (standings, headlines); nothing is persisted. Market data (lines, predictor) is parsed by server/src/sports/odds.ts and only sent when the profile turned it on.
//   GET {site}/sports/{sport}/{slug}/scoreboard?dates=YYYYMMDD     games / races / cards of the day
//   GET {v2}/sports/{sport}/{slug}/standings                       conference / division tables
//   GET {site}/sports/{sport}/{slug}/news?limit=12                 headlines
import { drawPrice, parseEspnOdds, parseEspnWinProb } from './odds';
import { LEAGUES, leagueById, LIVE_MAX_STALE_MS, LIVE_TTL_MS, hasTable, rankingColumns, rankingKind, probFromMoneylines, type Matchup, standingColumns, leaderDefs, type LeagueLeaders, type LeaderBoard, type LeaderRow, type BoxGroup, type GameDetail, type ShotMapData, type ShotPoint, type PitchMapData, type PitchPoint, type TeamPage, type LeagueCompare, type PlayerPage, type RosterPlayer, type ScoreTrack, type GameState, type Performer, type StatPair, type TimelineItem, type League, type Scoreboard, type SportGame, type SportNewsItem, type SportClip, type SportSide, type Standings, type StandingGroup, type WinProbMark } from '../../../shared/sports';
import type { StandingRow } from '../../../shared/sports';
import { SwrCache as SwrCacheCtor, type SwrCache } from '../../../shared/swr';
import { gameModels } from './models/game';
import { buildTrack, type TrackPlay } from '../../../shared/score-track';
import { extraBoards } from './sportsextra';
import { ballSpot, baseSituation, footballDrives, soccerShots } from './espn-modules';
import { networkName } from '../../../shared/networks';
import { broadcastsOf, normalizeAthleteStats, normalizeByTeam, normalizeCoreTeamStats, normalizeDepth, normalizeGameLogs, normalizeSplits, runningMax, seasonYear, sliceInjuries, teamResults, venueInfoOf, withExtraColumns } from './espn-data';
import { DiskCache, politeFetch, RateLimiter, TTL_CLASS, UpstreamError } from './sports-infra';
import type { HealthBook } from './source-health';
import type { GameModels, InjuryItem, LeagueTeamStats, PlayerCareer, PlayerGameLog, PlayerSplits, TeamDepth } from '../../../shared/sports-data';
import { arr, str, espnCdn, type J } from './json-read';
import { clipFromRecord, footageCandidates, SETTLED_MS, settledClips } from './clips';
import { espnDir } from './portraits';
import { percentileRank, rankOf } from '../../../shared/percentile';
import { RUGBY_ELO, RUGBY_ELO_LEAGUES, rugbyResultsFrom, SOCCER_ELO, SOCCER_ELO_LEAGUES, soccerResultsFrom, type RugbyResult, type SoccerResult } from './models/elo';


const SITE = 'https://site.api.espn.com/apis/site/v2';
const CORE = 'https://sports.core.api.espn.com/v2/sports';
const WEB = 'https://site.web.api.espn.com/apis/common/v3/sports';
const V2 = 'https://site.api.espn.com/apis/v2';
const hex = (x: unknown): string | undefined => (typeof x === 'string' && /^[0-9a-f]{6}$/i.test(x) ? x.toLowerCase() : undefined);

const stateOf = (s: unknown): GameState => (s === 'in' ? 'in' : s === 'post' ? 'post' : 'pre');

function sideFrom(c: J, kind: 'team' | 'athlete', pre = false): SportSide {
  const t = c.team ?? {};
  const a = c.athlete ?? {};
  const record = arr(c.records).find((r) => /overall|total/i.test(`${r.name}${r.type}`))?.summary ?? arr(c.records)[0]?.summary;
  const sets = arr(c.linescores).map((l) => str(l.value != null ? Math.round(Number(l.value)) : undefined)).filter((x): x is string => !!x);
  const base: SportSide =
    kind === 'team'
      ? { name: t.displayName ?? t.name ?? '', short: t.abbreviation ?? t.shortDisplayName ?? '', logo: espnCdn(t.logo), color: hex(t.color), teamId: str(t.id) }
      : { name: a.displayName ?? a.fullName ?? '', short: a.shortName ?? a.displayName ?? '', flag: espnCdn(a.flag?.href), headshot: espnCdn(a.headshot?.href ?? a.headshot), teamId: str(a.id ?? c.id) };
  return { ...base, score: pre ? undefined : str(c.score), record: str(record), winner: c.winner === true ? true : undefined, sets: kind === 'athlete' && sets.length > 1 && c.score == null ? sets : undefined };
}

/**
 * an athlete's ESPN headshot when the scoreboard row names the athlete but carries no picture (golf leaderboards, tennis and MMA scoreboards
 * give only the id): ESPN keeps every athlete's photo at /i/headshots/<sport>/players/full/<id>.png. The URL is never shown as is: the BFF turns it
 * into the signed portrait route, which answers a missing photo with a 404 the page draws as an initials badge (sports audit, Dec 2026: the
 * Hero World Challenge podium showed initials for Scottie Scheffler, whose photo exists).
 */
const athleteIdOf = (c: J): string | undefined => { const id = str(c.athlete?.id ?? (c.type === 'athlete' ? c.id : undefined)); return id && /^\d{1,12}$/.test(id) ? id : undefined; };
export function athleteHeadshot(league: League, c: J): string | undefined {
  const id = athleteIdOf(c);
  const dir = espnDir(league.id);
  return id && dir ? `https://a.espncdn.com/i/headshots/${dir}/players/full/${id}.png` : undefined;
}

/**
 * a playoff game, by the feed's season: ESPN's postseason (type 3), the NBA / WNBA play-in ("play-in-season"), and MLS's playoff rounds
 * (their own season types, slugged "…-playoffs-…" and "mls-cup"). A college postseason is many tournaments: only the College Football
 * Playoff and the NCAA tournaments count, not every bowl or the NIT (read off past boards, 14 Dec 2026). Soccer leagues send no such season.
 */
export function isPlayoff(e: J, comp: J, league: Pick<League, 'id'>): boolean {
  const slug = String(e.season?.slug ?? '');
  if (!(e.season?.type === 3 || slug === 'post-season' || slug === 'play-in-season' || /playoffs|mls-cup/.test(slug))) return false;
  const note = String(arr(comp.notes)[0]?.headline ?? '');
  if (league.id === 'college-football') return /college football playoff/i.test(note);
  if (league.id === 'mens-college-basketball' || league.id === 'womens-college-basketball') return /men's basketball championship|ncaa women's championship/i.test(note);
  return true;
}

const networkOf = (x: unknown): string | undefined => { const n = str(x); return n ? networkName(n) : undefined; };

function gameFrom(e: J, comp: J, league: League, name?: string): SportGame | null {
  const st = comp.status ?? e.status ?? {};
  const type = st.type ?? {};
  const cs = arr(comp.competitors);
  const venue = [comp.venue?.fullName, comp.venue?.address?.city].filter(Boolean).join(' · ') || undefined;
  const broadcast = str(arr(arr(comp.broadcasts)[0]?.names).map((n) => networkName(String(n))).join(', ')) ?? str(comp.broadcast);
  const head = str(arr(comp.headlines)[0]?.shortLinkText) ?? str(arr(comp.notes)[0]?.text);
  const g: SportGame = {
    id: String(comp.id ?? e.id), name: name ?? e.name ?? '', start: comp.startDate ?? comp.date ?? e.date ?? '', state: stateOf(type.state),
    detail: str(type.shortDetail) ?? str(type.detail) ?? str(type.description) ?? '', venue, broadcast, headline: head, note: str(e.week?.number ? `Week ${e.week.number}` : arr(comp.notes)[0]?.headline),
  };
  if (isPlayoff(e, comp, league)) g.postseason = true;
  const bcs = broadcastsOf(comp);
  if (bcs.length) g.broadcasts = bcs;
  const kind = cs[0]?.type === 'athlete' ? 'athlete' : 'team';
  if (cs.length === 2) {
    const ordered = [...cs].sort((a, b) => (a.homeAway === 'away' ? -1 : b.homeAway === 'away' ? 1 : Number(a.order ?? 0) - Number(b.order ?? 0)));
    g.sides = [sideFrom(ordered[0]!, kind, g.state === 'pre'), sideFrom(ordered[1]!, kind, g.state === 'pre')];
    if (kind === 'athlete') g.sides = g.sides.map((s, i) => (s.headshot ? s : { ...s, headshot: athleteHeadshot(league, ordered[i]!) })) as [SportSide, SportSide];
    if (!g.name || kind === 'team') g.name = `${g.sides[0].name} at ${g.sides[1].name}`;
    return g;
  }
  if (cs.length > 2) {
    g.field = cs
      .map((c, i) => ({ pos: Number(c.order ?? i + 1), name: c.athlete?.displayName ?? c.team?.displayName ?? '', flag: espnCdn(c.athlete?.flag?.href), headshot: espnCdn(c.athlete?.headshot?.href ?? c.athlete?.headshot) ?? athleteHeadshot(league, c), value: str(c.score) ?? str(c.statistics?.[0]?.displayValue), athleteId: athleteIdOf(c) }))
      .filter((f) => f.name)
      .sort((a, b) => a.pos - b.pos)
      .slice(0, 40);
    return g.field.length ? g : null;
  }
  return league.kind === 'match' ? null : null;
}

/** pure: ESPN scoreboard JSON → the hub's games (tennis groupings and UFC cards become `bouts`) */
/** the matchup block of an ESPN summary: predictor / odds win chance, the line, last five per side, season series — each only if the feed has it */
export function matchupFrom(j: J, idToSide: Map<string, 'away' | 'home'>, threeWay = false): Matchup | undefined {
  const m: Matchup = {};
  const pick = arr(j.pickcenter)[0];
  const mlAway = Number(pick?.awayTeamOdds?.moneyLine ?? pick?.awayTeamOdds?.current?.moneyLine?.american);
  const mlHome = Number(pick?.homeTeamOdds?.moneyLine ?? pick?.homeTeamOdds?.current?.moneyLine?.american);
  if (pick) {
    const mlDraw = drawPrice(pick);
    const odds = { provider: str(pick.provider?.name), line: str(pick.details), total: Number.isFinite(Number(pick.overUnder)) && pick.overUnder != null ? Number(pick.overUnder) : undefined, mlAway: Number.isFinite(mlAway) ? mlAway : undefined, mlHome: Number.isFinite(mlHome) ? mlHome : undefined, ...(mlDraw !== undefined ? { mlDraw } : {}) };
    if (odds.line || odds.total != null || odds.mlAway != null) m.odds = odds;
  }
  const ph = Number(j.predictor?.homeTeam?.gameProjection), pa = Number(j.predictor?.awayTeam?.gameProjection);
  if (Number.isFinite(ph) && Number.isFinite(pa) && ph + pa > 0) m.prob = { home: ph / (ph + pa), away: pa / (ph + pa), source: 'projection' };
  else if (m.odds?.mlAway != null && m.odds.mlHome != null) {
    const p = probFromMoneylines(m.odds.mlAway, m.odds.mlHome, m.odds.mlDraw, threeWay);
    if (p) m.prob = { ...p, source: 'odds' };
  }
  const five = arr(j.lastFiveGames);
  if (five.length) {
    const form = { away: [] as string[], home: [] as string[] };
    for (const t of five) {
      const side = idToSide.get(String(t.team?.id));
      if (!side) continue;
      form[side] = arr(t.events).map((e) => String(e.gameResult ?? '').toUpperCase().slice(0, 1)).filter((x) => /[WLDT]/.test(x)).map((x) => (x === 'T' ? 'D' : x));
    }
    if (form.away.length || form.home.length) m.form = form;
  }
  const ss = arr(j.seasonseries)[0];
  const played = arr(ss?.events).filter((e) => e.statusType?.completed === true || e.status === 'post');
  if (ss && played.length) {
    const line = (e: J) => arr(e.competitors).slice().sort((a, b) => (a.homeAway === 'away' ? -1 : 1) - (b.homeAway === 'away' ? -1 : 1)).map((c) => `${c.team?.abbreviation ?? ''} ${c.score ?? ''}`.trim()).join(' – ');
    m.series = { summary: String(ss.summary || ss.shortSummary || 'Season series'), games: played.slice(0, 4).map((e) => ({ date: String(e.date ?? '').slice(0, 10), text: line(e) })) };
  }
  return m.prob || m.odds || m.form || m.series ? m : undefined;
}

export function normalizeScoreboard(j: J, league: League, date: string): Scoreboard {
  const games: SportGame[] = [];
  for (const e of arr(j.events)) {
    const comps: J[] = arr(e.groupings).length ? arr(e.groupings).flatMap((g) => arr(g.competitions).map((c) => ({ ...c, _g: g.grouping?.displayName }))) : arr(e.competitions);
    if (league.kind === 'card') {
      const bouts = comps.map((c) => gameFrom(e, c, league, c._g ? `${c._g}` : league.slug === 'ufc' ? str(c.type?.abbreviation) : undefined)).filter((x): x is SportGame => !!x && !!x.sides);
      if (!bouts.length) continue;
      // main event first (ESPN lists the prelims first); live bouts above finished ones, for a tournament
      const ordered = league.slug === 'ufc' ? [...bouts].reverse() : [...bouts].sort((a, b) => (a.state === 'in' ? -1 : 0) - (b.state === 'in' ? -1 : 0));
      const st = e.status?.type?.state ?? comps[0]?.status?.type?.state;
      const live = bouts.some((b) => b.state === 'in');
      g_push(games, { id: String(e.id), name: e.name ?? '', start: e.date ?? '', state: live ? 'in' : stateOf(st), detail: live ? 'Live now' : str(e.status?.type?.shortDetail) ?? '', venue: str(e.venues?.[0]?.fullName) ?? str(e.venue?.fullName), broadcast: ordered[0]?.broadcast, bouts: ordered.slice(0, 24), note: e.shortName });
      continue;
    }
    const c = comps[0];
    if (!c) continue;
    const g = gameFrom(e, c, league);
    if (g) games.push(g);
  }
  const rank = (g: SportGame) => (g.state === 'in' ? 0 : g.state === 'pre' ? 1 : 2);
  return { league: league.id, date, games: games.sort((a, b) => rank(a) - rank(b) || a.start.localeCompare(b.start)) };
}
const g_push = (a: SportGame[], g: SportGame) => void a.push(g);

export function normalizeStandings(j: J, league: League): Standings {
  const columns = standingColumns(league.sport);
  const groups: StandingGroup[] = [];
  const walk = (node: J, prefix: string, depth: number) => {
    const name = depth === 0 ? '' : /^20\d\d/.test(String(node.name)) || depth === 1 && !prefix && arr(node.children).length === 0 && !node.isConference && league.group === 'Soccer' ? '' : [prefix, node.name].filter(Boolean).join(' · ');
    const entries = arr(node.standings?.entries);
    if (entries.length) {
      groups.push({
        name: name || league.short,
        rows: entries
          .map((en, i) => {
            const stats: Record<string, string> = Object.fromEntries(arr(en.stats).map((s) => [s.name, s.displayValue ?? String(s.value ?? '')]));
            if (league.sport === 'racing') {
              stats.pts = stats.championshipPts ?? stats.points ?? '–';
            }
            const t = en.team ?? (en.athlete ? { ...en.athlete, logos: [], id: en.athlete.id, color: undefined } : {});
            const rank = Number(stats.rank ?? stats.playoffSeed ?? i + 1) || i + 1;
            // ESPN's own qualification band for the row ("Champions League", "Relegation") and the last-ten record where it publishes one
            const noteLabel = str(en.note?.description);
            const noteColor = hex(String(en.note?.color ?? '').replace(/^#/, ''));
            const l10 = /^\d+-\d+(-\d+)?$/.test(stats['Last Ten Games'] ?? '') ? stats['Last Ten Games'] : undefined;
            const seed = Number(stats.playoffSeed);
            return {
              rank, ...(Number.isInteger(seed) && seed > 0 && seed <= 16 ? { seed } : {}), teamId: str(t.id), team: { name: t.displayName ?? '', short: t.abbreviation ?? '', logo: espnCdn(arr(t.logos)[0]?.href) ?? espnCdn(t.logo), flag: espnCdn(t.flag?.href), color: hex(t.color), teamId: str(t.id) } as SportSide,
              values: Object.fromEntries(columns.map((c) => [c.key, stats[c.key] ?? '–'])),
              ...(noteLabel ? { note: { label: noteLabel, ...(noteColor ? { color: noteColor } : {}) } } : {}),
              ...(l10 ? { l10 } : {}),
            };
          })
          .sort((a, b) => a.rank - b.rank),
      });
    }
    for (const c of arr(node.children)) walk(c, depth === 0 ? '' : name, depth + 1);
  };
  walk(j, '', 0);
  return { league: league.id, columns, groups };
}

const athSide = (a: J): SportSide => ({ name: str(a.displayName) ?? '', short: str(a.shortName ?? a.shortname) ?? '', logo: espnCdn(a.headshot?.href ?? a.headshot), flag: espnCdn(a.flag?.href ?? a.flag), teamId: str(a.id) });

/** pure: ESPN {rankings:[{name, ranks:[{current, points, trend, recordSummary, defenses, athlete}]}]} → a ranking table (ATP / WTA: one group; UFC: pound-for-pound lists then each weight class) */
export function normalizeRankings(j: J, league: League, cap = 100): Standings {
  const kind = rankingKind(league) === 'mma' ? 'mma' : 'tennis';
  const columns = rankingColumns(kind);
  const groups: StandingGroup[] = [];
  for (const rk of arr(j.rankings)) {
    const name0 = String(rk.shortName ?? rk.name ?? '');
    if (/Champions\b/.test(name0) && !/Rankings/.test(name0)) continue; // a division's champion is #1 of its Rankings list too
    const pound = /Pound for Pound/i.test(name0);
    const name = kind === 'tennis' ? str(rk.shortName ?? rk.name) ?? league.short : pound ? name0.replace(/\s*Rankings$/, '') : (str(rk.weightClass?.text) ?? name0.replace(/\s*(Division\s*)?Rankings.*$/, '')) + (/women/i.test(String(rk.gender)) && !/women/i.test(String(rk.weightClass?.text)) ? " (Women's)" : '');
    const rows = arr(rk.ranks).slice(0, cap).map((r, i) => {
      const a = (r.athlete ?? {}) as J;
      const rank = Number(r.current) || i + 1;
      const trend = String(r.trend ?? '');
      const values: Record<string, string> = kind === 'tennis'
        ? { points: r.points != null ? Number(r.points).toLocaleString('en-US') : '–', trend: trend && trend !== '-' ? trend : '–' }
        : { record: str(r.recordSummary) ?? '–', defenses: r.defenses != null ? String(r.defenses) : '–' };
      const move = kind === 'tennis' && r.previous != null && Number(r.previous) > 0 ? Number(r.previous) - rank : undefined;
      return { rank, teamId: str(a.id), team: athSide(a), values, ...(move ? { move } : {}), ...(kind === 'mma' && rank === 1 && !pound && r.hasAccolade ? { note: { label: 'Champion', color: 'f2c14e' } } : {}) } as StandingRow;
    });
    if (rows.length) groups.push({ name, rows });
  }
  return { league: league.id, columns, groups };
}

/** pure: ESPN byathlete sorted by FedExCup points → one ranked group (the order ESPN sends is the rank) */
export function normalizeGolfCup(j: J, league: League, cap = 50): Standings {
  const columns = rankingColumns('golf');
  const names: string[] = arr(j.categories)[0]?.names ?? [];
  const ix = (n: string) => names.indexOf(n);
  const rows = arr(j.athletes).slice(0, cap).map((x, i) => {
    const t: string[] = arr(x.categories)[0]?.totals ?? [];
    const at = (n: string) => (ix(n) >= 0 ? str(t[ix(n)]) ?? '–' : '–');
    const a = (x.athlete ?? {}) as J;
    const pts = at('cupPoints');
    return { rank: i + 1, teamId: str(a.id), team: athSide(a), values: { cupPoints: pts, wins: at('wins'), topTen: at('topTenFinishes'), events: at('tournamentsPlayed') } } as StandingRow;
  });
  return { league: league.id, columns, groups: rows.length ? [{ name: `FedExCup ${str(j.currentSeason?.displayName) ?? ''}`.trim(), rows }] : [] };
}

/** pure: team id → colour (hex, no #) from ESPN's /teams list */
export function teamColors(j: J): Record<string, string> {
  const out: Record<string, string> = {};
  for (const sp of arr(j.sports)) for (const lg of arr(sp.leagues)) for (const t of arr(lg.teams)) {
    const id = str(t.team?.id);
    const c = hex(t.team?.color);
    if (id && c) out[id] = c;
  }
  return out;
}
/** pure: give standings rows that have no colour the team's colour from `colors` */
export function withTeamColors(st: Standings, colors: Record<string, string>): Standings {
  return { ...st, groups: st.groups.map((g) => ({ ...g, rows: g.rows.map((r) => (r.team.color || !r.teamId || !colors[r.teamId] ? r : { ...r, team: { ...r.team, color: colors[r.teamId] } })) })) };
}

/** pure: the first usable picture of an ESPN article. ESPN also lists generated banners whose URL carries `?templateId=espn.applewatch.awayhome.1` (a watch-face template that
 *  needs team parameters and returns an error on its own): they are skipped, and an article with only those gets no picture. */
export function newsImage(images: unknown): string | undefined {
  for (const im of arr(images)) {
    const u = espnCdn(im?.url);
    if (!u || /[?&]templateId=/i.test(u) || /applewatch/i.test(u)) continue;
    return u;
  }
  return undefined;
}

export function normalizeNews(j: J): SportNewsItem[] {
  return arr(j.articles)
    .filter((a) => a.headline && !a.premium)
    .slice(0, 12)
    .map((a) => ({ id: String(a.id ?? a.dataSourceIdentifier ?? a.headline), headline: String(a.headline), summary: str(a.description), published: str(a.published) ?? '', image: newsImage(a.images), url: str(a.links?.web?.href), byline: str(a.byline) }));
}

/** pure: ESPN team + schedule JSON → the team page (schedule scores arrive as {displayValue}, flattened for gameFrom) */
export function normalizeTeam(info: J, sched: J, league: League, id: string, now: number = Date.now()): TeamPage {
  const t = info.team ?? {};
  const events = arr(sched.events).map((e) => ({
    ...e,
    competitions: arr(e.competitions).map((c) => ({
      ...c,
      competitors: arr(c.competitors).map((k) => ({ ...k, score: k.score && typeof k.score === 'object' ? k.score.displayValue ?? k.score.value : k.score })),
    })),
  }));
  const games: SportGame[] = [];
  for (const e of events) {
    const comp = e.competitions[0];
    if (!comp) continue;
    const g = gameFrom(e, comp, league);
    if (g) games.push(g);
  }
  games.sort((a, b) => a.start.localeCompare(b.start));
  return {
    league: league.id,
    id,
    name: t.displayName ?? '',
    short: t.abbreviation ?? t.shortDisplayName ?? '',
    logo: espnCdn(arr(t.logos)[0]?.href),
    color: hex(t.color),
    alt: hex(t.alternateColor),
    // soccer teams carry no franchise venue: the ground a team plays most often at (its home) is the one that shows up in its fixtures most (two or more)
    venue: str(t.franchise?.venue?.fullName) ?? homeGround(games),
    record: str(arr(t.record?.items)[0]?.summary),
    standing: str(t.standingSummary),
    location: str(t.location),
    games: teamWindow(games, now),
  };
}

/**
 * pure: the 40 games a team page carries, centred on today: up to 20 already played and the rest from the next one on. A full season is 82 NBA /
 * NHL games (162 MLB): the old "last 40 of the season" cut kept only games from mid-January on, so in December the page's Next game card was a
 * January game and the results were empty (sports audit, Dec 2026).
 */
export function teamWindow<T extends { start: string; state?: string }>(games: T[], now: number, n = 40): T[] {
  if (games.length <= n) return games;
  // the first game not finished yet (in progress, or starting from six hours ago on); none = the season is over: the last n
  let i = games.findIndex((g) => g.state === 'in' || (g.state !== 'post' && Date.parse(g.start) >= now - 6 * 3600_000));
  if (i < 0) return games.slice(-n);
  const from = Math.max(0, Math.min(i - Math.floor(n / 2), games.length - n));
  return games.slice(from, from + n);
}

/** pure: the venue name a team's games are played at most often (at least twice), or undefined */
export function homeGround(games: { venue?: string }[]): string | undefined {
  const n = new Map<string, number>();
  for (const g of games) {
    const name = g.venue?.split(' · ')[0]?.trim();
    if (name) n.set(name, (n.get(name) ?? 0) + 1);
  }
  let best: string | undefined;
  let top = 1;
  for (const [k, v] of n) if (v > top) (best = k), (top = v);
  return best;
}

/** pure: one byathlete page (already sorted by the stat, descending) → a leaderboard of the top 5 */
export function normalizeLeaders(j: J, def: { key: string; label: string; cat: string; stat: string }): LeaderBoard {
  const cat = arr(j.categories).find((c) => c.name === def.cat);
  const idx = ((cat?.names ?? []) as string[]).indexOf(def.stat);
  const rows: LeaderRow[] = [];
  if (idx >= 0) {
    for (const a of arr(j.athletes)) {
      const ac = arr(a.categories).find((c) => c.name === def.cat);
      const v = ac?.totals?.[idx];
      const n = Number(ac?.values?.[idx]);
      if (v == null || !(n > 0)) continue;
      const at = a.athlete ?? {};
      rows.push({ athleteId: str(at.id), rank: rows.length + 1, name: String(at.displayName ?? ''), headshot: espnCdn(at.headshot?.href), team: str(at.teamShortName), teamLogo: espnCdn(arr(at.teamLogos)[0]?.href), teamId: str(at.teamId), value: String(v) });
      if (rows.length >= 5) break;
    }
  }
  return { key: def.key, label: def.label, rows };
}

/**
 * pure: ESPN's season leaders (site v3 `/leaders`) → the boards of `defs` it carries. The fallback when the byathlete feed answers with no values,
 * which is what it does for college football (every stat "-", checked 7 Dec 2026); a stat the feed has no category for gets no board.
 */
export function normalizeSiteLeaders(j: J, defs: { key: string; label: string; stat: string }[]): LeaderBoard[] {
  const cats = arr(j.leaders?.categories);
  return defs.map((d) => {
    const c = cats.find((x) => x.name === d.stat);
    const rows: LeaderRow[] = [];
    for (const l of arr(c?.leaders)) {
      const at = l.athlete ?? {};
      if (!at.displayName || l.displayValue == null || !(Number(l.value) > 0)) continue;
      rows.push({ athleteId: str(at.id), rank: rows.length + 1, name: String(at.displayName), headshot: espnCdn(at.headshot?.href), team: str(l.team?.abbreviation), teamLogo: espnCdn(arr(l.team?.logos)[0]?.href), teamId: str(l.team?.id), value: String(l.displayValue) });
      if (rows.length >= 5) break;
    }
    return { key: d.key, label: d.label, rows };
  }).filter((b) => b.rows.length);
}

/** pure: ESPN roster JSON (a flat list, or position groups for football/hockey) → players */
export function normalizeRoster(j: J): { roster: RosterPlayer[]; coach?: string } {
  const out: RosterPlayer[] = [];
  const add = (a: J, group?: string) => {
    if (!a?.id) return;
    out.push({ id: String(a.id), name: String(a.displayName ?? a.fullName ?? ''), jersey: str(a.jersey), pos: str(a.position?.abbreviation), headshot: espnCdn(a.headshot?.href), age: typeof a.age === 'number' ? a.age : undefined, height: str(a.displayHeight), weight: str(a.displayWeight), group, status: str(arr(a.injuries)[0]?.status) });
  };
  for (const g of arr(j.athletes)) {
    if (Array.isArray(g.items)) for (const a of arr(g.items)) add(a, str(g.position));
    else add(g);
  }
  const c = arr(j.coach)[0];
  return { roster: out.filter((p) => p.name), coach: c ? [c.firstName, c.lastName].filter(Boolean).join(' ') || undefined : undefined };
}

/** pure: ESPN team statistics JSON → a short list of season numbers */
export function normalizeTeamStats(j: J): { label: string; value: string; rank?: string }[] {
  const seen = new Set<string>();
  const out: { label: string; value: string; rank?: string; name?: string }[] = [];
  for (const c of arr(j.results?.stats?.categories)) {
    for (const st of arr(c.stats)) {
      const label = str(st.shortDisplayName ?? st.abbreviation ?? st.displayName);
      if (!label || seen.has(label) || st.displayValue == null) continue;
      seen.add(label);
      out.push({ label: String(st.displayName ?? label), value: String(st.displayValue), rank: str(st.rankDisplayValue), name: str(st.name) });
    }
  }
  // the headline numbers first (scoring, rebounds, passing …), then whatever else the feed lists
  const first = /^(avgPoints|points(For)?|avgRebounds|avgAssists|avgSteals|avgBlocks|fieldGoalPct|threePointPct|freeThrowPct|totalGoals|goals|goalsAgainst|saves|savePct|passingYards|rushingYards|totalYards|totalPoints|avg|battingAvg|homeRuns|ERA|OPS|runs|wins|losses)$/i;
  const rank = (x: { name?: string }) => (first.test(String(x.name ?? '')) ? 0 : 1);
  return out.map((o, i) => ({ o, i })).sort((a, b) => rank(a.o as { name?: string }) - rank(b.o as { name?: string }) || a.i - b.i).map((x) => ({ label: x.o.label, value: x.o.value, rank: x.o.rank })).slice(0, 16);
}

const numOf = (v: unknown): number => {
  const m = /-?\d+(\.\d+)?/.exec(String(v ?? ''));
  return m ? Number(m[0]) : 0;
};

/** pure: ESPN athlete + overview + gamelog JSON → the player page */
export function normalizePlayer(a: J, ov: J, gl: J, league: League, id: string): PlayerPage {
  const at = a.athlete ?? {};
  const t = at.team ?? {};
  const bio: { label: string; value: string }[] = [];
  const bi = (label: string, v: unknown) => { const x = str(v); if (x) bio.push({ label, value: x }); };
  bi('Height', at.displayHeight); bi('Weight', at.displayWeight); bi('Age', at.age); bi('Born', at.displayBirthPlace); bi('Experience', at.displayExperience); bi('Draft', at.displayDraft);
  const sum = at.statsSummary;
  const headline = arr(sum?.statistics).slice(0, 6).map((x) => ({ label: String(x.shortDisplayName ?? x.abbreviation ?? x.displayName ?? ''), value: String(x.displayValue ?? ''), rank: str(x.rankDisplayValue), n: Number(x.value) })).filter((x) => x.label && x.value);
  // the overview's statistics split: columns + one row per split (this season, career)
  const st = ov.statistics;
  const cols = arr(st?.labels).map(String);
  const rows = arr(st?.splits).map((sp) => ({ label: String(sp.displayName ?? ''), values: arr(sp.stats).map(String) })).filter((r) => r.label && r.values.length);
  // game log: the per-game stat rows joined to their event info
  const evInfo: Record<string, J> = gl.events ?? {};
  const labels = arr(gl.labels).map(String);
  const evRows: { eventId: string; stats: string[] }[] = [];
  for (const stt of arr(gl.seasonTypes).slice(0, 1)) for (const c of arr(stt.categories)) for (const e of arr(c.events)) evRows.push({ eventId: String(e.eventId), stats: arr(e.stats).map(String) });
  const chartKey = ['PTS', 'YDS', 'G', 'PTS ', 'SOG', 'H', 'HR', 'K', 'IP'].find((k) => labels.includes(k));
  const chart = Math.max(0, chartKey ? labels.indexOf(chartKey) : labels.length - 1);
  const games = evRows
    .map((r) => {
      const e = evInfo[r.eventId];
      if (!e) return null;
      const home = e.atVs !== '@';
      return { id: r.eventId, date: String(e.gameDate ?? ''), opp: String(e.opponent?.abbreviation ?? e.opponent?.displayName ?? ''), oppLogo: espnCdn(e.opponent?.logo), home, result: str(e.gameResult), score: str(e.score), values: r.stats, n: numOf(r.stats[chart]) };
    })
    .filter((g): g is NonNullable<typeof g> => !!g)
    .sort((x, y) => y.date.localeCompare(x.date))
    .slice(0, 20);
  const g0 = arr(ov.nextGame?.league?.events)[0] ?? arr(ov.nextGame?.events)[0];
  const nc = arr(g0?.competitors).find((c) => String(c.id ?? c.team?.id) !== String(t.id));
  return {
    league: league.id,
    id,
    name: String(at.displayName ?? at.fullName ?? ''),
    headshot: espnCdn(at.headshot?.href),
    jersey: str(at.displayJersey ?? (at.jersey ? `#${at.jersey}` : undefined)),
    pos: str(at.position?.displayName ?? at.position?.abbreviation),
    posAbbr: str(at.position?.abbreviation),
    team: t.id ? { id: str(t.id), name: String(t.displayName ?? ''), short: str(t.abbreviation), logo: espnCdn(arr(t.logos)[0]?.href) ?? espnCdn(t.logo), color: hex(t.color), alt: hex(t.alternateColor) } : undefined,
    active: typeof at.active === 'boolean' ? at.active : undefined,
    bio,
    headline,
    headlineTitle: str(sum?.displayName),
    table: cols.length && rows.length ? { columns: cols, rows } : undefined,
    gamelog: games.length ? { columns: labels, chart, games } : undefined,
    awards: arr(ov.awards).map((w) => ({ name: String(w.name ?? ''), count: str(w.displayCount) })).filter((w) => w.name).slice(0, 12),
    note: ov.rotowire?.headline ? { headline: String(ov.rotowire.headline), text: str(ov.rotowire.story) } : undefined,
    news: normalizeNews({ articles: arr(ov.news).slice(0, 6) }),
    next: g0?.id ? { id: String(g0.id), start: String(g0.date ?? ''), opp: String(nc?.team?.displayName ?? nc?.displayName ?? g0.name ?? ''), home: arr(g0.competitors).find((c) => String(c.id ?? c.team?.id) === String(t.id))?.homeAway === 'home', broadcast: networkOf(arr(g0.broadcasts)[0]?.media?.shortName ?? arr(g0.broadcasts)[0]?.name) } : undefined,
  };
}

// ---- player vs the league (the "radar" and mirrored bars): ESPN's league-wide qualified table, percentiles computed here ----
export interface LeaguePool { rows: { id: string; pos?: string; v: Record<string, number> }[] }
/** pure: ESPN byathlete pages → one flat row per athlete, values keyed "category.stat" */
export function normalizePool(pages: J[]): LeaguePool {
  const rows: LeaguePool['rows'] = [];
  for (const j of pages) {
    const cats = arr(j.categories);
    for (const a of arr(j.athletes)) {
      const v: Record<string, number> = {};
      arr(a.categories).forEach((c, ci) => {
        const names = arr(cats[ci]?.names);
        arr(c.values).forEach((x, i) => { if (typeof x === 'number' && names[i]) v[`${c.name}.${names[i]}`] = x; });
      });
      if (a.athlete?.id) rows.push({ id: String(a.athlete.id), pos: str(a.athlete.position?.abbreviation), v });
    }
  }
  return { rows };
}
interface CmpStat { key: string; label: string; dp?: number; lower?: boolean; perGame?: boolean }
interface CmpSpec { title: string; games: string; skipPos?: RegExp; stats: CmpStat[] }
const BASKET: CmpSpec = {
  title: 'vs league average', games: 'general.gamesPlayed',
  stats: [{ key: 'offensive.avgPoints', label: 'PTS' }, { key: 'general.avgRebounds', label: 'REB' }, { key: 'offensive.avgAssists', label: 'AST' }, { key: 'defensive.avgSteals', label: 'STL' }, { key: 'defensive.avgBlocks', label: 'BLK' }, { key: 'offensive.fieldGoalPct', label: 'FG%' }, { key: 'offensive.threePointFieldGoalPct', label: '3P%' }, { key: 'offensive.freeThrowPct', label: 'FT%' }, { key: 'offensive.avgTurnovers', label: 'TO', lower: true }],
};
const COMPARE: Record<string, CmpSpec> = {
  nba: BASKET,
  wnba: BASKET,
  nhl: {
    title: 'vs league skaters, per game', games: 'general.games', skipPos: /^G$/,
    stats: [{ key: 'offensive.goals', label: 'G/GP', perGame: true, dp: 2 }, { key: 'offensive.assists', label: 'A/GP', perGame: true, dp: 2 }, { key: 'offensive.points', label: 'PTS/GP', perGame: true, dp: 2 }, { key: 'offensive.shotsTotal', label: 'SOG/GP', perGame: true, dp: 1 }, { key: 'general.timeOnIcePerGame', label: 'TOI', dp: 1 }, { key: 'general.plusMinus', label: '+/-', dp: 0 }],
  },
  mlb: {
    title: 'vs league hitters', games: 'batting.gamesPlayed', skipPos: /^(P|SP|RP|CP)$/,
    stats: [{ key: 'batting.avg', label: 'AVG', dp: 3 }, { key: 'batting.onBasePct', label: 'OBP', dp: 3 }, { key: 'batting.slugAvg', label: 'SLG', dp: 3 }, { key: 'batting.OPS', label: 'OPS', dp: 3 }, { key: 'batting.homeRuns', label: 'HR/GP', perGame: true, dp: 2 }, { key: 'batting.RBIs', label: 'RBI/GP', perGame: true, dp: 2 }, { key: 'batting.runs', label: 'R/GP', perGame: true, dp: 2 }, { key: 'batting.strikeouts', label: 'K/GP', perGame: true, dp: 2, lower: true }],
  },
};
const fmtN = (v: number, dp: number) => (dp === 3 ? v.toFixed(3).replace(/^0(?=\.)/, '') : v.toFixed(dp));
/** pure: where one athlete stands among the league's qualified players, stat by stat (undefined when the league isn't covered or the athlete isn't in the table) */
export function compareToLeague(pool: LeaguePool, id: string, leagueId: string): LeagueCompare | undefined {
  const spec = COMPARE[leagueId];
  if (!spec) return undefined;
  const me = pool.rows.find((r) => r.id === id);
  if (!me || (spec.skipPos && me.pos && spec.skipPos.test(me.pos))) return undefined;
  const gp = (r: LeaguePool['rows'][number]) => r.v[spec.games] ?? 0;
  const maxGp = Math.max(0, ...pool.rows.map(gp));
  const peers = pool.rows.filter((r) => gp(r) >= Math.max(1, maxGp * 0.25) && !(spec.skipPos && r.pos && spec.skipPos.test(r.pos)));
  if (peers.length < 20 || !peers.includes(me)) return undefined;
  const val = (r: LeaguePool['rows'][number], st: CmpStat): number | undefined => {
    const x = r.v[st.key];
    if (x === undefined) return undefined;
    return st.perGame ? (gp(r) ? x / gp(r) : undefined) : x;
  };
  const rows: LeagueCompare['rows'] = [];
  for (const st of spec.stats) {
    const mine = val(me, st);
    if (mine === undefined) continue;
    const all = peers.map((r) => val(r, st)).filter((x): x is number => x !== undefined);
    if (all.length < 20) continue;
    const dp = st.dp ?? 1;
    const rank = rankOf(all, mine, !st.lower)!.rank; // mine is in `all`: me is one of the peers
    rows.push({ label: st.label, value: fmtN(mine, dp), avg: fmtN(all.reduce((a, b) => a + b, 0) / all.length, dp), pct: Math.round(percentileRank(all, mine, !st.lower)!), rank, ...(st.lower ? { lower: true } : {}) });
  }
  return rows.length >= 3 ? { title: spec.title, pool: peers.length, rows } : undefined;
}

const day = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

/** the byteam columns kept per sport (the feed has ~70): scoring, shooting, rebounding, passing, defence, the usual team-table set */
const HEADLINE_BYTEAM: Record<string, string[]> = {
  basketball: ['avgPoints', 'avgRebounds', 'avgAssists', 'avgSteals', 'avgBlocks', 'avgTurnovers', 'fieldGoalPct', 'threePointFieldGoalPct', 'freeThrowPct', 'avgPointsDifferential'],
  football: ['totalPointsPerGame', 'netPassingYardsPerGame', 'rushingYardsPerGame', 'turnOverDifferential', 'thirdDownConvPct', 'sacks'],
  hockey: ['avgGoals', 'avgGoalsAgainst', 'powerPlayPct', 'penaltyKillPct', 'avgShots', 'avgShotsAgainst'],
  baseball: ['avg', 'onBasePct', 'slugAvg', 'OPS', 'homeRuns', 'ERA', 'WHIP'],
};

/** Today's scoreboard: while a game is on (or one is due within QUIET_LEAD_MS, or a 'pre' game is past its start: delayed) the copy is kept
 *  LIVE_TTL_MS and never served older than LIVE_MAX_STALE_MS, so scores stay live. A quiet board (nothing on, nothing about to start: an
 *  off-season league, a day whose games are over, a morning before evening games) is answered from the cache at once and refreshed in the
 *  background: the Sports page used to wait 1-2 s on ESPN for empty MLB / evening NHL boards (speed pass, 8 Dec 2026). The quiet copy is
 *  never served past QUIET_LEAD_MS before the next start, so a game that begins is always seen live. */
export const QUIET_TTL_MS = 60_000;
export const QUIET_LEAD_MS = 120_000;
export const QUIET_MAX_STALE_MS = 3 * 3600_000;
export function quietBoardTtl(e: { value: Scoreboard; at: number } | undefined, now: number): [ttl: number, maxStale: number] {
  const live: [number, number] = [LIVE_TTL_MS, LIVE_MAX_STALE_MS];
  if (!e) return live;
  if (e.value.games.some((g) => g.state === 'in')) return live;
  const starts = e.value.games.filter((g) => g.state === 'pre').map((g) => Date.parse(g.start));
  // a game whose start can't be read (TBD) could begin any time: no quiet stretch (it used to be skipped, so the board could sit 3 h stale)
  if (starts.some((t) => !Number.isFinite(t))) return live;
  const next = Math.min(...starts);
  const until = Math.min(next - QUIET_LEAD_MS, e.at + QUIET_MAX_STALE_MS);
  if (now >= until) return live;
  return [QUIET_TTL_MS, Math.max(QUIET_TTL_MS, until - e.at)];
}

/** ESPN is asked for about 2 requests a second on average (a burst when a page opens, 8 in flight); a 429 or 5xx is recorded in the health book and the cached copy is served */
export class EspnSports {
  private get: ReturnType<typeof politeFetch>;
  constructor(private cache: SwrCache, private f: typeof fetch = fetch, private now: () => number = Date.now, private opts: { disk?: DiskCache; health?: HealthBook; limiter?: RateLimiter } = {}) {
    this.get = politeFetch(f, opts.limiter); // the app passes the shared ~2 req/s limiter; unit tests run unthrottled
  }
  private async json(url: string, source: 'espn' | 'espn-core' = 'espn'): Promise<J> {
    const h = this.opts.health;
    if (h && !h.mayFetch(source)) throw new Error(`${source} is not available`);
    try {
      const r = await this.get(url);
      const j = (await r.json()) as J;
      h?.success(source);
      return j;
    } catch (e) {
      // a page ESPN simply doesn't have (404: an old game, a player with no splits) answers fine: not an outage
      if (e instanceof UpstreamError && e.status === 404) h?.success(source);
      else h?.failure(source, e);
      throw e;
    }
  }
  /** the stored copy of an expensive feed (disk, gzip, TTL by class), falling back to the stale copy when ESPN fails */
  private async disk<T>(key: string, ttl: keyof typeof TTL_CLASS, load: () => Promise<T>): Promise<T> {
    if (!this.opts.disk) return load();
    return (await this.opts.disk.get(key, TTL_CLASS[ttl], load)).value;
  }
  /** `date` YYYY-MM-DD (the US-evening convention: the day is read in UTC-5 so late games stay on their day); default today */
  async scoreboard(leagueId: string, date?: string): Promise<Scoreboard> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date(this.now() - 5 * 3600_000).toISOString().slice(0, 10);
    const today = new Date(this.now() - 5 * 3600_000).toISOString().slice(0, 10);
    const key = `sports:sb:${l.id}:${d}`;
    // the app asks for the DEVICE's date (Phoenix is UTC-7): its evening board is "yesterday" in UTC-5 while games still run. Any
    // board within a day of today follows the live rules (quietBoardTtl is live while a game is on), not the 5-min archive TTL
    const near = Math.abs(Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) <= 86_400_000;
    const [ttl, maxStale] = near ? quietBoardTtl(this.cache.peek<Scoreboard>(key), this.now()) : [300_000, Infinity];
    return this.cache.get(key, ttl, async () => normalizeScoreboard(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/scoreboard?dates=${day(new Date(`${d}T12:00:00Z`))}&limit=100`), l, d), maxStale);
  }
  /** the raw summary, kept LIVE_TTL_MS in a small cache of its own (the model assembly reads fields the page payload drops) */
  private raw = new SwrCacheCtor(() => this.now(), 24);
  private rawSummary(l: League, id: string): Promise<J> {
    return this.raw.get(`sum:${l.id}:${id}`, LIVE_TTL_MS, () => this.json(`${SITE}/sports/${l.sport}/${l.slug}/summary?event=${id}`), LIVE_MAX_STALE_MS);
  }
  async game(leagueId: string, id: string): Promise<GameDetail> {
    const l = leagueById(leagueId);
    if (!l || !/^[A-Za-z0-9-]{3,24}$/.test(id)) throw new Error('unknown game');
    return this.cache.get(`sports:game:${l.id}:${id}`, LIVE_TTL_MS, async () => normalizeSummary(await this.rawSummary(l, id), l), LIVE_MAX_STALE_MS);
  }
  /** model estimates for a game (shared/models.ts via server/src/sports/models/game.ts). Adult profiles with the win-probability switch on only: the route decides. `useLine`: the Odds switch is on too, so the pregame spread / line may be an input. */
  async models(leagueId: string, id: string, o: { useLine: boolean }): Promise<GameModels | undefined> {
    const l = leagueById(leagueId);
    if (!l || !/^[A-Za-z0-9-]{3,24}$/.test(id)) throw new Error('unknown game');
    const [j, d] = await Promise.all([this.rawSummary(l, id), this.game(leagueId, id)]);
    const od = o.useLine ? parseEspnOdds(j, { away: d.game.sides?.[0]?.short ?? '', home: d.game.sides?.[1]?.short ?? '' }, this.now(), l.sport === 'soccer') : undefined;
    const rugbyRecent = l.sport === 'rugby' && d.game.state === 'pre' ? await this.rugbyRecent().catch(() => undefined) : undefined;
    const soccerRecent = (SOCCER_ELO_LEAGUES as readonly string[]).includes(l.id) && d.game.state === 'pre' ? await this.soccerRecent().catch(() => undefined) : undefined;
    return gameModels(l, j, d, { useLine: o.useLine, homeSpread: od?.spread?.line, pregameHome: od?.fair?.home, rugbyRecent, soccerRecent });
  }
  /** club rugby results since the Elo file's date (four leagues, the years since it), read at most every 6 h: the rating keeps up with the season */
  private rugbyRecent(): Promise<RugbyResult[]> {
    return this.cache.get('sports:rugby-elo-recent', 6 * 3600_000, async () => {
      const from = Number(RUGBY_ELO.as_of.slice(0, 4)), to = new Date(this.now()).getUTCFullYear();
      const out: RugbyResult[] = [];
      for (const id of RUGBY_ELO_LEAGUES) for (let y = from; y <= to; y++) out.push(...rugbyResultsFrom(await this.json(`${SITE}/sports/rugby/${id}/scoreboard?dates=${y}&limit=1000`)));
      return out.filter((g) => g.date > RUGBY_ELO.as_of);
    });
  }
  /** top-5 league soccer results since the soccer Elo file's date (the years since it), read at most every 6 h */
  private soccerRecent(): Promise<SoccerResult[]> {
    return this.cache.get('sports:soccer-elo-recent', 6 * 3600_000, async () => {
      const from = Number(SOCCER_ELO.as_of.slice(0, 4)), to = new Date(this.now()).getUTCFullYear();
      const out: SoccerResult[] = [];
      for (const id of SOCCER_ELO_LEAGUES) for (let y = from; y <= to; y++) out.push(...soccerResultsFrom(await this.json(`${SITE}/sports/soccer/${id}/scoreboard?dates=${y}&limit=1000`)));
      return out.filter((g) => g.date > SOCCER_ELO.as_of);
    });
  }
  /** the venue name / city of a game, for the weather lookup */
  async venueOf(leagueId: string, id: string): Promise<{ name: string; city?: string; state?: string; espnId?: string; indoor?: boolean } | undefined> {
    const l = leagueById(leagueId);
    if (!l) return undefined;
    const j = await this.rawSummary(l, id);
    const v = j.gameInfo?.venue;
    return v?.fullName ? { name: String(v.fullName), city: str(v.address?.city), state: str(v.address?.state), espnId: str(v.id), indoor: typeof v.indoor === 'boolean' ? v.indoor : undefined } : undefined;
  }
  async team(leagueId: string, id: string): Promise<TeamPage> {
    const l = leagueById(leagueId);
    if (!l || !/^[a-z0-9-]{1,12}$/i.test(id)) throw new Error('unknown team');
    return this.cache.get(`sports:team:${l.id}:${id}`, 300_000, async () => {
      const base = `${SITE}/sports/${l.sport}/${l.slug}/teams/${id}`;
      const [info, sched, ros, stats, news, core, inj] = await Promise.all([
        this.json(base), this.json(`${base}/schedule`).catch(() => ({})), this.json(`${base}/roster`).catch(() => ({})), this.json(`${base}/statistics`).catch(() => ({})),
        this.json(`${SITE}/sports/${l.sport}/${l.slug}/news?team=${id}`).catch(() => ({})),
        this.coreTeamStats(l, id).catch(() => undefined),
        this.teamInjuries(l.id, id).catch(() => undefined),
      ]);
      const page = normalizeTeam(info, sched, l, id, this.now());
      const nw = normalizeNews(news).slice(0, 8);
      if (nw.length) page.news = nw;
      const r = normalizeRoster(ros);
      // the core feed carries ranks (and for soccer the ~120 stats); the site feed is the fallback
      const ts = core && core.headline.length ? core.headline.map((c) => ({ label: `${c.desc && c.desc.length < 28 ? c.desc : c.label}${c.perGame ? ' per game' : ''}`, value: c.perGame ?? c.value, rank: c.rankText, rankNum: c.rank, ...(c.perGame ? { perGame: c.perGame } : {}), name: c.name })) : normalizeTeamStats(stats);
      const res = teamResults(page.games, id);
      return {
        ...page,
        ...(r.roster.length ? { roster: r.roster } : {}), ...(r.coach ? { coach: r.coach } : {}),
        ...(ts.length ? { teamStats: ts, teamStatsSource: core && core.headline.length ? ('core' as const) : ('site' as const) } : {}),
        ...(core?.all.length ? { teamStatsAll: core.all } : {}),
        ...(inj?.items.length ? { injuries: inj.items } : {}),
        ...(res ? { results: res } : {}),
      };
    });
  }
  /** core `seasons/{y}/types/2/teams/{id}/statistics` (ranks, per-game values, ~120 stats for soccer); this season, else last season (the first weeks of a season, or a league between seasons) */
  async coreTeamStats(l: League, id: string): Promise<{ headline: ReturnType<typeof normalizeCoreTeamStats>['headline']; all: ReturnType<typeof normalizeCoreTeamStats>['all'] } | undefined> {
    const y = seasonYear(l, this.now());
    const type = l.sport === 'soccer' ? 1 : 2;
    return this.cache.get(`sports:coreteam:${l.id}:${id}:${y}`, TTL_CLASS.teamStats, async () => {
      for (const yr of [y, y - 1]) {
        const j = await this.json(`${CORE}/${l.sport}/leagues/${l.slug}/seasons/${yr}/types/${type}/teams/${id}/statistics`, 'espn-core').catch(() => undefined);
        if (j && arr(j.splits?.categories).length) return normalizeCoreTeamStats(j, l);
      }
      return undefined;
    });
  }
  /** `statistics/byteam`: every team of the league, own and opponent values with ranks, in one call (cached 30 min). Where the endpoint does not exist the answer is undefined. */
  async leagueTeamStats(leagueId: string): Promise<LeagueTeamStats | undefined> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    const y = seasonYear(l, this.now());
    return this.cache.get(`sports:byteam:${l.id}:${y}`, TTL_CLASS.teamStats, async () =>
      this.disk(`byteam:${l.id}:${y}`, 'teamStats', async () => {
        for (const yr of [y, y - 1]) {
          const j = await this.json(`${WEB}/${l.sport}/${l.slug}/statistics/byteam?season=${yr}&seasontype=2`).catch(() => undefined);
          if (j && arr(j.teams).length) return normalizeByTeam(j, l.id, String(yr), this.now(), (HEADLINE_BYTEAM[l.sport] ?? []).slice());
        }
        return undefined;
      }),
    );
  }
  /** the league-wide injuries feed, fetched once per TTL (10 min) and sliced per team; the NFL feed is 8.7 MB raw, so only the slices are kept (memory and disk, gzip) */
  private async injuryBook(l: League): Promise<Record<string, InjuryItem[]>> {
    return this.cache.get(`sports:inj:${l.id}`, TTL_CLASS.injuries, async () =>
      this.disk(`inj:${l.id}`, 'injuries', async () => Object.fromEntries(sliceInjuries(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/injuries`)))),
    );
  }
  async teamInjuries(leagueId: string, teamId: string): Promise<{ league: string; teamId: string; items: InjuryItem[]; asOf: number; source: 'espn' }> {
    const l = leagueById(leagueId);
    if (!l || !/^[a-z0-9-]{1,12}$/i.test(teamId)) throw new Error('unknown team');
    const book = await this.injuryBook(l);
    return { league: l.id, teamId, items: book[teamId] ?? [], asOf: this.now(), source: 'espn' };
  }
  async depth(leagueId: string, teamId: string): Promise<TeamDepth> {
    const l = leagueById(leagueId);
    if (!l || !['basketball', 'football', 'baseball', 'hockey'].includes(l.sport) || !/^[a-z0-9-]{1,12}$/i.test(teamId)) throw new Error('unknown team');
    return this.cache.get(`sports:depth:${l.id}:${teamId}`, TTL_CLASS.depth, async () => {
      const j = await this.json(`${SITE}/sports/${l.sport}/${l.slug}/teams/${teamId}/depthcharts`);
      return { league: l.id, teamId, formations: normalizeDepth(j), asOf: this.now(), source: 'espn' as const };
    });
  }
  private athleteBase(l: League, id: string): string {
    if (!/^\d{1,12}$/.test(id)) throw new Error('unknown player');
    return `${WEB}/${l.sport}/${l.slug}/athletes/${id}`;
  }
  /** `athletes/{id}/stats`: career by year (12 h) */
  async playerCareer(leagueId: string, id: string): Promise<PlayerCareer> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    const base = this.athleteBase(l, id);
    return this.cache.get(`sports:pcareer:${l.id}:${id}`, TTL_CLASS.playerCareer, async () =>
      this.disk(`pcareer:${l.id}:${id}`, 'playerCareer', async () => normalizeAthleteStats(await this.json(`${base}/stats`), l.id, id, this.now())));
  }
  /** `athletes/{id}/splits` (15 min) */
  async playerSplits(leagueId: string, id: string): Promise<PlayerSplits> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    const base = this.athleteBase(l, id);
    return this.cache.get(`sports:psplits:${l.id}:${id}`, TTL_CLASS.player, async () => normalizeSplits(await this.json(`${base}/splits`), l.id, id, this.now()));
  }
  /** `athletes/{id}/gamelog?season=`: every season type including the postseason; a finished season is cached for 7 days */
  async playerGameLog(leagueId: string, id: string, season?: number): Promise<PlayerGameLog> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    const base = this.athleteBase(l, id);
    const cur = seasonYear(l, this.now());
    const y = season && season >= 1990 && season <= cur ? season : cur;
    const past = y < cur;
    return this.cache.get(`sports:pgl:${l.id}:${id}:${y}`, past ? TTL_CLASS.pastSeason : TTL_CLASS.player, async () => normalizeGameLogs(await this.json(`${base}/gamelog?season=${y}`), l.id, id, y, this.now()));
  }
  async player(leagueId: string, id: string): Promise<PlayerPage> {
    const l = leagueById(leagueId);
    if (!l || !/^\d{1,12}$/.test(id)) throw new Error('unknown player');
    return this.cache.get(`sports:player:${l.id}:${id}`, 300_000, async () => {
      const base = `https://site.web.api.espn.com/apis/common/v3/sports/${l.sport}/${l.slug}/athletes/${id}`;
      const [a, ov, gl] = await Promise.all([this.json(base), this.json(`${base}/overview`).catch(() => ({})), this.json(`${base}/gamelog`).catch(() => ({}))]);
      const page = normalizePlayer(a, ov, gl, l, id);
      const vs = await this.vsLeague(l, id).catch(() => undefined);
      return vs ? { ...page, vsLeague: vs } : page;
    });
  }
  /** the league's qualified-player table (all pages, an hour in the cache) → this player's percentiles */
  private async vsLeague(l: League, id: string): Promise<LeagueCompare | undefined> {
    if (!COMPARE[l.id]) return undefined;
    const pool = await this.cache.get(`sports:pool:${l.id}`, 3_600_000, async () => {
      const url = (page: number) => `https://site.web.api.espn.com/apis/common/v3/sports/${l.sport}/${l.slug}/statistics/byathlete?isqualified=true&limit=400&page=${page}`;
      const first = await this.json(url(1));
      const pages = Math.min(4, Number(first.pagination?.pages) || 1);
      const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => this.json(url(i + 2)).catch(() => ({}))));
      return normalizePool([first, ...rest]);
    });
    return compareToLeague(pool, id, l.id);
  }
  async standings(leagueId: string): Promise<Standings> {
    const l = leagueById(leagueId);
    if (!l || !hasTable(l)) return { league: leagueId, columns: [], groups: [] };
    const rk = rankingKind(l);
    if (rk) {
      return this.cache.get(`sports:st:${l.id}`, 1_800_000, async () => (rk === 'golf'
        ? normalizeGolfCup(await this.json(`https://site.web.api.espn.com/apis/common/v3/sports/golf/${l.slug}/statistics/byathlete?limit=50&sort=${encodeURIComponent('general.cupPoints:desc')}`), l)
        : normalizeRankings(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/rankings`), l)));
    }
    return this.cache.get(`sports:st:${l.id}`, 600_000, async () => {
      const rawSt = await this.json(`${V2}/sports/${l.sport}/${l.slug}/standings`);
      const st = withExtraColumns(normalizeStandings(rawSt, l), rawSt, l);
      // the table carries no team colours: the league's team list does (one cached call a day); a failure just leaves the rows plain
      if (l.sport === 'racing' || !st.groups.some((g) => g.rows.some((r) => !r.team.color && r.teamId))) return st;
      const colors = await this.cache.get(`sports:colors:${l.id}`, 86_400_000, async () => teamColors(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/teams?limit=500`))).catch(() => ({}) as Record<string, string>);
      return withTeamColors(st, colors);
    });
  }
  /** season stat leaders: ESPN byathlete sorted per stat (US sports), or the core leaders feed (soccer) */
  async leaders(leagueId: string): Promise<LeagueLeaders> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    return this.cache.get(`sports:leaders:${l.id}`, 900_000, async () => {
      if (l.sport === 'soccer') return { league: l.id, boards: await this.soccerLeaders(l) };
      const extraP = extraBoards(l.id, this.f, this.now());
      const defs = leaderDefs(l);
      const boards = await Promise.all(
        defs.map(async (d) => {
          try {
            return normalizeLeaders(await this.json(`https://site.web.api.espn.com/apis/common/v3/sports/${l.sport}/${l.slug}/statistics/byathlete?limit=12&sort=${encodeURIComponent(`${d.cat}.${d.stat}:desc`)}`), d);
          } catch {
            return { key: d.key, label: d.label, rows: [] } as LeaderBoard;
          }
        }),
      );
      let found = boards.filter((b) => b.rows.length);
      if (!found.length && defs.length) found = await this.json(`https://site.api.espn.com/apis/site/v3/sports/${l.sport}/${l.slug}/leaders`).then((j) => normalizeSiteLeaders(j, defs)).catch(() => []);
      return { league: l.id, boards: [...found, ...(await extraP)] };
    });
  }
  private async soccerLeaders(l: League): Promise<LeaderBoard[]> {
    const nowD = new Date(this.now());
    const y = nowD.getUTCFullYear();
    const euro = !['usa.1', 'mex.1'].includes(l.slug);
    const season = euro ? (nowD.getUTCMonth() >= 6 ? y : y - 1) : y;
    let j: J | undefined;
    for (const yr of [season, season - 1]) {
      j = await this.json(`https://sports.core.api.espn.com/v2/sports/soccer/leagues/${l.slug}/seasons/${yr}/types/1/leaders`).catch(() => undefined);
      if (arr(j?.categories).some((c) => arr(c.leaders).length)) break;
    }
    const want: [string, string][] = [['goalsLeaders', 'Goals'], ['assistsLeaders', 'Assists']];
    const idOf = (ref: unknown) => /\/(?:athletes|teams)\/(\d+)/.exec(String(ref ?? ''))?.[1];
    return Promise.all(
      want.map(async ([name, label]): Promise<LeaderBoard> => {
        const cat = arr(j?.categories).find((c) => c.name === name);
        const top = arr(cat?.leaders).slice(0, 5);
        const rows = await Promise.all(
          top.map(async (e, i): Promise<LeaderRow> => {
            const id = idOf(e.athlete?.$ref);
            const tid = idOf(e.team?.$ref);
            const ref = typeof e.athlete?.$ref === 'string' ? e.athlete.$ref.replace(/^http:/, 'https:') : undefined;
            const a: J = ref ? await this.json(ref).catch(() => ({})) : {};
            return { athleteId: id, rank: i + 1, name: String(a.displayName ?? a.fullName ?? ''), headshot: id ? `https://a.espncdn.com/i/headshots/soccer/players/full/${id}.png` : undefined, teamLogo: tid ? `https://a.espncdn.com/i/teamlogos/soccer/500/${tid}.png` : undefined, teamId: tid, value: String(Math.round(Number(e.value ?? 0))) };
          }),
        );
        return { key: name, label, rows: rows.filter((r) => r.name) };
      }),
    ).then((b) => b.filter((x) => x.rows.length));
  }
  async news(leagueId: string): Promise<SportNewsItem[]> {
    const l = leagueById(leagueId);
    if (!l) return [];
    return this.cache.get(`sports:news:${l.id}`, 600_000, async () => normalizeNews(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/news?limit=12`)));
  }
  /**
   * a league's own game-footage clips, from its news feed's Media items; 30 min cache, nothing stored. Keeps the 4 newest AND up to 4 that are at
   * least a day old, so a row still has footage with scores hidden (the newest are usually last night's games).
   */
  async ownClips(leagueId: string): Promise<SportClip[]> {
    const l = leagueById(leagueId);
    if (!l) return [];
    return this.cache.get(`sports:clips:${l.id}`, 1_800_000, async () => {
      const cands = footageCandidates(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/news?limit=100`), 16);
      const now = this.now();
      const old = (p: string) => now - Date.parse(p) >= SETTLED_MS;
      const fresh: SportClip[] = [];
      const settled: SportClip[] = [];
      for (const c of cands) {
        if (fresh.length >= 4 && settled.length >= 4) break;
        const isOld = old(c.published);
        if (!isOld && fresh.length >= 4) continue;
        if (isOld && settled.length >= 4 && fresh.length >= 4) continue;
        const rec = await this.json(`https://content.core.api.espn.com/v1/video/clips/${c.id}`).catch(() => null);
        const clip = rec && clipFromRecord(rec, l.id, c.published);
        if (!clip) continue;
        if (fresh.length < 4) fresh.push(clip);
        if (old(clip.published) && settled.length < 4 && !fresh.includes(clip)) settled.push(clip);
      }
      const all = [...fresh, ...settled];
      return all.sort((x, y) => Date.parse(y.published) - Date.parse(x.published));
    });
  }
  /**
   * The clips for a league row. A league with no footage of its own borrows its sport's (WNBA in the off-season → NBA, college hoops, …): the panel
   * shows the sport, not a particular game. `settled` (scores hidden) keeps only clips at least a day old.
   */
  async clips(leagueId: string, settled: boolean): Promise<SportClip[]> {
    const l = leagueById(leagueId);
    if (!l) return [];
    const pick = (c: SportClip[]) => (settled ? settledClips(c, this.now()) : c).slice(0, 4);
    const own = pick(await this.ownClips(l.id).catch(() => []));
    if (own.length) return own;
    for (const s of LEAGUES.filter((x) => x.sport === l.sport && x.id !== l.id)) {
      const c = pick(await this.ownClips(s.id).catch(() => []));
      if (c.length) return c;
    }
    return [];
  }
}

// ---------- game page ----------
const num = (s: unknown): number => {
  const m = /-?\d+(\.\d+)?/.exec(String(s ?? ''));
  return m ? Number(m[0]) : 0;
};

function perfFrom(l: J | undefined): Performer | undefined {
  if (!l?.athlete) return undefined;
  const a = l.athlete;
  return { athleteId: str(a.id), name: a.displayName ?? a.fullName ?? '', short: a.shortName, headshot: espnCdn(a.headshot?.href), pos: a.position?.abbreviation, line: str(l.displayValue) ?? '' };
}

/** MLB: the pitches of the at-bat in progress, only those ESPN located (pitchCoordinate) and typed (pitchType); undefined when there is no current at-bat or no pitch yet */
export function pitchMap(plays: J[], idToSide: Map<string, 'away' | 'home'>, sit?: J): PitchMapData | undefined {
  let cur: string | undefined;
  for (const p of plays) if (p.atBatId != null) cur = String(p.atBatId);
  if (!cur) return undefined;
  const mine = plays.filter((p) => String(p.atBatId) === cur);
  const points: PitchPoint[] = [];
  for (const p of mine) {
    const c = p.pitchCoordinate;
    if (!c || typeof c.x !== 'number' || typeof c.y !== 'number' || !p.pitchType || typeof p.atBatPitchNumber !== 'number') continue;
    const t = String(p.type?.text ?? '');
    const result: PitchPoint['result'] = t === 'Ball' ? 'ball' : /^Strike/.test(t) ? 'strike' : /^Foul Ball$/.test(t) ? 'foul' : 'inplay';
    const rc = p.resultCount ?? {};
    if (typeof rc.balls !== 'number' || typeof rc.strikes !== 'number') continue;
    points.push({ id: String(p.id ?? `${cur}-${p.atBatPitchNumber}`), n: p.atBatPitchNumber, x: c.x, y: c.y, result, type: str(p.pitchType.text), abbr: str(p.pitchType.abbreviation), mph: typeof p.pitchVelocity === 'number' ? p.pitchVelocity : undefined, balls: rc.balls, strikes: rc.strikes, text: String(p.text ?? '').trim() });
  }
  if (points.length === 0) return undefined;
  const first = mine.find((p) => p.pitchType);
  const bats = str(first?.bats?.abbreviation);
  const out: PitchMapData = {
    atBatId: cur,
    ended: mine.some((p) => p.type?.text === 'Play Result' || p.type?.text === 'End Batter/Pitcher'),
    ...(idToSide.get(String(first?.team?.id)) ? { side: idToSide.get(String(first?.team?.id)) } : {}),
    ...(bats === 'L' || bats === 'R' || bats === 'S' ? { bats } : {}),
    points,
  };
  if (sit && typeof sit.balls === 'number' && typeof sit.strikes === 'number') out.count = { balls: sit.balls, strikes: sit.strikes };
  return out;
}

/** shots with a measured location: NHL (x -100..100, y -42.5..42.5) and NBA/WNBA (feet, basket at 25,0). Anything else, or a play without a real coordinate, is left out. */
export function shotMap(plays: J[], league: League, idToSide: Map<string, 'away' | 'home'>): ShotMapData | undefined {
  const kind = league.sport === 'hockey' ? 'hockey' : league.sport === 'basketball' ? 'basketball' : league.sport === 'baseball' ? 'baseball' : undefined;
  if (!kind) return undefined;
  const points: ShotPoint[] = [];
  if (kind === 'baseball') {
    // where each ball in play landed: the play-result row carries the hit coordinate (250×250 field, home plate near 125,203)
    for (const p of plays) {
      const c = p.hitCoordinate;
      if (!c || typeof c.x !== 'number' || typeof c.y !== 'number' || c.x < 0 || c.x > 250 || c.y < 0 || c.y > 250) continue;
      if (String(p.type?.text ?? '') !== 'Play Result') continue;
      const side = idToSide.get(String(p.team?.id));
      if (!side) continue;
      const text = String(p.text ?? '').trim();
      const hr = /\bhomered\b|\bgrand slam\b/i.test(text);
      const hit = hr || /\b(singled|doubled|tripled)\b/i.test(text);
      points.push({ id: String(p.id ?? points.length), x: c.x, y: c.y, side, text, made: hit, result: hr ? 'hr' : hit ? 'hit' : 'out', player: text.replace(/\s+(homered|singled|doubled|tripled|flied|grounded|lined|popped|fouled|reached|hit into|out).*$/i, '') || undefined, period: p.period?.number ? String(p.period.number) : undefined });
    }
    return points.length >= 5 ? { kind, points } : undefined;
  }
  for (const p of plays) {
    const c = p.coordinate;
    if (!c || typeof c.x !== 'number' || typeof c.y !== 'number' || Math.abs(c.x) > 150 || Math.abs(c.y) > 150) continue;
    const side = idToSide.get(String(p.team?.id));
    if (!side) continue;
    const type = String(p.type?.text ?? '');
    const text = String(p.text ?? '').trim();
    const base = { id: String(p.id ?? points.length), x: c.x, y: c.y, side, text, period: p.period?.number ? String(p.period.number) : undefined, clock: str(p.clock?.displayValue) };
    if (kind === 'hockey') {
      const result = type === 'Goal' ? 'goal' : type === 'Shot' ? 'save' : type === 'Missed' ? 'miss' : type === 'Blocked' ? 'block' : undefined;
      if (!result) continue;
      points.push({ ...base, made: result === 'goal', result, player: str(arr(p.participants)[0]?.athlete?.displayName) });
    } else {
      if (p.shootingPlay !== true || c.y < 0 || c.y > 60 || /free throw/i.test(text)) continue;
      const made = p.scoringPlay === true;
      points.push({ ...base, made, result: made ? 'make' : 'miss', value: Number(p.scoreValue) || (/three point/i.test(text) ? 3 : 2), player: text.replace(/\s+(makes|misses)\b.*$/i, '') || undefined });
    }
  }
  if (kind === 'hockey') {
    // the feed's x is the rink itself, and the teams switch ends every period: turn each team's shots of a period (180°) so the
    // away side always attacks the right-hand goal and the home side the left-hand one (the median shot sits at the end it attacks)
    const med = (xs: number[]) => { const a = [...xs].sort((m, n) => m - n); return a[Math.floor(a.length / 2)] ?? 0; };
    const key = (q: ShotPoint) => `${q.side}|${q.period ?? ''}`;
    const groups = new Map<string, number[]>();
    const whole = new Map<string, number[]>();
    for (const q of points) {
      if (q.result === 'block') continue; // a block is logged where the blocker stood, not where the shot came from
      groups.set(key(q), [...(groups.get(key(q)) ?? []), q.x]);
      whole.set(q.side, [...(whole.get(q.side) ?? []), Math.abs(q.x) > 25 ? q.x : 0]);
    }
    // overtime has too few shots to tell: the shootout / period-4 shots follow the side's usual direction of the previous period
    for (const q of points) {
      const g = groups.get(key(q)) ?? [];
      const m = g.length >= 3 ? med(g) : med(groups.get(`${q.side}|${Number(q.period) - 1}`) ?? []) * -1 || med(whole.get(q.side) ?? []);
      const wantRight = q.side === 'away';
      if (m !== 0 && (m > 0) !== wantRight) { q.x = -q.x; q.y = -q.y; }
    }
  }
  return points.length >= 5 ? { kind, points } : undefined;
}

/** where each scoring play sits on the win-probability line (the feed's winprobability rows carry the id of the play they follow) */
export function winProbMarks(wp: J[], plays: J[], idToSide: Map<string, 'away' | 'home'>): WinProbMark[] {
  if (wp.length < 4) return [];
  const at = new Map<string, number>();
  wp.forEach((w, i) => { if (w.playId != null) at.set(String(w.playId), i); });
  const out: WinProbMark[] = [];
  const rm = runningMax(plays); // scores can drop back in ESPN's lists: the running maximum is what is shown
  for (const [pi, p] of plays.entries()) {
    if (p.scoringPlay !== true) continue;
    const i = at.get(String(p.id));
    if (i === undefined) continue;
    const text = String(p.text ?? p.shortText ?? p.type?.text ?? '').trim();
    if (!text) continue;
    out.push({ at: i / (wp.length - 1), wp: Math.max(0, Math.min(1, Number(wp[i]!.homeWinPercentage ?? 0.5))), side: idToSide.get(String(p.team?.id)), text, clock: str(p.clock?.displayValue), period: p.period?.number ? String(p.period.number) : undefined, score: p.awayScore != null && p.homeScore != null ? `${rm[pi]!.away}–${rm[pi]!.home}` : undefined });
  }
  return out.slice(0, 160);
}

/** the lines ESPN gives about a game in progress: down & distance and possession, or outs / count / runners (anything missing is skipped) */
export function liveSituation(sit: J | undefined): string[] {
  if (!sit || typeof sit !== 'object') return [];
  const out: string[] = [];
  const dd = str(sit.downDistanceText) ?? str(sit.shortDownDistanceText);
  if (dd) out.push(dd);
  const poss = str(sit.possessionText);
  if (poss) out.push(poss);
  if (typeof sit.outs === 'number' && typeof sit.balls === 'number' && typeof sit.strikes === 'number') out.push(`${sit.balls}-${sit.strikes} count, ${sit.outs} out${sit.outs === 1 ? '' : 's'}`);
  const runners = ['onFirst', 'onSecond', 'onThird'].map((k, i) => (sit[k] ? ['1st', '2nd', '3rd'][i] : '')).filter(Boolean);
  if (typeof sit.outs === 'number') out.push(runners.length ? `Runners on ${runners.join(', ')}` : 'Bases empty');
  return out.slice(0, 4);
}

/** pure: ESPN summary JSON → the game page's model (every panel optional: a sport or a game state without it simply omits it) */
/** the lead tracker's data: every play that changed the score, on one clock (shared/score-track.ts); basketball reads the whole play list, football its scoring plays */
export function scoreTrackOf(plays: J[], leagueId: string): ScoreTrack | undefined {
  const rows: TrackPlay[] = [];
  for (const p of plays) {
    const away = p.awayScore == null ? NaN : Number(p.awayScore), home = p.homeScore == null ? NaN : Number(p.homeScore), period = Number(p.period?.number);
    const clock = str(p.clock?.displayValue);
    if (!Number.isFinite(away) || !Number.isFinite(home) || !clock || !Number.isFinite(period)) continue;
    rows.push({ period, clock, away, home });
  }
  return buildTrack(rows, leagueId);
}

export function normalizeSummary(j: J, league: League): GameDetail {
  const comp = j.header?.competitions?.[0] ?? {};
  const cs = arr(comp.competitors);
  const ordered = [...cs].sort((a, b) => (a.homeAway === 'away' ? -1 : b.homeAway === 'away' ? 1 : Number(a.order ?? 0) - Number(b.order ?? 0)));
  const state = stateOf(comp.status?.type?.state ?? j.header?.status?.type?.state);
  const sideOf = (c: J): SportSide => {
    const t = c.team ?? {};
    const rec = arr(c.record).find((r) => r.type === 'total') ?? arr(c.record)[0];
    return { name: t.displayName ?? '', short: t.abbreviation ?? '', logo: espnCdn(t.logo ?? arr(t.logos)[0]?.href), color: hex(t.color), teamId: str(t.id), score: state === 'pre' ? undefined : str(c.score), record: str(rec?.displayValue ?? rec?.summary), winner: c.winner === true ? true : undefined };
  };
  const sides = ordered.slice(0, 2).map(sideOf) as [SportSide, SportSide];
  const detail = str(comp.status?.type?.shortDetail) ?? str(comp.status?.type?.detail) ?? '';
  const game: SportGame = { id: String(j.header?.id ?? comp.id ?? ''), name: sides.length === 2 ? `${sides[0].name} at ${sides[1].name}` : '', start: comp.date ?? '', state, detail, venue: str(j.gameInfo?.venue?.fullName), broadcast: networkOf(arr(j.broadcasts)[0]?.media?.shortName) ?? networkOf(arr(comp.broadcasts)[0]?.media?.shortName), sides: sides.length === 2 ? sides : undefined };
  const idToSide = new Map<string, 'away' | 'home'>(ordered.slice(0, 2).map((c, i) => [String(c.team?.id), i === 0 ? 'away' : 'home']));
  const out: GameDetail = { league: league.id, game, info: { venue: game.venue, broadcast: game.broadcast, attendance: j.gameInfo?.attendance ? Number(j.gameInfo.attendance).toLocaleString('en-US') : undefined, weather: str(j.gameInfo?.weather?.displayValue), officials: arr(j.gameInfo?.officials).map((o) => str(o.displayName ?? o.fullName)).filter((x): x is string => !!x).slice(0, 4) } };
  const nets = [...arr(j.broadcasts), ...arr(comp.broadcasts)].sort((a, b) => Number(b.isNational === true) - Number(a.isNational === true)).map((b) => networkOf(b.media?.shortName)).filter((x): x is string => !!x);
  if (nets.length) out.info.broadcasts = [...new Set(nets)].slice(0, 4);
  const ls = ordered.slice(0, 2).map((c) => arr(c.linescores).map((l) => str(l.displayValue) ?? '0'));
  if (ls.length === 2 && ls[0]!.length && state !== 'pre') {
    const n = (league.sport === 'rugby' || league.sport === 'rugby-league') ? Math.min(2, Math.max(ls[0]!.length, ls[1]!.length)) : Math.max(ls[0]!.length, ls[1]!.length); // rugby is two halves; ESPN pads the line score
    const label = (i: number) => (league.sport === 'soccer' || league.sport === 'rugby' || league.sport === 'rugby-league' ? (i === 0 ? '1st' : i === 1 ? '2nd' : 'ET') : league.sport === 'baseball' ? String(i + 1) : league.sport === 'hockey' ? (i < 3 ? `P${i + 1}` : 'OT') : i < 4 ? `Q${i + 1}` : 'OT');
    out.periods = { labels: [...Array.from({ length: n }, (_, i) => label(i)), 'T'], rows: ordered.slice(0, 2).map((_c, i) => ({ side: sides[i]!, scores: Array.from({ length: n }, (_, k) => ls[i]![k] ?? '–'), total: sides[i]!.score })) };
  }
  // team stats: the two teams' statistics lists matched by name (game stats once played, season averages before)
  const bt = arr(j.boxscore?.teams);
  if (bt.length === 2) {
    const [a, b] = ordered.slice(0, 2).map((c) => bt.find((t) => String(t.team?.id) === String(c.team?.id)) ?? bt[0]);
    const flat = (t: J | undefined) => arr(t?.statistics).filter((s) => s.label && s.displayValue != null && !s.stats);
    const sa = flat(a);
    const sb = new Map(flat(b).map((s) => [s.name, s]));
    const skip = /^(streak|Last Ten Games|records?)$/i;
    const pairs: StatPair[] = sa.filter((s) => sb.has(s.name) && !skip.test(s.name)).map((s) => ({ label: String(s.label), away: String(s.displayValue), home: String(sb.get(s.name)!.displayValue), awayN: num(s.displayValue), homeN: num(sb.get(s.name)!.displayValue) })).slice(0, 14);
    if (pairs.length) { out.stats = pairs; out.statsLabel = state === 'pre' ? 'Season averages' : 'Team stats'; }
  }
  const lead = arr(j.leaders);
  if (lead.length) {
    const byTeam = (id: 'away' | 'home') => lead.find((l) => idToSide.get(String(l.team?.id)) === id);
    const A = byTeam('away'), H = byTeam('home');
    const cats = arr(A?.leaders ?? H?.leaders);
    const pairs = cats.map((c, i) => ({ label: String(c.displayName ?? c.name ?? ''), away: perfFrom(arr(A?.leaders)[i]?.leaders?.[0]), home: perfFrom(arr(H?.leaders)[i]?.leaders?.[0]) })).filter((p) => p.label && (p.away || p.home));
    if (pairs.length) out.leaders = pairs.slice(0, 6);
  }
  const bp = arr(j.boxscore?.players);
  if (bp.length && state !== 'pre') {
    const box = ordered.slice(0, 2).map((c, i) => {
      const p = bp.find((x) => String(x.team?.id) === String(c.team?.id)) ?? bp[i];
      const groups: BoxGroup[] = arr(p?.statistics).map((g) => ({
        label: String(g.text ?? g.name ?? g.type ?? '').replace(/^./, (m) => m.toUpperCase()),
        ...(str(g.name) ? { key: String(g.name) } : {}),
        columns: arr(g.labels ?? g.names).map(String),
        rows: arr(g.athletes).slice(0, 24).map((a) => ({ athleteId: str(a.athlete?.id), name: a.athlete?.displayName ?? '', pos: a.athlete?.position?.abbreviation, headshot: espnCdn(a.athlete?.headshot?.href), values: arr(a.stats).map(String), ...(a.starter === true ? { starter: true } : {}), ...(a.didNotPlay === true ? { dnp: str(a.reason) ?? 'Did not play' } : {}) })),
        totals: arr(g.totals).length ? arr(g.totals).map(String) : undefined,
      })).filter((g) => g.rows.length);
      return { team: sides[i]!, groups };
    }).filter((b) => b.groups.length);
    if (box.length) out.boxscore = box;
  }
  const wp = arr(j.winprobability);
  if (wp.length > 3) {
    const step = Math.max(1, Math.ceil(wp.length / 140));
    out.winProb = wp.filter((_, i) => i % step === 0 || i === wp.length - 1).map((w) => Math.max(0, Math.min(1, Number(w.homeWinPercentage ?? 0.5))));
  }
  const tl = (list: J[], kindOf: (p: J) => string | undefined): TimelineItem[] => {
    const rm = runningMax(list);
    return list.map((p, i) => ({
      id: String(p.id ?? i), clock: str(p.clock?.displayValue) ?? '', period: p.period?.number ? String(p.period.number) : undefined, text: String(p.text ?? p.shortText ?? p.type?.text ?? '').trim(), side: idToSide.get(String(p.team?.id)), kind: kindOf(p),
      score: p.awayScore != null && p.homeScore != null ? `${rm[i]!.away}–${rm[i]!.home}` : undefined, scoring: p.scoringPlay === true || p.awayScore != null,
    })).filter((x) => x.text);
  };
  const shots = shotMap(arr(j.plays), league, idToSide);
  if (shots) out.shots = shots;
  if (state !== 'pre') {
    const track = scoreTrackOf(league.sport === 'football' ? arr(j.scoringPlays) : arr(j.plays), league.id);
    if (track) out.track = track;
  }
  if (league.sport === 'baseball' && state === 'in') {
    const pm = pitchMap(arr(j.plays), idToSide, j.situation);
    if (pm) out.pitches = pm;
  }
  if (state === 'in' && league.sport === 'baseball') {
    const sideOfBat = /^top\b/i.test(detail) ? 'away' : /^bot/i.test(detail) ? 'home' : undefined;
    const bs = baseSituation(j.situation, sideOfBat);
    if (bs) out.bases = bs;
  }
  if (league.sport === 'football') {
    const abbr = { away: sides[0]?.short ?? '', home: sides[1]?.short ?? '' };
    const dr = footballDrives(j.drives, idToSide, abbr);
    if (dr.length >= 2) out.drives = dr;
    if (state === 'in') {
      const bl = ballSpot(j.situation, idToSide);
      if (bl) out.ball = bl;
    }
  }
  if (league.sport === 'soccer' && state !== 'pre') {
    const names = new Map<string, 'away' | 'home'>(ordered.slice(0, 2).map((c, i) => [String(c.team?.displayName ?? ''), i === 0 ? 'away' : 'home']));
    const ss = soccerShots(arr(j.commentary), names);
    if (ss) out.soccerShots = ss;
  }
  if (arr(j.scoringPlays).length) out.timeline = tl(arr(j.scoringPlays), (p) => str(p.type?.abbreviation));
  else if (arr(j.keyEvents).length) out.timeline = tl(arr(j.keyEvents).filter((e) => e.scoringPlay || /goal|card|substitution|penalty|half|full time|kickoff|var/i.test(String(e.type?.text ?? ''))), (p) => (/yellow/i.test(p.type?.text) ? 'yellow' : /red/i.test(p.type?.text) ? 'red' : p.scoringPlay ? 'goal' : /sub/i.test(p.type?.text) ? 'sub' : undefined)).slice(0, 80);
  else if (arr(j.plays).length) out.timeline = tl(arr(j.plays).filter((p) => p.scoringPlay), () => 'score').slice(-60);
  {
    // normalised market data (shared/odds.ts); the route strips it unless the profile asked for it
    const now = Date.now();
    const od = parseEspnOdds(j, { away: sides[0]?.short ?? '', home: sides[1]?.short ?? '' }, now, league.sport === 'soccer');
    if (od) out.odds = od;
    const wps = parseEspnWinProb(j, state, now);
    if (wps) out.winProbSeries = wps;
  }
  const marks = winProbMarks(wp, arr(j.plays).length ? arr(j.plays) : arr(j.scoringPlays), idToSide);
  if (out.winProb && marks.length) out.winProbMarks = marks;
  const playsAll = arr(j.plays);
  if (playsAll.length > 10 && state !== 'pre') {
    const rmAll = runningMax(playsAll);
    const mapped = playsAll.map((p, i): TimelineItem => ({ id: String(p.id ?? i), clock: str(p.clock?.displayValue) ?? '', period: p.period?.number ? String(p.period.number) : undefined, text: String(p.text ?? p.shortText ?? p.type?.text ?? '').trim(), side: idToSide.get(String(p.team?.id)), scoring: p.scoringPlay === true, score: p.scoringPlay === true && p.awayScore != null && p.homeScore != null ? `${rmAll[i]!.away}\u2013${rmAll[i]!.home}` : undefined })).filter((x) => x.text);
    if (mapped.length > 10) out.allPlays = mapped.slice(-200);
    if (state === 'in') {
      const sit = liveSituation(j.situation);
      const lastPlay = mapped[mapped.length - 1];
      if (lastPlay || sit.length) out.live = { ...(lastPlay ? { lastPlay } : {}), ...(sit.length ? { situation: sit } : {}) };
    }
  } else if (state === 'in') {
    const sit = liveSituation(j.situation);
    if (sit.length) out.live = { situation: sit };
  }
  {
    const vi = venueInfoOf(j.gameInfo?.venue, { attendance: j.gameInfo?.attendance, officials: j.gameInfo?.officials, indoor: comp.venue?.indoor ?? j.header?.competitions?.[0]?.venue?.indoor });
    if (vi) out.venue = vi;
    const bs = broadcastsOf({ broadcasts: j.broadcasts ?? [], geoBroadcasts: [] });
    if (bs.length) out.broadcasts = bs;
  }
  const mu = matchupFrom(j, idToSide, league.sport === 'soccer');
  if (mu) out.matchup = mu;
  if (j.article?.headline) out.recap = { headline: String(j.article.headline), summary: str(j.article.description) };
  return out;
}
