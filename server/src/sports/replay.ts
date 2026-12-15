// Watch replay (Dec 2026): a finished game, fetched only when someone asks, through Sportarr, then played from Jellyfin's Sports library.
// Sportarr 4.1.x API (Sportarr/Sportarr src/Endpoints, checked against the live NAS 11 Dec 2026):
//   GET  /api/leagues                          leagues already added (externalId = sportarr.net "lg-000030")
//   POST /api/leagues                          add one: monitorType "None" (nothing is grabbed by itself), searchForMissingEvents false;
//                                              a team league syncs only with a team picked, so keepAllEvents + one team syncs every game
//   GET  /api/leagues/external/{ext}/teams     idTeam / strTeam / strTeamShort / strAlternate
//   GET  /api/leagues/{id}/seasons             season names ("2026", "2025-2026")
//   GET  /api/leagues/{id}/events?season=&pageSize=   { records: [{ id, title, eventDate, homeTeamName, awayTeamName, hasFile, filePath }] }
//   POST /api/event/{id}/search                interactive search, answered in place (36 s for an F1 race): { results: [{ approved, score, title, ... }] }
//   POST /api/release/grab                     { ...release, eventId } — sent straight to the download client, not queued behind Sportarr's tasks
//   GET  /api/events/{id}                      hasFile + filePath once imported (24 s after the grab for an F1 race)
// Sportarr runs its own tasks one at a time and a newly added league starts with a long history sync, so its automatic search would wait
// behind it; the interactive search + grab above does not.
import { REPLAY_STEPS, type ReplayRequest, type ReplayState } from '../../../shared/replay';

/** the app's leagues (ESPN ids) → the sportarr.net league (stable ids, read from Sportarr's league search on 11 Dec 2026). Golf and tennis are
 *  left out (a multi-day tournament is not one game); college basketball has no sportarr.net league. */
export const SPORTARR_LEAGUES: Record<string, { ext: string; name: string; sport: string; teams: boolean }> = {
  nfl: { ext: 'lg-000032', name: 'NFL', sport: 'Football', teams: true },
  nba: { ext: 'lg-000030', name: 'NBA', sport: 'Basketball', teams: true },
  mlb: { ext: 'lg-000060', name: 'MLB', sport: 'Baseball', teams: true },
  nhl: { ext: 'lg-000028', name: 'NHL', sport: 'Hockey', teams: true },
  wnba: { ext: 'lg-000151', name: 'WNBA', sport: 'Basketball', teams: true },
  'college-football': { ext: 'lg-000115', name: 'NCAA Division 1', sport: 'Football', teams: true },
  'eng.1': { ext: 'lg-000001', name: 'English Premier League', sport: 'Soccer', teams: true },
  'usa.1': { ext: 'lg-000014', name: 'American Major League Soccer', sport: 'Soccer', teams: true },
  'esp.1': { ext: 'lg-000007', name: 'Spanish La Liga', sport: 'Soccer', teams: true },
  'ger.1': { ext: 'lg-000004', name: 'German Bundesliga', sport: 'Soccer', teams: true },
  'ita.1': { ext: 'lg-000005', name: 'Italian Serie A', sport: 'Soccer', teams: true },
  'fra.1': { ext: 'lg-000006', name: 'French Ligue 1', sport: 'Soccer', teams: true },
  'uefa.champions': { ext: 'lg-000116', name: 'UEFA Champions League', sport: 'Soccer', teams: true },
  'uefa.europa': { ext: 'lg-000117', name: 'UEFA Europa League', sport: 'Soccer', teams: true },
  'mex.1': { ext: 'lg-000016', name: 'Mexican Primera League', sport: 'Soccer', teams: true },
  '267979': { ext: 'lg-000053', name: 'English Prem Rugby', sport: 'Rugby', teams: true },
  '180659': { ext: 'lg-000355', name: 'Six Nations Championship', sport: 'Rugby', teams: true },
  '164205': { ext: 'lg-000205', name: 'Rugby World Cup', sport: 'Rugby', teams: true },
  '3': { ext: 'lg-000055', name: 'Australian National Rugby League', sport: 'Rugby', teams: true },
  f1: { ext: 'lg-000278', name: 'Formula 1', sport: 'Motorsport', teams: false },
  'nascar-premier': { ext: 'lg-000033', name: 'NASCAR Cup Series', sport: 'Motorsport', teams: false },
  irl: { ext: 'lg-000027', name: 'IndyCar Series', sport: 'Motorsport', teams: false },
  ufc: { ext: 'lg-000079', name: 'UFC', sport: 'Combat', teams: false },
};

export interface SpTeam { idTeam?: string; strTeam?: string; strTeamShort?: string | null; strAlternate?: string | null }
export interface SpEvent { id: number; title?: string; eventDate: string; homeTeamName?: string | null; awayTeamName?: string | null; hasFile?: boolean; filePath?: string | null }
export interface SpRelease { approved?: boolean; score?: number; title?: string; [k: string]: unknown }

const FILLER = new Set(['fc', 'cf', 'sc', 'afc', 'ac', 'cd', 'club', 'the', 'de', 'cfc', 'sv', 'fk', 'ss', 'as', 'us', 'rc', 'ud', 'vs', 'at', 'v']);
/** lower case, no accents, no club filler words ("FC Dallas" → "dallas", "CF Montréal" → "montreal") */
export function normName(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !FILLER.has(w))
    .join(' ');
}

/** the same team under two spellings: equal after normName, one inside the other ("portland timbers" / "timbers"), or the same last word of 4+ letters */
export function sameTeam(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const inside = (p: string, q: string) => ` ${q} `.includes(` ${p} `);
  if (inside(x, y) || inside(y, x)) return true;
  const lx = x.split(' ').pop()!;
  const ly = y.split(' ').pop()!;
  return lx === ly && lx.length >= 4;
}

export function pickTeam(teams: SpTeam[], name: string): SpTeam | undefined {
  return teams.find((t) => normName(t.strTeam) === normName(name)) ?? teams.find((t) => [t.strTeam, t.strAlternate, t.strTeamShort].some((n) => sameTeam(n, name)));
}

const WINDOW_MS = 36 * 3600_000;
/** a race weekend or fight card runs up to 4 days from ESPN's start */
const WEEKEND_MS = 4 * 24 * 3600_000;
/** the sessions around the main event: practice, qualifying, sprint, prelims, weigh-ins */
const SIDE_SESSION = /\b(practice|fp[123]|free practice|qualifying|quali|shootout|sprint|warm ?up|prelims?|early prelims|weigh[- ]?ins?|press conference|pre-?race|post-?race)\b/i;
const words = (s: string) => new Set(normName(s).split(' ').filter((w) => w.length > 2));

/**
 * The Sportarr event for an ESPN game. A team game: both sides match (either order) within 36 h of the start, closest first.
 * A race / card / tournament: among the events of that weekend sharing a word with the game's name, the one starting closest to the
 * game's start (ESPN's F1 start is the race; Sportarr also lists practice and qualifying).
 */
export function pickEvent(events: SpEvent[], g: ReplayRequest): SpEvent | undefined {
  const at = Date.parse(g.start);
  const near = events.filter((e) => Math.abs(Date.parse(e.eventDate) - at) <= WINDOW_MS);
  const dist = (e: SpEvent) => Math.abs(Date.parse(e.eventDate) - at);
  if (g.sides) {
    const [a, b] = g.sides;
    const hit = near.filter((e) => (sameTeam(e.homeTeamName, a) && sameTeam(e.awayTeamName, b)) || (sameTeam(e.homeTeamName, b) && sameTeam(e.awayTeamName, a)) || (!e.homeTeamName && sameTeam(e.title, a) && sameTeam(e.title, b)));
    return hit.sort((x, y) => dist(x) - dist(y))[0];
  }
  // races and fight cards: ESPN's start is the weekend's first session (Practice 1), the replay is the main event days later
  const weekend = events.filter((e) => {
    const t = Date.parse(e.eventDate);
    return t >= at - WINDOW_MS && t <= at + WEEKEND_MS;
  });
  const want = words(g.name);
  const named = weekend.filter((e) => [...words(e.title ?? '')].some((w) => want.has(w)));
  const pool = named.length ? named : near;
  const main = pool.filter((e) => !SIDE_SESSION.test(e.title ?? ''));
  return (main.length ? main : pool).sort((x, y) => dist(x) - dist(y))[0];
}

/** Sportarr's own verdict: approved releases only, best score first */
export function rankReleases(rs: SpRelease[]): SpRelease[] {
  return rs.filter((r) => r.approved).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}

/** the season names that can hold a game starting in `year` ("2026", "2025-2026", "2026-2027") */
export function seasonsFor(all: string[], start: string): string[] {
  const y = new Date(start).getUTCFullYear();
  const want = [`${y}`, `${y - 1}-${y}`, `${y}-${y + 1}`, `${y - 1}/${y}`, `${y}/${y + 1}`, `${y - 1}-${String(y).slice(2)}`, `${y}-${String(y + 1).slice(2)}`];
  const hit = all.filter((s) => want.includes(s.trim()));
  return hit.length ? hit : [`${y}`];
}

export interface ReplayDeps {
  url: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  /**
   * ask Jellyfin to list a new file: `path` given = just that league's folder (seconds once the league is in the library), else the
   * Sports libraries; deep = the whole-server scan (needed while the library is still empty)
   */
  scan: (deep: boolean, path?: string) => Promise<void>;
  /** pay for a search made ahead of a tap (shared indexer budget, 'resolve'); false = skip the early search */
  spendAhead?: (requests: number) => boolean;
  /** most early searches an hour (SPORTS_REPLAY_AHEAD_PER_HOUR, default 12) */
  aheadPerHour?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
}

interface Job { state: ReplayState; at: number; run?: Promise<void> }

/** what an early search found for one game: its Sportarr event and the approved copies, best first */
interface Prepared { eventId: number; title: string; filePath: string | null; releases: SpRelease[] }
interface Ahead { at: number; run: Promise<Prepared | null> }

const KEEP_READY_MS = 10 * 60_000;
const KEEP_NONE_MS = 30 * 60_000;
/** an early search's copies stay good this long (Sportarr's own search cache is 5 min; download links last far longer) */
const AHEAD_TTL_MS = 30 * 60_000;
/** Sportarr asks the indexers up to six query forms per event search (EventQuery: "Formula 1 2026 Round23" … "Formula1 2026") */
const SEARCH_COST = 6;

export class SportsReplay {
  private jobs = new Map<string, Job>();
  private ahead = new Map<string, Ahead>();
  private aheadStamps: number[] = [];
  private fetchImpl: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  constructor(private d: ReplayDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = d.now ?? Date.now;
  }

  static fromEnv(env: NodeJS.ProcessEnv, deps: Omit<ReplayDeps, 'url' | 'apiKey'>): SportsReplay | null {
    return env.SPORTARR_URL && env.SPORTARR_API_KEY && env.SPORTS_REPLAY !== 'off' ? new SportsReplay({ ...deps, url: env.SPORTARR_URL.replace(/\/$/, ''), apiKey: env.SPORTARR_API_KEY }) : null;
  }

  static covers(league: string): boolean {
    return !!SPORTARR_LEAGUES[league];
  }

  status(league: string, id: string): ReplayState {
    if (!SportsReplay.covers(league)) return { state: 'unavailable' };
    const j = this.jobs.get(`${league}:${id}`);
    if (!j) return { state: 'idle' };
    const age = this.now() - j.at;
    if ((j.state.state === 'ready' && age > KEEP_READY_MS) || (j.state.state === 'none' && age > KEEP_NONE_MS)) {
      this.jobs.delete(`${league}:${id}`);
      return { state: 'idle' };
    }
    return j.state;
  }

  /**
   * Search for one finished game before anyone asks (the game page is open): adds its league, finds its event and runs Sportarr's
   * search, so a tap on Watch replay goes straight to the fetch. Nothing is grabbed. Measured 12 Dec 2026: Sportarr's event search
   * took 30-36 s (six query forms, one after another), the same search again 0.3 s.
   */
  prepareAhead(g: ReplayRequest): void {
    if (!SportsReplay.covers(g.league)) return;
    const key = `${g.league}:${g.id}`;
    const have = this.ahead.get(key);
    if (have && this.now() - have.at < AHEAD_TTL_MS) return;
    if (this.jobs.has(key)) return;
    const hourAgo = this.now() - 3_600_000;
    this.aheadStamps = this.aheadStamps.filter((t) => t > hourAgo);
    if (this.aheadStamps.length >= (this.d.aheadPerHour ?? 12)) return;
    if (this.d.spendAhead && !this.d.spendAhead(SEARCH_COST)) return;
    this.aheadStamps.push(this.now());
    const run = this.find(g).catch((e) => {
      this.d.log?.(`replay ${key}: early search failed: ${e instanceof Error ? e.message : String(e)}`);
      this.ahead.delete(key);
      return null;
    });
    this.ahead.set(key, { at: this.now(), run });
  }

  /** start (or join) the fetch of one game; answers at once with the current state. `findItem`: the Jellyfin item at a path (the asker's session) */
  request(g: ReplayRequest, findItem: (path: string) => Promise<string | null>): ReplayState {
    const cur = this.status(g.league, g.id);
    if (cur.state !== 'idle' && cur.state !== 'none') return cur;
    const key = `${g.league}:${g.id}`;
    const job: Job = { state: { state: 'finding', step: 1, steps: REPLAY_STEPS }, at: this.now() };
    this.jobs.set(key, job);
    const set = (s: ReplayState) => {
      job.state = s;
      job.at = this.now();
    };
    // a search made ahead (still running or under 30 min old) is used as it is; a retry after "none" searches afresh
    const early = this.ahead.get(key);
    this.ahead.delete(key);
    const prepared = cur.state === 'idle' && early && this.now() - early.at < AHEAD_TTL_MS ? early.run : null;
    job.run = this.fetchGame(g, set, findItem, prepared).catch((e) => {
      this.d.log?.(`replay ${key} failed: ${e instanceof Error ? e.message : String(e)}`);
      set({ state: 'none' });
    });
    return job.state;
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), init.timeoutMs ?? 20_000);
    try {
      const r = await this.fetchImpl(`${this.d.url}${path}`, {
        method: init.method ?? 'GET',
        headers: { 'X-Api-Key': this.d.apiKey, accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: ctl.signal,
      });
      if (!r.ok) throw new Error(`Sportarr ${init.method ?? 'GET'} ${path.split('?')[0]} → HTTP ${r.status}`);
      const text = await r.text();
      return (text ? JSON.parse(text) : null) as T;
    } finally {
      clearTimeout(t);
    }
  }

  /** the league's Sportarr id, adding it (nothing monitored, no search) the first time */
  private async league(g: ReplayRequest): Promise<number> {
    const m = SPORTARR_LEAGUES[g.league]!;
    const have = await this.call<{ id: number; externalId?: string | null }[]>('/api/leagues');
    const hit = have.find((l) => l.externalId === m.ext);
    if (hit) return hit.id;
    let teamIds: string[] | undefined;
    if (m.teams) {
      const teams = await this.call<SpTeam[]>(`/api/leagues/external/${encodeURIComponent(m.ext)}/teams`, { timeoutMs: 60_000 });
      const t = (g.sides ?? []).map((n) => pickTeam(teams, n)?.idTeam).filter((x): x is string => !!x);
      // a team league syncs nothing without a team; keepAllEvents then keeps every game of the league
      teamIds = t.length ? [t[0]!] : teams[0]?.idTeam ? [teams[0].idTeam] : undefined;
    }
    const r = await this.call<{ id?: number; leagueId?: number }>('/api/leagues', {
      method: 'POST',
      timeoutMs: 60_000,
      body: { externalId: m.ext, name: m.name, sport: m.sport, monitored: true, monitorType: 'None', enableDvr: false, keepAllEvents: true, searchForMissingEvents: false, searchForCutoffUnmetEvents: false, monitoredTeamIds: teamIds },
    });
    const id = r.id ?? r.leagueId;
    if (!id) throw new Error('Sportarr did not return the new league');
    this.d.log?.(`replay: added ${m.name} to Sportarr (league ${id}, nothing monitored)`);
    return id;
  }

  /** the game's event, waiting for a newly added league's first sync (about a minute) */
  private async event(leagueId: number, g: ReplayRequest): Promise<SpEvent | undefined> {
    for (let i = 0; i < 20; i++) {
      // Sportarr 4.1 answers { totalEvents, seasons: [{ season: "2026", ... }] }; a bare list is accepted too
      type Season = { season?: string; name?: string } | string;
      const got = await this.call<Season[] | { seasons?: Season[] }>(`/api/leagues/${leagueId}/seasons`).catch(() => [] as Season[]);
      const seasons = Array.isArray(got) ? got : Array.isArray(got?.seasons) ? got.seasons : [];
      const names = seasons.map((s) => (typeof s === 'string' ? s : String(s.season ?? s.name ?? ''))).filter(Boolean);
      for (const season of seasonsFor(names, g.start)) {
        const page = await this.call<{ records?: SpEvent[] } | SpEvent[]>(`/api/leagues/${leagueId}/events?season=${encodeURIComponent(season)}&pageSize=2000`, { timeoutMs: 30_000 });
        const evs = Array.isArray(page) ? page : (page.records ?? []);
        const e = pickEvent(evs, g);
        if (e) return e;
      }
      await this.sleep(6_000);
    }
    return undefined;
  }

  /** the game's event and its approved copies (Sportarr's own matching and quality scoring; nothing is grabbed) */
  private async find(g: ReplayRequest, onSearch?: () => void): Promise<Prepared | null> {
    const key = `${g.league}:${g.id}`;
    const lid = await this.league(g);
    const ev = await this.event(lid, g);
    if (!ev) {
      this.d.log?.(`replay ${key}: no Sportarr event for "${g.name}" ${g.start}`);
      return null;
    }
    if (ev.hasFile && ev.filePath) return { eventId: ev.id, title: ev.title ?? g.name, filePath: ev.filePath, releases: [] };
    const t0 = this.now();
    onSearch?.();
    const found = await this.call<{ results?: SpRelease[] } | SpRelease[]>(`/api/event/${ev.id}/search`, { method: 'POST', body: {}, timeoutMs: 150_000 });
    const releases = rankReleases(Array.isArray(found) ? found : (found.results ?? []));
    this.d.log?.(`replay ${key}: search ${Math.round((this.now() - t0) / 100) / 10} s, ${releases.length} approved`);
    return { eventId: ev.id, title: ev.title ?? g.name, filePath: null, releases };
  }

  private async fetchGame(g: ReplayRequest, set: (s: ReplayState) => void, findItem: (path: string) => Promise<string | null>, prepared: Promise<Prepared | null> | null): Promise<void> {
    const key = `${g.league}:${g.id}`;
    const t0 = this.now();
    const lap = (what: string) => this.d.log?.(`replay ${key}: ${what} at +${Math.round((this.now() - t0) / 100) / 10} s`);
    const step = (state: 'finding' | 'fetching', n: number) => set({ state, step: n, steps: REPLAY_STEPS });
    // an early search still running is most of its time in Sportarr's search (step 2); a fresh one says when it gets there
    if (prepared) step('finding', 2);
    const p = (prepared ? await prepared : null) ?? (await this.find(g, () => step('finding', 2)));
    if (!p) return set({ state: 'none' });
    let file = p.filePath;
    if (!file) {
      // the file may have arrived since an early search (someone else asked)
      const now = await this.call<SpEvent>(`/api/events/${p.eventId}`).catch(() => null);
      if (now?.hasFile && now.filePath) file = now.filePath;
    }
    if (!file) {
      if (!p.releases.length) {
        this.d.log?.(`replay ${key}: no copy of "${p.title}" yet`);
        return set({ state: 'none' });
      }
      step('fetching', 3);
      // the best copy first; a copy the download client refuses or that never imports gives way to the next one (three at most)
      for (const rel of p.releases.slice(0, 3)) {
        const ok = await this.call('/api/release/grab', { method: 'POST', body: { ...rel, eventId: p.eventId }, timeoutMs: 60_000 }).then(() => true, () => false);
        if (!ok) continue;
        lap(`grabbed "${rel.title}"`);
        file = await this.waitFile(p.eventId);
        if (file) break;
      }
      if (!file) return set({ state: 'none' });
      lap('imported');
    }
    step('fetching', 4);
    const item = await this.waitItem(file, findItem);
    if (item) lap('listed');
    set(item ? { state: 'ready', titleId: `jf-${item}` } : { state: 'none' });
  }

  /** the imported file's path, or null after 10 minutes (Sportarr's download monitor imports within downloadMonitorPollSeconds of the client finishing) */
  private async waitFile(eventId: number): Promise<string | null> {
    const until = this.now() + 10 * 60_000;
    while (this.now() < until) {
      await this.sleep(1_000);
      const e = await this.call<SpEvent>(`/api/events/${eventId}`).catch(() => null);
      if (e?.hasFile && e.filePath) return e.filePath;
    }
    return null;
  }

  /**
   * the Jellyfin item for the file: the league's own folder first (a known show lists a new episode in seconds), then the Sports
   * libraries, then the whole-server scan if the library is still empty (see scanAllLibraries). Sportarr's own Jellyfin
   * notification is not relied on (it failed on the first live import, 11 Dec 2026).
   */
  private async waitItem(path: string, findItem: (path: string) => Promise<string | null>): Promise<string | null> {
    await this.d.scan(false, path).catch(() => undefined);
    for (let i = 0; i < 90; i++) {
      const id = await findItem(path).catch(() => null);
      if (id) return id;
      if (i === 6) await this.d.scan(false).catch(() => undefined);
      if (i === 20) await this.d.scan(true).catch(() => undefined);
      await this.sleep(1_000);
    }
    return null;
  }
}
