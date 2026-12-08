// Formula 1 season analytics (round 29): the whole season's race results from Jolpica (the Ergast successor, no key) folded into
// a points progression per driver, podium / win counts, the latest race with places gained, and the constructors' table.
// Read through the VPN egress fetch; cached in memory by the caller's SwrCache. Nothing is stored.
import type { F1Driver, F1Result, F1Round, F1Season, F1Session } from '../../../shared/sports';
import type { SwrCache } from '../../../shared/swr';

type J = Record<string, any>;
const BASE = 'https://api.jolpi.ca/ergast/f1';
const TEAM_COLOR: Record<string, string> = {
  mercedes: '#27f4d2', ferrari: '#e8002d', red_bull: '#3671c6', mclaren: '#ff8000', aston_martin: '#229971', alpine: '#ff87bc', williams: '#64c4ff',
  rb: '#6692ff', haas: '#b6babd', sauber: '#52e252', audi: '#c0c0c0', cadillac: '#9aa3ad', racing_bulls: '#6692ff', kick_sauber: '#52e252',
};
const colorOf = (id: unknown): string => TEAM_COLOR[String(id ?? '')] ?? '#9aa0aa';
const num = (x: unknown): number => Number.parseFloat(String(x ?? '')) || 0;
const short = (n: string) => n.replace(/ Grand Prix$/i, ' GP');

const SESSION_KEYS: [string, F1Session['key'], string][] = [['FirstPractice', 'fp1', 'Practice 1'], ['SecondPractice', 'fp2', 'Practice 2'], ['ThirdPractice', 'fp3', 'Practice 3'], ['SprintQualifying', 'sq', 'Sprint qualifying'], ['SprintShootout', 'sq', 'Sprint shootout'], ['Sprint', 'sprint', 'Sprint'], ['Qualifying', 'quali', 'Qualifying']];
/** "2026-03-14" + "05:00:00Z" → ISO instant; undefined without a time (a date alone is not an instant) */
export function isoOf(date: unknown, time: unknown): string | undefined {
  if (!date || !time) return undefined;
  const t = Date.parse(`${date}T${String(time).replace(/Z?$/, 'Z')}`);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}
/** the weekend's sessions in start order, from the schedule row (only those the feed lists, with a time) */
export function sessionsOf(r: J): F1Session[] {
  const out: F1Session[] = [];
  for (const [field, key, name] of SESSION_KEYS) {
    const s = r?.[field];
    const start = isoOf(s?.date, s?.time);
    if (start) out.push({ key, name, start });
  }
  const race = isoOf(r?.date, r?.time);
  if (race) out.push({ key: 'race', name: 'Race', start: race });
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

export function foldSeason(sched: J, results: J): F1Season {
  const races: J[] = results?.MRData?.RaceTable?.Races ?? [];
  const all: J[] = sched?.MRData?.RaceTable?.Races ?? [];
  const season = String(results?.MRData?.RaceTable?.season ?? sched?.MRData?.RaceTable?.season ?? new Date().getFullYear());
  const done = new Set(races.map((r) => Number(r.round)));
  const rounds = all.map((r): F1Round => {
    const lat = Number.parseFloat(r.Circuit?.Location?.lat);
    const lng = Number.parseFloat(r.Circuit?.Location?.long);
    const sessions = sessionsOf(r);
    return { round: Number(r.round), name: String(r.raceName), short: short(String(r.raceName)), date: String(r.date), circuit: String(r.Circuit?.circuitName ?? ''), country: String(r.Circuit?.Location?.country ?? ''), done: done.has(Number(r.round)), start: isoOf(r.date, r.time), locality: r.Circuit?.Location?.locality ? String(r.Circuit.Location.locality) : undefined, ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : {}), ...(sessions.length ? { sessions } : {}) };
  });
  const byDriver = new Map<string, F1Driver>();
  const teams = new Map<string, { name: string; color: string; points: number; wins: number; progression: number[] }>();
  const order = races.map((r) => Number(r.round)).sort((a, b) => a - b);
  for (const r of races) {
    const idx = order.indexOf(Number(r.round));
    for (const x of (r.Results ?? []) as J[]) {
      const id = String(x.Driver?.driverId);
      let d = byDriver.get(id);
      if (!d) {
        d = { id, code: String(x.Driver?.code ?? x.Driver?.familyName?.slice(0, 3).toUpperCase() ?? id), name: `${x.Driver?.givenName ?? ''} ${x.Driver?.familyName ?? ''}`.trim(), team: String(x.Constructor?.name ?? ''), color: colorOf(x.Constructor?.constructorId), points: 0, wins: 0, podiums: 0, progression: new Array(order.length).fill(0) };
        byDriver.set(id, d);
      }
      const pts = num(x.points);
      d.team = String(x.Constructor?.name ?? d.team);
      d.color = colorOf(x.Constructor?.constructorId);
      d.progression[idx] = (d.progression[idx] ?? 0) + pts;
      d.points += pts;
      if (x.position === '1') d.wins++;
      if (Number(x.position) >= 1 && Number(x.position) <= 3) d.podiums++;
      const t = teams.get(String(x.Constructor?.constructorId)) ?? { name: String(x.Constructor?.name ?? ''), color: colorOf(x.Constructor?.constructorId), points: 0, wins: 0, progression: new Array(order.length).fill(0) };
      t.points += pts;
      t.progression[idx] = (t.progression[idx] ?? 0) + pts;
      if (x.position === '1') t.wins++;
      teams.set(String(x.Constructor?.constructorId), t);
    }
  }
  for (const r of races) {
    const idx = order.indexOf(Number(r.round));
    for (const x of (r.SprintResults ?? []) as J[]) {
      const d = byDriver.get(String(x.Driver?.driverId));
      const pts = num(x.points);
      if (!d || !pts) continue;
      d.progression[idx] = (d.progression[idx] ?? 0) + pts;
      d.points += pts;
      const t = teams.get(String(x.Constructor?.constructorId));
      if (t) {
        t.points += pts;
        t.progression[idx] = (t.progression[idx] ?? 0) + pts;
      }
    }
  }
  const drivers = [...byDriver.values()].map((d) => {
    let run = 0;
    return { ...d, progression: d.progression.map((p) => (run += p)) };
  }).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const lastRace = races.length ? races.reduce((a, b) => (Number(b.round) > Number(a.round) ? b : a)) : undefined;
  const last = lastRace && {
    round: Number(lastRace.round), name: String(lastRace.raceName), circuit: String(lastRace.Circuit?.circuitName ?? ''), locality: `${lastRace.Circuit?.Location?.locality ?? ''}, ${lastRace.Circuit?.Location?.country ?? ''}`, date: String(lastRace.date),
    results: ((lastRace.Results ?? []) as J[]).map((x): F1Result => {
      const grid = Number(x.grid) || 0;
      const pos = Number(x.position) || 0;
      return { pos: String(x.positionText ?? x.position), grid, driver: `${x.Driver?.givenName ?? ''} ${x.Driver?.familyName ?? ''}`.trim(), code: String(x.Driver?.code ?? ''), team: String(x.Constructor?.name ?? ''), color: colorOf(x.Constructor?.constructorId), time: String(x.Time?.time ?? x.status ?? ''), fastest: x.FastestLap?.Time?.time ? String(x.FastestLap.Time.time) : undefined, ...(Number(x.FastestLap?.rank) > 0 ? { flRank: Number(x.FastestLap.rank) } : {}), points: num(x.points), status: String(x.status ?? ''), delta: grid > 0 && pos > 0 ? grid - pos : 0 };
    }),
  };
  return { season, rounds, drivers, last, constructors: [...teams.values()].map((t) => {
    let run = 0;
    return { ...t, progression: t.progression.map((p) => (run += p)) };
  }).sort((a, b) => b.points - a.points) };
}

export class F1Source {
  constructor(private cache: SwrCache, private f: typeof fetch = fetch) {}
  private async json(path: string): Promise<J> {
    const r = await this.f(`${BASE}${path}`, { headers: { accept: 'application/json', 'user-agent': 'evsiu-cinema' }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Jolpica ${path} → ${r.status}`);
    return (await r.json()) as J;
  }
  /** Jolpica caps a page at 100 rows (~5 races), so a season's rows are paged and each race's rows merged */
  private async paged(path: string, key: 'Results' | 'SprintResults'): Promise<{ season?: string; races: Map<string, J> }> {
    const first = await this.json(`${path}?limit=100&offset=0`);
    const total = Number(first?.MRData?.total ?? 0);
    const pages: J[] = [first];
    for (let off = 100; off < total && pages.length < 12; off += 100) pages.push(await this.json(`${path}?limit=100&offset=${off}`));
    const races = new Map<string, J>();
    for (const pg of pages) {
      for (const r of (pg?.MRData?.RaceTable?.Races ?? []) as J[]) {
        const have = races.get(String(r.round));
        if (have) have[key] = [...(have[key] ?? []), ...(r[key] ?? [])];
        else races.set(String(r.round), { ...r, [key]: [...(r[key] ?? [])] });
      }
    }
    return { season: first?.MRData?.RaceTable?.season, races };
  }
  private async allResults(): Promise<J> {
    const [main, sprint] = await Promise.all([this.paged('/current/results.json', 'Results'), this.paged('/current/sprint.json', 'SprintResults').catch(() => null)]);
    // sprint weekends award points on Saturday too (not in the race results)
    for (const [round, r] of sprint?.races ?? []) {
      const have = main.races.get(round);
      if (have) have.SprintResults = r.SprintResults ?? [];
    }
    return { MRData: { RaceTable: { season: main.season, Races: [...main.races.values()] } } };
  }
  season(): Promise<F1Season> {
    return this.cache.get('f1:season', 10 * 60_000, async () => foldSeason(await this.json('/current.json?limit=40'), await this.allResults()));
  }
}
