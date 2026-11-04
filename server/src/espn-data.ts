// ESPN data normalisers (batch 1). Pure functions over ESPN JSON (core team statistics with ranks, statistics/byteam, athlete career / splits /
// game log, league-wide injuries, depth charts, schedule results, standings extras, venue / officials / broadcasts). The class that fetches them
// is EspnSports (server/src/espn.ts); nothing here does I/O. ESPN's JSON is untyped, so every access is optional-chained and anything missing
// is left out (a module without data is not drawn).
import type { League, SportGame, StandingColumn, Standings } from '../../shared/sports';
import type { BroadcastInfo, CareerRow, CareerTable, DepthFormation, DepthPosition, GameLogRow, GameLogType, InjuryItem, LeagueTeamStats, PlayerCareer, PlayerGameLog, PlayerSplits, SplitGroup, StatCell, TeamResults, TeamStatGroup, VenueInfo } from '../../shared/sports-data';
import { opsOfficial } from '../../shared/box-stats';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : x == null || typeof x === 'object' ? undefined : String(x));
const https = (x: unknown): string | undefined => (typeof x === 'string' && /^https:\/\/[a-z0-9.-]*espncdn\.com\//i.test(x) ? x : undefined);
const numOf = (x: unknown): number | undefined => {
  if (x == null || x === '' || x === '-' || x === '--') return undefined;
  const n = Number(String(x).replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
};

// ---------- seasons ----------
/** the season key ESPN's core API uses for a league on `nowMs`: NBA / NHL / WNBA-style winter leagues name the season by the year it ends, NFL / college football / MLB / MLS by the year it starts, European soccer by the year it starts (Aug onward) */
export function seasonYear(l: Pick<League, 'sport' | 'slug'>, nowMs: number): number {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (l.sport === 'basketball' && /^nba$|mens-college|womens-college/.test(l.slug)) return m >= 9 ? y + 1 : y;
  if (l.sport === 'hockey') return m >= 9 ? y + 1 : y;
  if (l.sport === 'football') return m >= 3 ? y : y - 1;
  if (l.sport === 'soccer') {
    const calendar = ['usa.1', 'mex.1', 'bra.1', 'arg.1', 'jpn.1', 'chn.1', 'aus.1'].includes(l.slug);
    return calendar ? y : m >= 7 ? y : y - 1;
  }
  return y;
}

// ---------- core team statistics (ranks) ----------
const pctLike = /(Pct|Percent|Percentage)$/;
/** the display string of a core stat. The feed's own displayValue rounds ratio stats to one digit ("0.8" for 0.832), so soccer ratios are rebuilt from the number. */
export function statDisplay(s: J, soccer: boolean): string {
  const v = numOf(s.value);
  const name = String(s.name ?? '');
  if (soccer && v !== undefined) {
    if (name === 'possessionPct') return `${v.toFixed(1)}%`;
    if (pctLike.test(name) && Math.abs(v) <= 1) return `${(v * 100).toFixed(1)}%`;
    if (/^avg/.test(name) && !Number.isInteger(v)) return v.toFixed(2).replace(/^-0\.00$/, '0.00');
  }
  return str(s.displayValue) ?? (v !== undefined ? String(v) : '');
}
const cell = (s: J, soccer: boolean, gp?: number): StatCell => {
  const rank = numOf(/\d+/.exec(String(s.rank ?? ''))?.[0] ?? s.rank);
  // the feed's perGameDisplayValue is rounded to a whole number for counting stats (blocks 51 in 8 games -> "6"): rebuild it from the number
  const total = numOf(s.value);
  const pg = s.perGameValue != null && total !== undefined && gp ? total / gp : numOf(s.perGameValue);
  const perGame = pg !== undefined ? pg.toFixed(Math.abs(pg) < 10 ? 2 : 1) : str(s.perGameDisplayValue);
  return {
    name: String(s.name ?? ''),
    label: String(s.shortDisplayName ?? s.abbreviation ?? s.displayName ?? s.name ?? ''),
    value: statDisplay(s, soccer),
    ...(perGame ? { perGame } : {}),
    ...(rank !== undefined ? { rank } : {}),
    ...(str(s.rankDisplayValue) ? { rankText: str(s.rankDisplayValue) } : {}),
    ...(str(s.displayName) ? { desc: str(s.displayName) } : {}),
  };
};
const CATEGORY_LABEL: Record<string, string> = { general: 'General', offensive: 'Offence', defensive: 'Defence', goalKeeping: 'Goalkeeping', batting: 'Batting', pitching: 'Pitching', fielding: 'Fielding', passing: 'Passing', rushing: 'Rushing', receiving: 'Receiving', kicking: 'Kicking', punting: 'Punting', returning: 'Returning', scoring: 'Scoring', miscellaneous: 'Miscellaneous', penalties: 'Penalties', defensiveInterceptions: 'Interceptions', rpi: 'RPI', differential: 'Differential' };
const label = (k: string) => CATEGORY_LABEL[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

/** the headline set per sport: names in display order, all read from the core feed */
const HEADLINE: Record<string, string[]> = {
  soccer: ['possessionPct', 'totalShots', 'shotsOnTarget', 'totalGoals', 'avgExpectedGoals', 'avgExpectedGoalsConceded', 'goalsConceded', 'passPct', 'accuratePasses', 'duelWinPct', 'totalTackles', 'interceptions', 'wonCorners', 'foulsCommitted', 'yellowCards', 'redCards', 'cleanSheet', 'saves'],
  basketball: ['points', 'assists', 'steals', 'blocks', 'turnovers', 'offensiveRebounds', 'defensiveRebounds', 'fieldGoalPct', 'threePointFieldGoalPct', 'freeThrowPct', 'effectiveFGPct', 'trueShootingPct', 'paceFactor', 'pointsInPaint'],
  hockey: ['goals', 'avgGoals', 'goalsAgainst', 'avgGoalsAgainst', 'shotsTotal', 'shotsAgainst', 'powerPlayPct', 'penaltyKillPct', 'faceoffPercent', 'savePct', 'shootingPct', 'points'],
  baseball: ['runs', 'avg', 'onBasePct', 'slugAvg', 'OPS', 'homeRuns', 'stolenBases', 'ERA', 'WHIP', 'strikeouts', 'saves', 'fieldingPct'],
  football: ['totalPointsPerGame', 'netPassingYardsPerGame', 'rushingYardsPerGame', 'totalYards', 'passingYards', 'rushingYards', 'turnOverDifferential', 'thirdDownConvPct', 'sacks', 'totalTakeaways', 'totalGiveaways', 'totalPenalties'],
};
function pickHeadline(sport: string, groups: TeamStatGroup[]): StatCell[] {
  const want = HEADLINE[sport];
  const all = groups.flatMap((g) => g.stats);
  if (want) {
    const byName = new Map<string, StatCell>();
    for (const s of all) if (!byName.has(s.name)) byName.set(s.name, s);
    const picked = want.map((n) => byName.get(n)).filter((x): x is StatCell => !!x);
    if (picked.length >= 4) return picked;
  }
  // fallback: whatever the feed ranks best-known first, then the rest
  return all.filter((s) => s.rank !== undefined).slice(0, 16);
}

/** core `teams/{id}/statistics`: every category of every stat (ranked where the feed ranks), a headline set for the page and the rest under `all` */
export function normalizeCoreTeamStats(j: J, l: Pick<League, 'sport'>): { headline: StatCell[]; all: TeamStatGroup[] } {
  const soccer = l.sport === 'soccer';
  const all: TeamStatGroup[] = [];
  const gp = numOf(arr(arr(j.splits?.categories).flatMap((c) => arr(c.stats))).find((s) => s.name === 'gamesPlayed')?.value);
  for (const c of arr(j.splits?.categories)) {
    const stats = arr(c.stats).filter((s) => s.name && s.displayValue != null).map((s) => cell(s, soccer, gp));
    if (stats.length) all.push({ key: String(c.name ?? ''), label: label(String(c.name ?? '')), stats });
  }
  return { headline: pickHeadline(l.sport, all), all };
}

// ---------- statistics/byteam (the whole league in one call) ----------
/** ESPN `statistics/byteam`: per team, own and opponent blocks as parallel arrays (`totals`, `values`, `ranks`) next to the category's `names` */
export function normalizeByTeam(j: J, leagueId: string, season: string, now: number, headlineNames: string[] = []): LeagueTeamStats {
  const cats = arr(j.categories);
  const own = new Map<string, J>();
  for (const c of cats) if (c.name !== 'differential' && !own.has(c.name)) own.set(c.name, c);
  const diff = cats.find((c) => c.name === 'differential');
  // columns: headline names when given, else every stat of the own categories, capped
  const columns: LeagueTeamStats['columns'] = [];
  const seen = new Set<string>();
  const addCols = (c: J) => (c.names as string[] | undefined ?? []).forEach((n, i) => {
    if (seen.has(n)) return;
    seen.add(n);
    columns.push({ key: n, label: String(arr(c.labels)[i] ?? n), cat: String(c.name) });
  });
  for (const c of own.values()) addCols(c);
  if (diff) addCols(diff);
  const keep = headlineNames.length ? columns.filter((c) => headlineNames.includes(c.key)) : columns.slice(0, 40);
  const teams = arr(j.teams).map((t) => {
    const values: LeagueTeamStats['teams'][number]['values'] = {};
    const teamCats = arr(t.categories);
    for (const col of keep) {
      const blocks = teamCats.filter((c) => c.name === col.cat);
      const mine = blocks.find((c) => c.displayName?.startsWith('Own') || c.splitId === '0') ?? blocks[0];
      const opp = blocks.find((c) => c.displayName?.startsWith('Opponent') || c.splitId === '900');
      const def = cats.find((c) => c.name === col.cat);
      const idx = ((def?.names as string[] | undefined) ?? []).indexOf(col.key);
      if (!mine || idx < 0) continue;
      const rank = numOf(mine.ranks?.[idx]);
      const oppV = opp ? str(opp.totals?.[idx]) : undefined;
      const oppR = opp ? numOf(opp.ranks?.[idx]) : undefined;
      const v = str(mine.totals?.[idx]);
      if (v === undefined) continue;
      values[col.key] = { v, ...(rank !== undefined ? { rank } : {}), ...(oppV !== undefined ? { opp: oppV } : {}), ...(oppR !== undefined ? { oppRank: oppR } : {}) };
    }
    const tm = t.team ?? {};
    return { id: String(tm.id ?? ''), name: String(tm.displayName ?? ''), short: String(tm.abbreviation ?? ''), logo: https(arr(tm.logos)[0]?.href), values };
  }).filter((t) => t.id);
  return { league: leagueId, season, columns: keep, teams, asOf: now, source: 'espn' };
}

// ---------- player: career / splits / game log ----------
const FIX_OPS_LABELS = ['OBP', 'SLG', 'OPS'];
/** MLB prints OPS as round(OBP,3) + round(SLG,3). Where a row has all three columns the OPS cell is rebuilt that way, so the three numbers on screen always add up. */
export function reconcileOps(columns: string[], values: string[]): string[] {
  const [io, is, ip] = FIX_OPS_LABELS.map((c) => columns.indexOf(c)) as [number, number, number];
  if (io < 0 || is < 0 || ip < 0) return values;
  const o = numOf(values[io]), s = numOf(values[is]);
  if (o === undefined || s === undefined) return values;
  const out = values.slice();
  const ops = opsOfficial(o, s);
  out[ip] = ops >= 1 ? ops.toFixed(3) : ops.toFixed(3).replace(/^0/, '');
  return out;
}

/** `athletes/{id}/stats`: one table per category (averages, totals, misc …), one row per season with its team and position */
export function normalizeAthleteStats(j: J, leagueId: string, id: string, now: number): PlayerCareer {
  const tables: CareerTable[] = [];
  for (const c of arr(j.categories)) {
    const columns = arr(c.labels).map(String);
    const rows: CareerRow[] = arr(c.statistics).map((r) => {
      const vals = arr(r.stats).map(String);
      return {
        label: String(r.season?.displayName ?? r.season?.year ?? ''),
        ...(numOf(r.season?.year) !== undefined ? { season: numOf(r.season?.year) } : {}),
        ...(str(r.teamSlug) ? { team: String(r.teamSlug).split('-').map((w: string) => w.slice(0, 1).toUpperCase() + w.slice(1)).join(' ') } : {}),
        ...(str(r.teamId) ? { teamId: str(r.teamId) } : {}),
        ...(str(r.position) ? { pos: str(r.position) } : {}),
        values: reconcileOps(columns, vals),
      };
    }).filter((r) => r.label && r.values.length);
    if (columns.length && rows.length) tables.push({ key: String(c.name ?? ''), label: String(c.displayName ?? c.name ?? ''), columns, rows });
  }
  return { league: leagueId, id, tables, asOf: now, source: 'espn' };
}

const SPLIT_LABEL: Record<string, string> = { split: 'Overall', byMonth: 'By month', byResult: 'By result', byPosition: 'As starter / bench', byDay: 'By day of week', byOpponent: 'By opponent', byDayNight: 'Day / night', byLocation: 'Home / away', byTime: 'By time', byInning: 'By inning', byDownAndDistance: 'By down', byQuarter: 'By quarter', byDaysRest: 'By days rest' };
/** `athletes/{id}/splits` */
export function normalizeSplits(j: J, leagueId: string, id: string, now: number): PlayerSplits {
  const columns = arr(j.labels).map(String);
  const groups: SplitGroup[] = [];
  for (const c of arr(j.splitCategories)) {
    const rows = arr(c.splits)
      .map((s) => ({ label: String(s.displayName ?? ''), ...(str(s.abbreviation) ? { abbr: str(s.abbreviation) } : {}), values: reconcileOps(columns, arr(s.stats).map(String)) }))
      .filter((r) => r.label && r.values.length);
    if (rows.length) groups.push({ key: String(c.name ?? ''), label: SPLIT_LABEL[String(c.name)] ?? String(c.displayName ?? c.name ?? ''), rows });
  }
  return { league: leagueId, id, season: str(j.displayName)?.replace(/ Splits$/, ''), columns, groups, asOf: now, source: 'espn' };
}

const typeKey = (name: string): GameLogType['key'] => (/post|playoff|knock|final/i.test(name) ? 'post' : /pre/i.test(name) ? 'pre' : /regular/i.test(name) ? 'regular' : 'other');
/** `athletes/{id}/gamelog?season=`: every season type (regular, postseason, preseason) with its games joined to the event info, and the feed's averages / totals rows */
export function normalizeGameLogs(gl: J, leagueId: string, id: string, season: number, now: number): PlayerGameLog {
  const columns = arr(gl.labels).map(String);
  const evInfo: Record<string, J> = gl.events ?? {};
  const types: GameLogType[] = [];
  for (const st of arr(gl.seasonTypes)) {
    const games: GameLogRow[] = [];
    let averages: string[] | undefined, totals: string[] | undefined;
    for (const c of arr(st.categories)) {
      for (const e of arr(c.events)) {
        const ev = evInfo[String(e.eventId)];
        if (!ev) continue;
        games.push({
          id: String(e.eventId), date: String(ev.gameDate ?? ''), opp: String(ev.opponent?.abbreviation ?? ev.opponent?.displayName ?? ''), oppLogo: https(ev.opponent?.logo),
          home: ev.atVs !== '@', result: str(ev.gameResult), score: str(ev.score), values: reconcileOps(columns, arr(e.stats).map(String)),
        });
      }
      if (!totals && arr(c.totals).length && /total|season/i.test(String(c.type ?? c.displayName ?? 'total'))) totals = arr(c.totals).map(String);
    }
    for (const s of arr(st.summary?.stats ?? st.summary)) {
      if (/average/i.test(String(s.displayName ?? s.name ?? ''))) averages = arr(s.stats).map(String);
      if (/total/i.test(String(s.displayName ?? s.name ?? ''))) totals = arr(s.stats).map(String);
    }
    games.sort((a, b) => b.date.localeCompare(a.date));
    if (games.length) types.push({ key: typeKey(String(st.displayName ?? '')), label: String(st.displayName ?? ''), games, ...(averages ? { averages } : {}), ...(totals ? { totals } : {}) });
  }
  const seasons = arr(arr(gl.filters).find((f) => f.name === 'season')?.options).map((o) => numOf(o.value)).filter((n): n is number => n !== undefined);
  return { league: leagueId, id, season, seasons, columns, types, asOf: now, source: 'espn' };
}

// ---------- injuries (league feed, sliced per team) ----------
/** the league-wide injuries feed → per-team lists. The NFL feed is 8.7 MB raw (350 KB on the wire): it is parsed ONCE and only these slices are kept. */
export function sliceInjuries(j: J): Map<string, InjuryItem[]> {
  const out = new Map<string, InjuryItem[]>();
  for (const t of arr(j.injuries)) {
    const items: InjuryItem[] = arr(t.injuries).map((i) => {
      const a = i.athlete ?? {};
      const aid = str(a.id) ?? /\/id\/(\d+)\//.exec(String(arr(a.links)[0]?.href ?? ''))?.[1];
      const dt: J = i.details ?? {};
      const body = [dt.side, dt.type].filter((x) => typeof x === 'string' && x && x !== 'Not Specified').join(' ');
      return {
        ...(aid ? { athleteId: aid } : {}),
        name: String(a.displayName ?? a.fullName ?? ''),
        ...(str(a.shortName) ? { short: str(a.shortName) } : {}),
        ...(str(a.position?.abbreviation) ? { pos: str(a.position?.abbreviation) } : {}),
        status: String(i.status ?? i.type?.description ?? ''),
        ...(str(i.date) ? { date: str(i.date) } : {}),
        ...(https(a.headshot?.href) ? { headshot: https(a.headshot?.href) } : {}),
        ...(body ? { detail: body } : {}),
        ...(str(dt.returnDate) ? { returnDate: str(dt.returnDate) } : {}),
        ...(str(i.shortComment) ? { comment: str(i.shortComment) } : {}),
        ...(str(i.longComment) ? { longComment: String(i.longComment).slice(0, 900) } : {}),
      } as InjuryItem;
    }).filter((i) => i.name && i.status);
    items.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
    if (t.id != null) out.set(String(t.id), items);
  }
  return out;
}

// ---------- depth charts ----------
/** `teams/{id}/depthcharts` → formations with ordered positions. Keys are ESPN's ("pg", "lde", "wr1"); labels are upper-cased. */
export function normalizeDepth(j: J): DepthFormation[] {
  const out: DepthFormation[] = [];
  for (const f of arr(j.depthchart)) {
    const positions: DepthPosition[] = [];
    for (const [key, v] of Object.entries((f.positions ?? {}) as Record<string, J>)) {
      const athletes = arr(v?.athletes).map((a) => ({
        id: String(a.id ?? ''), name: String(a.displayName ?? a.fullName ?? ''),
        ...(str(a.jersey) ? { jersey: str(a.jersey) } : {}),
        ...(str(a.position?.abbreviation) ? { pos: str(a.position?.abbreviation) } : {}),
        ...(arr(a.injuries)[0]?.status ? { injury: String(arr(a.injuries)[0].status) } : {}),
      })).filter((a) => a.id && a.name);
      if (athletes.length) positions.push({ key, label: String(v?.position?.abbreviation ?? v?.position?.displayName ?? key).toUpperCase(), athletes });
    }
    if (positions.length) out.push({ name: String(f.name ?? 'Depth chart'), positions });
  }
  return out;
}

// ---------- schedule results ----------
/** results with margins, the current run and the home / away split, from the team's games (oldest first). `teamId` picks the team's own side. */
export function teamResults(games: SportGame[], teamId: string, kind: 'points' | 'goals' = 'points'): TeamResults | undefined {
  void kind;
  const items: TeamResults['items'] = [];
  for (const g of games) {
    if (g.state !== 'post' || !g.sides) continue;
    const idx = g.sides.findIndex((s) => s.teamId === teamId);
    if (idx < 0) continue;
    const me = g.sides[idx]!, opp = g.sides[1 - idx]!;
    const a = numOf(me.score), b = numOf(opp.score);
    if (a === undefined || b === undefined) continue;
    items.push({ id: g.id, date: g.start, opp: opp.short || opp.name, home: idx === 1, result: a > b ? 'W' : a < b ? 'L' : 'D', score: `${a}–${b}`, margin: a - b });
  }
  if (!items.length) return undefined;
  const last = items[items.length - 1]!;
  let n = 0;
  for (let i = items.length - 1; i >= 0 && items[i]!.result === last.result; i--) n++;
  const rec = (home: boolean) => {
    const xs = items.filter((x) => x.home === home);
    if (!xs.length) return undefined;
    const w = xs.filter((x) => x.result === 'W').length, l = xs.filter((x) => x.result === 'L').length, d = xs.filter((x) => x.result === 'D').length;
    return d ? `${w}-${d}-${l}` : `${w}-${l}`;
  };
  const avg = items.reduce((s, x) => s + x.margin, 0) / items.length;
  return { items: items.slice(-10), streak: { kind: last.result, n }, ...(rec(true) ? { home: rec(true) } : {}), ...(rec(false) ? { away: rec(false) } : {}), avgMargin: Math.round(avg * 10) / 10 };
}

// ---------- standings: extra columns ----------
const EXTRA_COLS: Record<string, StandingColumn[]> = {
  basketball: [{ key: 'avgPointsFor', label: 'PF', title: 'Points for per game' }, { key: 'avgPointsAgainst', label: 'PA', title: 'Points against per game' }, { key: 'differential', label: 'Diff', title: 'Average margin' }, { key: 'Home', label: 'Home', title: 'Home record' }, { key: 'Road', label: 'Road', title: 'Road record' }, { key: 'vs. Div.', label: 'Div', title: 'Record vs division' }, { key: 'vs. Conf.', label: 'Conf', title: 'Record vs conference' }, { key: 'Last Ten Games', label: 'L10', title: 'Last ten games' }, { key: 'streak', label: 'Strk', title: 'Streak' }],
  baseball: [{ key: 'pointDifferential', label: 'RD', title: 'Run differential' }, { key: 'Home', label: 'Home', title: 'Home record' }, { key: 'Road', label: 'Road', title: 'Road record' }, { key: 'playoffPercent', label: 'Playoff %', title: 'Chance of making the playoffs' }, { key: 'magicNumber', label: 'Magic', title: 'Magic number' }, { key: 'Last Ten Games', label: 'L10', title: 'Last ten games' }],
  hockey: [{ key: 'regulationWins', label: 'RW', title: 'Regulation wins' }, { key: 'regulationPlusOvertimeWins', label: 'ROW', title: 'Regulation + overtime wins' }, { key: 'shootoutWins', label: 'SOW', title: 'Shootout wins' }, { key: 'pointsFor', label: 'GF', title: 'Goals for' }, { key: 'pointsAgainst', label: 'GA', title: 'Goals against' }, { key: 'Home', label: 'Home', title: 'Home record' }, { key: 'Road', label: 'Road', title: 'Road record' }, { key: 'Last Ten Games', label: 'L10', title: 'Last ten games' }],
  football: [{ key: 'pointsFor', label: 'PF', title: 'Points for' }, { key: 'pointsAgainst', label: 'PA', title: 'Points against' }, { key: 'Home', label: 'Home', title: 'Home record' }, { key: 'Road', label: 'Road', title: 'Road record' }, { key: 'vs. Div.', label: 'Div', title: 'Record vs division' }, { key: 'vs. Conf.', label: 'Conf', title: 'Record vs conference' }, { key: 'streak', label: 'Strk', title: 'Streak' }],
  soccer: [{ key: 'pointsFor', label: 'GF', title: 'Goals for' }, { key: 'pointsAgainst', label: 'GA', title: 'Goals against' }, { key: 'ppg', label: 'PPG', title: 'Points per game' }, { key: 'rankChange', label: '+/-', title: 'Places gained or lost' }],
};
/** the standings table with the columns ESPN publishes beyond the five or six shown by default, as `more` on each row and `moreColumns` on the table (only columns that have a value somewhere) */
export function withExtraColumns(st: Standings, raw: J, league: Pick<League, 'sport'>): Standings {
  const cand = EXTRA_COLS[league.sport];
  if (!cand) return st;
  const byTeam = new Map<string, Record<string, string>>();
  const walk = (n: J) => {
    for (const en of arr(n.standings?.entries)) {
      const stats: Record<string, string> = {};
      for (const s of arr(en.stats)) stats[String(s.name)] = String(s.displayValue ?? s.value ?? '');
      if (en.team?.id != null) byTeam.set(String(en.team.id), stats);
    }
    arr(n.children).forEach(walk);
  };
  walk(raw);
  const cols = cand.filter((c) => [...byTeam.values()].some((s) => s[c.key] && s[c.key] !== '-' && s[c.key] !== '0.0'));
  if (!cols.length) return st;
  return {
    ...st,
    moreColumns: cols,
    groups: st.groups.map((g) => ({ ...g, rows: g.rows.map((r) => { const s = r.teamId ? byTeam.get(r.teamId) : undefined; return s ? { ...r, more: Object.fromEntries(cols.map((c) => [c.key, s[c.key] ?? '–'])) } : r; }) })),
  };
}

// ---------- venue, weather, officials, broadcasts ----------
/** broadcasts of a scoreboard competition: `broadcasts[{market,names[]}]`, else `geoBroadcasts[{market,media.shortName}]`, national first */
export function broadcastsOf(comp: J): BroadcastInfo[] {
  const out: BroadcastInfo[] = [];
  for (const b of arr(comp.broadcasts)) {
    const names = arr(b.names).length ? (b.names as unknown[]).map(String) : str(b.media?.shortName) ? [String(b.media.shortName)] : [];
    if (names.length) out.push({ ...(str(b.market?.type ?? b.market) ? { market: String(b.market?.type ?? b.market).toLowerCase() } : {}), names });
  }
  if (!out.length) {
    for (const b of arr(comp.geoBroadcasts)) {
      const n = str(b.media?.shortName);
      if (n) out.push({ ...(str(b.market?.type) ? { market: String(b.market.type).toLowerCase() } : {}), names: [n] });
    }
  }
  return out.sort((a, b) => (a.market === 'national' ? 0 : 1) - (b.market === 'national' ? 0 : 1));
}

/** ESPN's own weather block (NFL, college football and some MLB parks). The link is an AccuWeather tracker and is dropped. */
export function espnWeather(w: J | undefined): { text: string; tempF?: number } | undefined {
  if (!w || typeof w !== 'object') return undefined;
  const t = numOf(w.temperature ?? w.highTemperature);
  const text = str(w.displayValue) ?? (t !== undefined ? `${t}°F` : undefined);
  return text ? { text, ...(t !== undefined ? { tempF: t } : {}) } : undefined;
}

/** venue facts of a game summary (`gameInfo`) or a scoreboard competition: name, city, indoor / grass, capacity, attendance, officials. Weather from Open-Meteo is attached by the caller for outdoor venues only. */
export function venueInfoOf(venue0: J | undefined, extra: { attendance?: unknown; officials?: unknown; indoor?: unknown } = {}): VenueInfo | undefined {
  const venue: J = venue0 ?? {};
  const name = str(venue.fullName);
  if (!name) return undefined;
  const att = numOf(extra.attendance);
  const officials = arr(extra.officials).map((o) => ({ role: String(o.position?.displayName ?? o.position?.name ?? 'Official'), name: String(o.displayName ?? o.fullName ?? '') })).filter((o) => o.name);
  const indoor = typeof venue?.indoor === 'boolean' ? venue.indoor : typeof extra.indoor === 'boolean' ? extra.indoor : undefined;
  return {
    name,
    ...(str(venue?.address?.city) ? { city: str(venue.address.city) } : {}),
    ...(str(venue?.address?.state) ? { state: str(venue.address.state) } : {}),
    ...(str(venue?.address?.country) ? { country: str(venue.address.country) } : {}),
    ...(indoor !== undefined ? { indoor } : {}),
    ...(typeof venue?.grass === 'boolean' ? { grass: venue.grass } : {}),
    ...(numOf(venue?.capacity) ? { capacity: numOf(venue.capacity) } : {}),
    ...(att ? { attendance: att } : {}),
    ...(officials.length ? { officials } : {}),
  };
}

// ---------- play-by-play: running score and clocks ----------
/** ESPN play lists sometimes show a team's score dropping back for a play or two (11 of 20 sampled NBA games). Every consumer uses the running maximum, so a decrease never creates or removes points. */
export function runningMax(plays: J[]): { away: number; home: number }[] {
  let a = 0, h = 0;
  return plays.map((p) => {
    const pa = numOf(p.awayScore), ph = numOf(p.homeScore);
    if (pa !== undefined && pa > a) a = pa;
    if (ph !== undefined && ph > h) h = ph;
    return { away: a, home: h };
  });
}
/** seconds left in the period from a play's clock string. NBA / basketball clocks count DOWN ("11:15" = 11:15 left); ESPN NHL clocks count UP ("0:03" = 3 s in), so hockey needs the period length. */
export function secondsLeftInPeriod(sport: string, display: string, period: number, opts: { overtimeLen?: number } = {}): number | undefined {
  const m = /^(\d+):(\d{2})$/.exec(display.trim());
  const t = m ? Number(m[1]) * 60 + Number(m[2]) : /^\d+(\.\d)?$/.test(display.trim()) ? Number(display.trim()) : undefined;
  if (t === undefined) return undefined;
  if (sport !== 'hockey') return t;
  const len = period <= 3 ? 1200 : (opts.overtimeLen ?? 300);
  return Math.max(0, len - t);
}
