// Sports fixtures from Sportarr (live mode). Sportarr publishes no OpenAPI document; the call follows its source at
// Sportarr/Sportarr@66bbf979 (v4.1.10):
//   GET /api/calendar?start=&end=   src/Endpoints/SearchAndCalendarEndpoints.cs — monitored events in the window,
//                                   ordered by EventDate → EventResponse[] (src/Sportarr.Data/Models/Event.cs), camelCase:
//                                   id, title, sport, leagueName, homeTeamName, awayTeamName, eventDate (UTC),
//                                   broadcast, monitored, hasFile, homeScore, awayScore, status, thumbUrl
// Auth: X-Api-Key (Sportarr's API key, Settings → General). Config: SPORTARR_URL, SPORTARR_API_KEY.
// Events with a file are already in Jellyfin (catalog.sports() lists those); Sportarr adds the upcoming fixtures.
import type { SportsEvent } from '../../../shared/types';

export interface SportarrEvent {
  id: number;
  title: string;
  sport?: string;
  leagueName?: string | null;
  homeTeamName?: string | null;
  awayTeamName?: string | null;
  eventDate: string;
  broadcast?: string | null;
  monitored?: boolean;
  hasFile?: boolean;
  homeScore?: string | null;
  awayScore?: string | null;
  status?: string | null;
}

const utc = (s: string): number => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
const LIVE_MS = 3 * 3600_000;

export function sportsFromSportarr(events: SportarrEvent[], now: number): SportsEvent[] {
  const out: SportsEvent[] = [];
  for (const e of events) {
    const at = utc(e.eventDate);
    if (!Number.isFinite(at)) continue;
    // finished and not recorded/downloaded: nothing to watch
    if (at + LIVE_MS < now && !e.hasFile) continue;
    const status: SportsEvent['status'] = at > now ? 'upcoming' : at + LIVE_MS >= now && !e.hasFile ? 'live' : 'replay';
    const league = e.leagueName || e.sport || 'Sports';
    const score = e.homeScore != null && e.awayScore != null && e.homeScore !== '' ? `${e.homeTeamName ?? 'Home'} ${e.homeScore} – ${e.awayScore} ${e.awayTeamName ?? 'Away'}` : undefined;
    out.push({
      id: `sportarr-${e.id}`,
      league,
      title: e.title,
      startsAt: new Date(at).toISOString(),
      status,
      score,
      art: { kind: 'proc', seed: `sportarr-${e.id}`, label: league, variant: 'backdrop' },
      // upcoming: Sportarr grabs it after it airs (or it plays on a live channel — linked to the guide afterwards)
      availability: e.hasFile ? { state: 'ready' } : { state: 'ondemand', note: e.broadcast ? `On ${e.broadcast}` : undefined },
    });
  }
  return out;
}

/** merge Sportarr fixtures into the Jellyfin-backed list (Jellyfin wins for the same title on the same day) */
export function mergeSports(jf: SportsEvent[], sp: SportsEvent[]): SportsEvent[] {
  const key = (e: SportsEvent) => `${e.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${e.startsAt.slice(0, 10)}`;
  const seen = new Set(jf.map(key));
  return [...jf, ...sp.filter((e) => !seen.has(key(e)))].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export class SportarrClient {
  private cached: { at: number; p: Promise<SportarrEvent[]> } | null = null;
  constructor(readonly url: string, private apiKey: string, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): SportarrClient | null {
    return env.SPORTARR_URL && env.SPORTARR_API_KEY ? new SportarrClient(env.SPORTARR_URL.replace(/\/$/, ''), env.SPORTARR_API_KEY, fetchImpl) : null;
  }

  /** monitored events from 6 h ago to `days` ahead (cached 5 min) */
  calendar(days = 7): Promise<SportarrEvent[]> {
    if (this.cached && this.now() - this.cached.at < 5 * 60_000) return this.cached.p;
    const start = new Date(this.now() - 6 * 3600_000).toISOString();
    const end = new Date(this.now() + days * 86_400_000).toISOString();
    const p = (async () => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 5000);
      try {
        const r = await this.fetchImpl(`${this.url}/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`, { headers: { 'X-Api-Key': this.apiKey, accept: 'application/json' }, signal: ctl.signal });
        if (!r.ok) throw new Error(`Sportarr /api/calendar → HTTP ${r.status}`);
        return (await r.json()) as SportarrEvent[];
      } finally {
        clearTimeout(t);
      }
    })();
    this.cached = { at: this.now(), p };
    p.catch(() => (this.cached = null));
    return p;
  }
}
