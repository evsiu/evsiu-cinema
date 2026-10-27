// Extra stat boards from the leagues' own free feeds, merged into a league's Leaders page next to ESPN's:
//   MLB  statsapi.mlb.com (OPS, batting average, ERA, WHIP) · headshots img.mlbstatic.com
//   NHL  api-web.nhle.com (plus/minus, ice time, save %, goals-against average, wins) · headshots assets.nhle.com
//   F1   Jolpica (Ergast successor): drivers' points, wins, constructors' points
// One GET per board, cached by the caller (15 min). Nothing here is required: a feed that fails just drops its boards.
import type { LeaderBoard, LeaderRow } from '../../shared/sports';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Fetch = typeof fetch;
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);

async function json(f: Fetch, url: string): Promise<J> {
  const r = await f(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json', 'user-agent': 'evsiu-cinema/1 (+https://cinema.evsiu.com)' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  return (await r.json()) as J;
}

const mlbHead = (id: unknown) => `https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:67:current.png/w_120,q_auto:best/v1/people/${id}/headshot/67/current`;

async function mlb(f: Fetch, year: number): Promise<LeaderBoard[]> {
  const get = async (cats: string, group: string) => json(f, `https://statsapi.mlb.com/api/v1/stats/leaders?leaderCategories=${cats}&season=${year}&limit=8&statGroup=${group}&sportId=1`).catch(() => ({}) as J);
  const [hit, pit] = await Promise.all([get('onBasePlusSlugging,battingAverage', 'hitting'), get('earnedRunAverage,walksAndHitsPerInningPitched', 'pitching')]);
  const label: Record<string, string> = { onBasePlusSlugging: 'OPS', battingAverage: 'Batting average', earnedRunAverage: 'ERA', walksAndHitsPerInningPitched: 'WHIP' };
  const out: LeaderBoard[] = [];
  for (const c of [...arr(hit.leagueLeaders), ...arr(pit.leagueLeaders)]) {
    const rows: LeaderRow[] = arr(c.leaders).slice(0, 8).map((e, i) => ({ rank: i + 1, name: String(e.person?.fullName ?? ''), headshot: e.person?.id ? mlbHead(e.person.id) : undefined, team: e.team?.name ? String(e.team.name).split(' ').slice(-1)[0] : undefined, value: String(e.value ?? '') })).filter((r) => r.name);
    if (rows.length && label[c.leaderCategory]) out.push({ key: `mlb.${c.leaderCategory}`, label: label[c.leaderCategory]!, rows });
  }
  return out;
}

async function nhl(f: Fetch): Promise<LeaderBoard[]> {
  const get = (kind: 'skater' | 'goalie', cats: string) => json(f, `https://api-web.nhle.com/v1/${kind}-stats-leaders/current?categories=${cats}&limit=8`).catch(() => ({}) as J);
  const [sk, gl] = await Promise.all([get('skater', 'plusMinus,toi'), get('goalie', 'savePctg,goalsAgainstAverage,wins')]);
  const fmt: Record<string, (v: number) => string> = {
    plusMinus: (v) => (v > 0 ? `+${v}` : String(v)),
    toi: (v) => `${Math.floor(v / 60)}:${String(Math.round(v % 60)).padStart(2, '0')}`,
    savePctg: (v) => v.toFixed(3).replace(/^0/, ''),
    goalsAgainstAverage: (v) => v.toFixed(2),
    wins: (v) => String(Math.round(v)),
  };
  const label: Record<string, string> = { plusMinus: 'Plus / minus', toi: 'Ice time per game', savePctg: 'Save %', goalsAgainstAverage: 'Goals against avg', wins: 'Goalie wins' };
  const out: LeaderBoard[] = [];
  for (const src of [sk, gl]) {
    for (const [cat, list] of Object.entries(src)) {
      if (!label[cat]) continue;
      const rows: LeaderRow[] = arr(list).slice(0, 8).map((e, i) => ({
        rank: i + 1,
        name: `${e.firstName?.default ?? ''} ${e.lastName?.default ?? ''}`.trim(),
        headshot: typeof e.headshot === 'string' && e.headshot.startsWith('https://assets.nhle.com/') ? e.headshot : undefined,
        team: e.teamAbbrev ? String(e.teamAbbrev) : undefined,
        teamLogo: typeof e.teamLogo === 'string' && e.teamLogo.startsWith('https://assets.nhle.com/') ? e.teamLogo : undefined,
        value: (fmt[cat] ?? String)(Number(e.value)),
      })).filter((r) => r.name);
      if (rows.length) out.push({ key: `nhl.${cat}`, label: label[cat]!, rows });
    }
  }
  return out;
}

async function f1(f: Fetch): Promise<LeaderBoard[]> {
  const [d, c] = await Promise.all([json(f, 'https://api.jolpi.ca/ergast/f1/current/driverStandings.json'), json(f, 'https://api.jolpi.ca/ergast/f1/current/constructorStandings.json').catch(() => ({}) as J)]);
  const ds = arr(d.MRData?.StandingsTable?.StandingsLists?.[0]?.DriverStandings);
  const cs = arr(c.MRData?.StandingsTable?.StandingsLists?.[0]?.ConstructorStandings);
  const drv = (e: J, value: string, i: number): LeaderRow => ({ rank: i + 1, name: `${e.Driver?.givenName ?? ''} ${e.Driver?.familyName ?? ''}`.trim(), team: e.Constructors?.[0]?.name, value });
  const out: LeaderBoard[] = [];
  if (ds.length) {
    out.push({ key: 'f1.points', label: 'Drivers’ points', rows: ds.slice(0, 10).map((e, i) => drv(e, String(e.points), i)) });
    const wins = [...ds].sort((a, b) => Number(b.wins) - Number(a.wins)).filter((e) => Number(e.wins) > 0).slice(0, 8);
    if (wins.length) out.push({ key: 'f1.wins', label: 'Race wins', rows: wins.map((e, i) => drv(e, String(e.wins), i)) });
  }
  if (cs.length) out.push({ key: 'f1.constructors', label: 'Constructors’ points', rows: cs.slice(0, 10).map((e, i) => ({ rank: i + 1, name: String(e.Constructor?.name ?? ''), value: String(e.points) })) });
  return out;
}

/** extra boards for a league id ([] for leagues without a feed here) */
export async function extraBoards(leagueId: string, f: Fetch, now: number): Promise<LeaderBoard[]> {
  const d = new Date(now);
  // MLB's season is the calendar year; between November and February the finished season is still the latest
  const year = d.getUTCMonth() < 2 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
  try {
    if (leagueId === 'mlb') return await mlb(f, year);
    if (leagueId === 'nhl') return await nhl(f);
    if (leagueId === 'f1') return await f1(f);
  } catch {
    /* a feed that fails drops its boards */
  }
  return [];
}
