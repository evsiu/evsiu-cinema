// Sports data for the hub (server/src/espn.ts): ESPN's public site API (no key; undocumented, so every read is defensive and
// a failure just means that panel says "unavailable"). It is normalised into shared/sports.ts shapes and cached in memory for
// seconds (live scores) to minutes (standings, headlines); nothing is persisted. Odds/betting data is deliberately left out.
//   GET {site}/sports/{sport}/{slug}/scoreboard?dates=YYYYMMDD     games / races / cards of the day
//   GET {v2}/sports/{sport}/{slug}/standings                       conference / division tables
//   GET {site}/sports/{sport}/{slug}/news?limit=12                 headlines
import { leagueById, standingColumns, leaderDefs, type LeagueLeaders, type LeaderBoard, type LeaderRow, type BoxGroup, type GameDetail, type TeamPage, type GameState, type Performer, type StatPair, type TimelineItem, type League, type Scoreboard, type SportGame, type SportNewsItem, type SportSide, type Standings, type StandingGroup } from '../../shared/sports';
import type { SwrCache } from '../../shared/swr';
import { extraBoards } from './sportsextra';

type J = Record<string, any>; // ESPN's JSON is untyped; every access below is optional-chained

const SITE = 'https://site.api.espn.com/apis/site/v2';
const V2 = 'https://site.api.espn.com/apis/v2';
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : x == null || typeof x === 'object' ? undefined : String(x));
const hex = (x: unknown): string | undefined => (typeof x === 'string' && /^[0-9a-f]{6}$/i.test(x) ? x.toLowerCase() : undefined);
const https = (x: unknown): string | undefined => (typeof x === 'string' && /^https:\/\/[a-z0-9.-]*espncdn\.com\//i.test(x) ? x : undefined);

const stateOf = (s: unknown): GameState => (s === 'in' ? 'in' : s === 'post' ? 'post' : 'pre');

function sideFrom(c: J, kind: 'team' | 'athlete', pre = false): SportSide {
  const t = c.team ?? {};
  const a = c.athlete ?? {};
  const record = arr(c.records).find((r) => /overall|total/i.test(`${r.name}${r.type}`))?.summary ?? arr(c.records)[0]?.summary;
  const sets = arr(c.linescores).map((l) => str(l.value != null ? Math.round(Number(l.value)) : undefined)).filter((x): x is string => !!x);
  const base: SportSide =
    kind === 'team'
      ? { name: t.displayName ?? t.name ?? '', short: t.abbreviation ?? t.shortDisplayName ?? '', logo: https(t.logo), color: hex(t.color), teamId: str(t.id) }
      : { name: a.displayName ?? a.fullName ?? '', short: a.shortName ?? a.displayName ?? '', flag: https(a.flag?.href), teamId: str(a.id ?? c.id) };
  return { ...base, score: pre ? undefined : str(c.score), record: str(record), winner: c.winner === true ? true : undefined, sets: kind === 'athlete' && sets.length > 1 && c.score == null ? sets : undefined };
}

function gameFrom(e: J, comp: J, league: League, name?: string): SportGame | null {
  const st = comp.status ?? e.status ?? {};
  const type = st.type ?? {};
  const cs = arr(comp.competitors);
  const venue = [comp.venue?.fullName, comp.venue?.address?.city].filter(Boolean).join(' · ') || undefined;
  const broadcast = str(arr(comp.broadcasts)[0]?.names?.join?.(', ')) ?? str(comp.broadcast);
  const head = str(arr(comp.headlines)[0]?.shortLinkText) ?? str(arr(comp.notes)[0]?.text);
  const g: SportGame = {
    id: String(comp.id ?? e.id), name: name ?? e.name ?? '', start: comp.startDate ?? comp.date ?? e.date ?? '', state: stateOf(type.state),
    detail: str(type.shortDetail) ?? str(type.detail) ?? str(type.description) ?? '', venue, broadcast, headline: head, note: str(e.week?.number ? `Week ${e.week.number}` : arr(comp.notes)[0]?.headline),
  };
  const kind = cs[0]?.type === 'athlete' ? 'athlete' : 'team';
  if (cs.length === 2) {
    const ordered = [...cs].sort((a, b) => (a.homeAway === 'away' ? -1 : b.homeAway === 'away' ? 1 : Number(a.order ?? 0) - Number(b.order ?? 0)));
    g.sides = [sideFrom(ordered[0]!, kind, g.state === 'pre'), sideFrom(ordered[1]!, kind, g.state === 'pre')];
    if (!g.name || kind === 'team') g.name = `${g.sides[0].name} at ${g.sides[1].name}`;
    return g;
  }
  if (cs.length > 2) {
    g.field = cs
      .map((c, i) => ({ pos: Number(c.order ?? i + 1), name: c.athlete?.displayName ?? c.team?.displayName ?? '', flag: https(c.athlete?.flag?.href), value: str(c.score) ?? str(c.statistics?.[0]?.displayValue) }))
      .filter((f) => f.name)
      .sort((a, b) => a.pos - b.pos)
      .slice(0, 40);
    return g.field.length ? g : null;
  }
  return league.kind === 'match' ? null : null;
}

/** pure: ESPN scoreboard JSON → the hub's games (tennis groupings and UFC cards become `bouts`) */
export function normalizeScoreboard(j: J, league: League, date: string): Scoreboard {
  const games: SportGame[] = [];
  for (const e of arr(j.events)) {
    const comps: J[] = arr(e.groupings).length ? arr(e.groupings).flatMap((g) => arr(g.competitions).map((c) => ({ ...c, _g: g.grouping?.displayName }))) : arr(e.competitions);
    if (league.kind === 'card') {
      const bouts = comps.map((c) => gameFrom(e, c, league, c._g ? `${c._g}` : undefined)).filter((x): x is SportGame => !!x && !!x.sides);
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
            return { rank, teamId: str(t.id), team: { name: t.displayName ?? '', short: t.abbreviation ?? '', logo: https(arr(t.logos)[0]?.href) ?? https(t.logo), flag: https(t.flag?.href), color: hex(t.color), teamId: str(t.id) } as SportSide, values: Object.fromEntries(columns.map((c) => [c.key, stats[c.key] ?? '–'])) };
          })
          .sort((a, b) => a.rank - b.rank),
      });
    }
    for (const c of arr(node.children)) walk(c, depth === 0 ? '' : name, depth + 1);
  };
  walk(j, '', 0);
  return { league: league.id, columns, groups };
}

export function normalizeNews(j: J): SportNewsItem[] {
  return arr(j.articles)
    .filter((a) => a.headline && !a.premium)
    .slice(0, 12)
    .map((a) => ({ id: String(a.id ?? a.dataSourceIdentifier ?? a.headline), headline: String(a.headline), summary: str(a.description), published: str(a.published) ?? '', image: https(arr(a.images)[0]?.url), url: str(a.links?.web?.href), byline: str(a.byline) }));
}

/** pure: ESPN team + schedule JSON → the team page (schedule scores arrive as {displayValue}, flattened for gameFrom) */
export function normalizeTeam(info: J, sched: J, league: League, id: string): TeamPage {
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
    logo: https(arr(t.logos)[0]?.href),
    color: hex(t.color),
    record: str(arr(t.record?.items)[0]?.summary),
    standing: str(t.standingSummary),
    location: str(t.location),
    games: games.slice(-40),
  };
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
      rows.push({ rank: rows.length + 1, name: String(at.displayName ?? ''), headshot: https(at.headshot?.href), team: str(at.teamShortName), teamLogo: https(arr(at.teamLogos)[0]?.href), teamId: str(at.teamId), value: String(v) });
      if (rows.length >= 5) break;
    }
  }
  return { key: def.key, label: def.label, rows };
}

const day = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

export class EspnSports {
  constructor(private cache: SwrCache, private f: typeof fetch = fetch, private now: () => number = Date.now) {}
  private async json(url: string): Promise<J> {
    const r = await this.f(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`ESPN ${r.status}`);
    return (await r.json()) as J;
  }
  /** `date` YYYY-MM-DD (the US-evening convention: the day is read in UTC-5 so late games stay on their day); default today */
  async scoreboard(leagueId: string, date?: string): Promise<Scoreboard> {
    const l = leagueById(leagueId);
    if (!l) throw new Error('unknown league');
    const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date(this.now() - 5 * 3600_000).toISOString().slice(0, 10);
    const today = new Date(this.now() - 5 * 3600_000).toISOString().slice(0, 10);
    return this.cache.get(`sports:sb:${l.id}:${d}`, d === today ? 20_000 : 300_000, async () => normalizeScoreboard(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/scoreboard?dates=${day(new Date(`${d}T12:00:00Z`))}&limit=100`), l, d));
  }
  async game(leagueId: string, id: string): Promise<GameDetail> {
    const l = leagueById(leagueId);
    if (!l || !/^\d{3,14}$/.test(id)) throw new Error('unknown game');
    return this.cache.get(`sports:game:${l.id}:${id}`, 30_000, async () => normalizeSummary(await this.json(`${SITE}/sports/${l.sport}/${l.slug}/summary?event=${id}`), l));
  }
  async team(leagueId: string, id: string): Promise<TeamPage> {
    const l = leagueById(leagueId);
    if (!l || !/^[a-z0-9-]{1,12}$/i.test(id)) throw new Error('unknown team');
    return this.cache.get(`sports:team:${l.id}:${id}`, 300_000, async () => {
      const base = `${SITE}/sports/${l.sport}/${l.slug}/teams/${id}`;
      const [info, sched] = await Promise.all([this.json(base), this.json(`${base}/schedule`).catch(() => ({}))]);
      return normalizeTeam(info, sched, l, id);
    });
  }
  async standings(leagueId: string): Promise<Standings> {
    const l = leagueById(leagueId);
    if (!l || !l.standings) return { league: leagueId, columns: [], groups: [] };
    return this.cache.get(`sports:st:${l.id}`, 600_000, async () => normalizeStandings(await this.json(`${V2}/sports/${l.sport}/${l.slug}/standings`), l));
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
      return { league: l.id, boards: [...boards.filter((b) => b.rows.length), ...(await extraP)] };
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
            return { rank: i + 1, name: String(a.displayName ?? a.fullName ?? ''), headshot: id ? `https://a.espncdn.com/i/headshots/soccer/players/full/${id}.png` : undefined, teamLogo: tid ? `https://a.espncdn.com/i/teamlogos/soccer/500/${tid}.png` : undefined, teamId: tid, value: String(Math.round(Number(e.value ?? 0))) };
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
}

// ---------- game page ----------
const num = (s: unknown): number => {
  const m = /-?\d+(\.\d+)?/.exec(String(s ?? ''));
  return m ? Number(m[0]) : 0;
};

function perfFrom(l: J | undefined): Performer | undefined {
  if (!l?.athlete) return undefined;
  const a = l.athlete;
  return { name: a.displayName ?? a.fullName ?? '', short: a.shortName, headshot: https(a.headshot?.href), pos: a.position?.abbreviation, line: str(l.displayValue) ?? '' };
}

/** pure: ESPN summary JSON → the game page's model (every panel optional: a sport or a game state without it simply omits it) */
export function normalizeSummary(j: J, league: League): GameDetail {
  const comp = j.header?.competitions?.[0] ?? {};
  const cs = arr(comp.competitors);
  const ordered = [...cs].sort((a, b) => (a.homeAway === 'away' ? -1 : b.homeAway === 'away' ? 1 : Number(a.order ?? 0) - Number(b.order ?? 0)));
  const state = stateOf(comp.status?.type?.state ?? j.header?.status?.type?.state);
  const sideOf = (c: J): SportSide => {
    const t = c.team ?? {};
    const rec = arr(c.record).find((r) => r.type === 'total') ?? arr(c.record)[0];
    return { name: t.displayName ?? '', short: t.abbreviation ?? '', logo: https(t.logo ?? arr(t.logos)[0]?.href), color: hex(t.color), teamId: str(t.id), score: state === 'pre' ? undefined : str(c.score), record: str(rec?.displayValue ?? rec?.summary), winner: c.winner === true ? true : undefined };
  };
  const sides = ordered.slice(0, 2).map(sideOf) as [SportSide, SportSide];
  const detail = str(comp.status?.type?.shortDetail) ?? str(comp.status?.type?.detail) ?? '';
  const game: SportGame = { id: String(j.header?.id ?? comp.id ?? ''), name: sides.length === 2 ? `${sides[0].name} at ${sides[1].name}` : '', start: comp.date ?? '', state, detail, venue: str(j.gameInfo?.venue?.fullName), broadcast: str(arr(j.broadcasts)[0]?.media?.shortName) ?? str(arr(comp.broadcasts)[0]?.media?.shortName), sides: sides.length === 2 ? sides : undefined };
  const idToSide = new Map<string, 'away' | 'home'>(ordered.slice(0, 2).map((c, i) => [String(c.team?.id), i === 0 ? 'away' : 'home']));
  const out: GameDetail = { league: league.id, game, info: { venue: game.venue, broadcast: game.broadcast, attendance: j.gameInfo?.attendance ? Number(j.gameInfo.attendance).toLocaleString('en-US') : undefined, weather: str(j.gameInfo?.weather?.displayValue), officials: arr(j.gameInfo?.officials).map((o) => str(o.displayName ?? o.fullName)).filter((x): x is string => !!x).slice(0, 4) } };
  const ls = ordered.slice(0, 2).map((c) => arr(c.linescores).map((l) => str(l.displayValue) ?? '0'));
  if (ls.length === 2 && ls[0]!.length && state !== 'pre') {
    const n = Math.max(ls[0]!.length, ls[1]!.length);
    const label = (i: number) => (league.sport === 'soccer' ? (i === 0 ? '1st' : i === 1 ? '2nd' : 'ET') : league.sport === 'baseball' ? String(i + 1) : league.sport === 'hockey' ? (i < 3 ? `P${i + 1}` : 'OT') : i < 4 ? `Q${i + 1}` : 'OT');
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
        columns: arr(g.labels ?? g.names).map(String),
        rows: arr(g.athletes).slice(0, 24).map((a) => ({ name: a.athlete?.displayName ?? '', pos: a.athlete?.position?.abbreviation, headshot: https(a.athlete?.headshot?.href), values: arr(a.stats).map(String) })),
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
  const tl = (list: J[], kindOf: (p: J) => string | undefined): TimelineItem[] =>
    list.map((p, i) => ({
      id: String(p.id ?? i), clock: str(p.clock?.displayValue) ?? '', period: p.period?.number ? String(p.period.number) : undefined, text: String(p.text ?? p.shortText ?? p.type?.text ?? '').trim(), side: idToSide.get(String(p.team?.id)), kind: kindOf(p),
      score: p.awayScore != null && p.homeScore != null ? `${p.awayScore}–${p.homeScore}` : undefined, scoring: p.scoringPlay === true || p.awayScore != null,
    })).filter((x) => x.text);
  if (arr(j.scoringPlays).length) out.timeline = tl(arr(j.scoringPlays), (p) => str(p.type?.abbreviation));
  else if (arr(j.keyEvents).length) out.timeline = tl(arr(j.keyEvents).filter((e) => e.scoringPlay || /goal|card|substitution|penalty|half|full time|kickoff|var/i.test(String(e.type?.text ?? ''))), (p) => (/yellow/i.test(p.type?.text) ? 'yellow' : /red/i.test(p.type?.text) ? 'red' : p.scoringPlay ? 'goal' : /sub/i.test(p.type?.text) ? 'sub' : undefined)).slice(0, 80);
  else if (arr(j.plays).length) out.timeline = tl(arr(j.plays).filter((p) => p.scoringPlay), () => 'score').slice(-60);
  if (j.article?.headline) out.recap = { headline: String(j.article.headline), summary: str(j.article.description) };
  return out;
}
