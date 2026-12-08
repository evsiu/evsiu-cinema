// Free-source health (batch 1, wishlist section 8): a registry of every outside source with its kill switch and credit line, a state machine
// ok / stale / hidden per source, a canary probe per source, and the degrade rules (serve cached data, or hide the module).
//   1 failure          -> still ok (logged)
//   2 in a row         -> stale   (serve the last good cache, the page shows "as of")
//   3 in a row, or the canary's shape wrong twice -> hidden (module removed, never an error toast)
//   first success after hidden -> stale for one more success, then ok (hysteresis, no flapping)
//   HTTP 429           -> rate_limited: back off, serve cache, does NOT count towards hidden
//   hidden             -> one trial fetch every 15 min (half-open), so a source that comes back is used again without waiting for the nightly canary
// Sources NOT reachable from the NAS (NBA cdn / stats, F1 livetiming, ClubElo, tennis-data, Sackmann, Understat) are deliberately absent.
import type { SourceHealth, SourceHealthReport, SourceState } from '../../../shared/sports-data';
import { politeFetch, RateLimiter, UpstreamError } from './sports-infra';

export interface SourceDef {
  id: string;
  label: string;
  /** env var: set to "off" to switch the source off (its modules disappear, nothing is fetched) */
  killSwitch: string;
  /** shown wherever the source feeds a panel */
  credit: string;
  /** canary: cheap request + the check that the answer still has the shape we parse */
  canary: { url: string; method?: 'GET' | 'HEAD'; check: (body: unknown, headers: Headers) => boolean; maxAgeDays?: number; lastModified?: boolean };
  critical?: boolean;
}

const year = (now = Date.now()) => new Date(now).getUTCFullYear();
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object';
const hasKey = (x: unknown, ...path: string[]): boolean => { let c: unknown = x; for (const k of path) { if (!isObj(c) || !(k in c)) return false; c = c[k]; } return true; };

export const SOURCES: SourceDef[] = [
  { id: 'espn', label: 'ESPN', killSwitch: 'SRC_ESPN', credit: 'Scores and stats from ESPN', critical: true, canary: { url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard', check: (b) => hasKey(b, 'events') } },
  { id: 'espn-core', label: 'ESPN core', killSwitch: 'SRC_ESPN_CORE', credit: 'Team and player statistics from ESPN', canary: { url: 'https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2027/types/2/teams/13/statistics', check: (b) => hasKey(b, 'splits', 'categories') } },
  { id: 'mlb', label: 'MLB Stats API', killSwitch: 'SRC_MLB', credit: 'MLB data from statsapi.mlb.com (MLB Advanced Media)', critical: true, canary: { url: 'https://statsapi.mlb.com/api/v1/schedule?sportId=1', check: (b) => hasKey(b, 'dates') } },
  { id: 'savant', label: 'Baseball Savant', killSwitch: 'SRC_SAVANT', credit: 'Statcast data from Baseball Savant (MLB). Non-commercial, per-player requests only', canary: { url: `https://baseballsavant.mlb.com/leaderboard/sprint_speed?year=${year() - 1}&min=100&csv=true`, method: 'GET', check: (b) => typeof b === 'string' && /player_id|last_name/i.test(b.slice(0, 400)) } },
  { id: 'nhl', label: 'NHL API', killSwitch: 'SRC_NHL', credit: 'NHL data from api-web.nhle.com', critical: true, canary: { url: 'https://api-web.nhle.com/v1/schedule/now', check: (b) => hasKey(b, 'gameWeek') } },
  { id: 'moneypuck', label: 'MoneyPuck', killSwitch: 'SRC_MONEYPUCK', credit: 'Hockey xG data from MoneyPuck.com', canary: { url: `https://moneypuck.com/moneypuck/playerData/seasonSummary/${year()}/regular/teams.csv`, method: 'HEAD', check: () => true, lastModified: true, maxAgeDays: 4 } },
  { id: 'nflverse', label: 'nflverse', killSwitch: 'SRC_NFLVERSE', credit: 'NFL data from nflverse (CC BY 4.0)', canary: { url: 'https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv', method: 'HEAD', check: () => true, lastModified: true, maxAgeDays: 7 } },
  { id: 'openf1', label: 'OpenF1', killSwitch: 'SRC_OPENF1', credit: 'F1 timing data from OpenF1 (openf1.org)', canary: { url: `https://api.openf1.org/v1/meetings?year=${year() - 1}`, check: (b) => Array.isArray(b) && b.length > 0 && hasKey(b[0], 'meeting_key') } },
  { id: 'jolpica', label: 'Jolpica F1', killSwitch: 'SRC_JOLPICA', credit: 'F1 results from the Jolpica-F1 API', canary: { url: 'https://api.jolpi.ca/ergast/f1/current.json', check: (b) => hasKey(b, 'MRData', 'RaceTable') } },
  { id: 'f1db', label: 'f1db', killSwitch: 'SRC_F1DB', credit: 'F1 history from f1db (CC BY 4.0)', canary: { url: 'https://raw.githubusercontent.com/f1db/f1db/main/README.md', method: 'HEAD', check: () => true } },
  { id: 'cricsheet', label: 'Cricsheet', killSwitch: 'SRC_CRICSHEET', credit: 'Ball-by-ball cricket data from Cricsheet (ODC-By)', canary: { url: 'https://cricsheet.org/downloads/recently_added_2_json.zip', method: 'HEAD', check: () => true, lastModified: true, maxAgeDays: 7 } },
  { id: 'statsbomb', label: 'StatsBomb open data', killSwitch: 'SRC_STATSBOMB', credit: 'Historical soccer data by StatsBomb (open data)', canary: { url: 'https://raw.githubusercontent.com/statsbomb/open-data/master/data/competitions.json', check: (b) => Array.isArray(b) && b.length > 0 && hasKey(b[0], 'competition_id') } },
  { id: 'wikipedia', label: 'Wikipedia', killSwitch: 'SRC_WIKIPEDIA', credit: 'Olympic medal tables and schedule from Wikipedia (CC BY-SA 4.0)', canary: { url: 'https://en.wikipedia.org/w/index.php?action=raw&title=2024_Summer_Olympics_medal_table', method: 'GET', check: (b) => typeof b === 'string' && /gold_[A-Z]{3}\s*=/.test(b) } },
  { id: 'open-meteo', label: 'Open-Meteo', killSwitch: 'SRC_OPEN_METEO', credit: 'Weather data by Open-Meteo.com', canary: { url: 'https://api.open-meteo.com/v1/forecast?latitude=39.278&longitude=-76.623&current=weather_code', check: (b) => hasKey(b, 'current', 'weather_code') } },
];
export const sourceById = (id: string): SourceDef | undefined => SOURCES.find((s) => s.id === id);
export const isEnabled = (id: string, env: Record<string, string | undefined> = process.env): boolean => {
  const s = sourceById(id);
  return !!s && String(env[s.killSwitch] ?? '').toLowerCase() !== 'off';
};

interface Rec { state: SourceState; consecutiveFail: number; shapeFail: number; lastOk?: number; lastFail?: number; note?: string; rateLimitedUntil?: number; recovering?: boolean; trialAt?: number }
/** a hidden source gets one trial fetch this often (the nightly canary was the only way back: a source hidden at 06:00 stayed dark until 03:00) */
export const HIDDEN_RETRY_MS = 15 * 60_000;
export type HealthLog = (entry: { event: 'source_state'; source: string; from: SourceState; to: SourceState; note?: string }) => void;

/** the state machine. Pure apart from the clock and the log callback; the persistence hook lets the caller keep it across restarts. */
export class HealthBook {
  private recs = new Map<string, Rec>();
  constructor(private now: () => number = Date.now, private log: HealthLog = () => undefined, private persist?: (snapshot: Record<string, Rec>) => void, initial?: Record<string, Rec>) {
    if (initial) for (const [k, v] of Object.entries(initial)) this.recs.set(k, v);
  }
  private rec(id: string): Rec {
    let r = this.recs.get(id);
    if (!r) { r = { state: 'ok', consecutiveFail: 0, shapeFail: 0 }; this.recs.set(id, r); }
    return r;
  }
  private move(id: string, r: Rec, to: SourceState, note?: string): void {
    if (r.state !== to) { this.log({ event: 'source_state', source: id, from: r.state, to, ...(note ? { note } : {}) }); r.state = to; }
  }
  success(id: string): void {
    const r = this.rec(id);
    r.lastOk = this.now(); r.consecutiveFail = 0; r.shapeFail = 0; r.rateLimitedUntil = undefined; r.note = undefined;
    // hidden -> stale (one more good cycle needed) -> ok; stale from plain failures -> ok at once
    if (r.state === 'hidden') { this.move(id, r, 'stale'); r.recovering = true; } else if (r.state === 'stale') { this.move(id, r, 'ok'); r.recovering = false; }
    this.persist?.(Object.fromEntries(this.recs));
  }
  failure(id: string, err: unknown, shape = false): void {
    const r = this.rec(id);
    const e = err instanceof UpstreamError ? err : undefined;
    r.lastFail = this.now();
    r.note = e ? `HTTP ${e.status}` : shape ? 'shape changed' : String((err as Error)?.message ?? err).slice(0, 120);
    if (e?.rateLimited) {
      // back off 15 min, doubling up to 6 h per consecutive 429; never counts towards hidden
      const prev = r.rateLimitedUntil && r.rateLimitedUntil > this.now() ? r.rateLimitedUntil - this.now() : 7.5 * 60_000;
      r.rateLimitedUntil = this.now() + Math.min(6 * 3600_000, prev * 2);
      r.note = 'rate limited';
      this.persist?.(Object.fromEntries(this.recs));
      return;
    }
    r.consecutiveFail++;
    if (shape) r.shapeFail++;
    r.recovering = false;
    if (r.consecutiveFail >= 3 || r.shapeFail >= 2) this.move(id, r, 'hidden', r.note);
    else if (r.consecutiveFail >= 2) this.move(id, r, 'stale', r.note);
    this.persist?.(Object.fromEntries(this.recs));
  }
  state(id: string): SourceState { return this.recs.get(id)?.state ?? 'ok'; }
  backedOff(id: string): boolean { const r = this.recs.get(id); return !!r?.rateLimitedUntil && r.rateLimitedUntil > this.now(); }
  /** may a module that depends on this source be drawn at all? (enabled, and not hidden) */
  visible(id: string, env: Record<string, string | undefined> = process.env): boolean { return isEnabled(id, env) && this.state(id) !== 'hidden'; }
  /** should a fetch go upstream now? (enabled, not in a rate-limit back-off, and not hidden, except for one trial fetch per HIDDEN_RETRY_MS) */
  mayFetch(id: string, env: Record<string, string | undefined> = process.env): boolean {
    if (!isEnabled(id, env) || this.backedOff(id)) return false;
    if (this.state(id) !== 'hidden') return true;
    const r = this.rec(id);
    const t = this.now();
    const since = Math.max(r.lastFail ?? 0, r.trialAt ?? 0);
    if (t - since < HIDDEN_RETRY_MS) return false;
    r.trialAt = t; // one caller takes the trial; the rest wait for its answer (success() reopens, failure() restarts the wait)
    return true;
  }
  report(env: Record<string, string | undefined> = process.env): SourceHealthReport {
    const t = this.now();
    return {
      asOf: t,
      sources: SOURCES.map((s): SourceHealth => {
        const r = this.recs.get(s.id);
        const enabled = isEnabled(s.id, env);
        return {
          id: s.id, label: s.label, enabled, killSwitch: s.killSwitch, credit: s.credit,
          state: !enabled ? 'hidden' : r?.state ?? 'ok',
          consecutiveFail: r?.consecutiveFail ?? 0,
          ...(r?.lastOk ? { lastOk: r.lastOk, ageSec: Math.round((t - r.lastOk) / 1000) } : {}),
          ...(r?.lastFail ? { lastFail: r.lastFail } : {}),
          ...(!enabled ? { note: `switched off (${s.killSwitch}=off)` } : r?.note ? { note: r.note } : {}),
        };
      }),
    };
  }
  snapshot(): Record<string, Rec> { return Object.fromEntries(this.recs); }
}

/** run one canary. Records success / failure in the book and returns whether it passed. Never throws. */
export async function probeSource(def: SourceDef, book: HealthBook, f: typeof fetch, limiter?: RateLimiter, now: () => number = Date.now): Promise<boolean> {
  if (!isEnabled(def.id)) return false;
  const get = politeFetch(f, limiter);
  try {
    const head = def.canary.method === 'HEAD';
    const r = await get(def.canary.url, { method: head ? 'HEAD' : 'GET', timeoutMs: 12_000 });
    let body: unknown = undefined;
    if (!head) {
      const text = await r.text();
      try { body = JSON.parse(text); } catch { body = text; }
    }
    if (def.canary.lastModified) {
      const lm = Date.parse(r.headers.get('last-modified') ?? '');
      const max = (def.canary.maxAgeDays ?? 7) * 86_400_000;
      if (!Number.isFinite(lm) || now() - lm > max) { book.failure(def.id, new Error('older than its freshness limit')); return false; }
    }
    if (!def.canary.check(body, r.headers)) { book.failure(def.id, new Error('shape'), true); return false; }
    book.success(def.id);
    return true;
  } catch (e) {
    book.failure(def.id, e);
    return false;
  }
}

/** all canaries, one second apart (about 13 requests: well inside every provider's budget) */
export async function probeAll(book: HealthBook, f: typeof fetch, limiter?: RateLimiter, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<SourceHealthReport> {
  for (const s of SOURCES) {
    await probeSource(s, book, f, limiter);
    await sleep(1000);
  }
  return book.report();
}
