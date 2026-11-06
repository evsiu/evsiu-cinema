// Live and upcoming cricket (kind=cricket-live). ESPN's site API has no cricket scoreboard under /sports/cricket/, but its personalised scoreboard
// header feed answers for sport=cricket with every series that has a match in the window (live, stumps, scheduled, just finished), keyless like the
// rest of ESPN. Verified against the live feed on 2026-11-05 (tests/fixtures/open/espn_cricket_header.json is a trimmed real answer).
// Everything is read defensively: a field that is missing is left out, a feed that is not the expected shape is a ShapeError (two in a row hide the module).
import type { CricketLive, CricketLiveMatch, CricketLiveTeam } from '../../../shared/sports-data';
import { OpenCtx, ShapeError, type Loaded } from './ctx';

export const cricketLiveUrl = 'https://site.api.espn.com/apis/personalized/v2/scoreboard/header?sport=cricket&lang=en&region=us';

type J = Record<string, any>;
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
const logo = (x: unknown): string | undefined => (typeof x === 'string' && /^https:\/\/[a-z0-9.-]*espncdn\.com\//i.test(x) ? x : undefined);
const state = (x: unknown): 'pre' | 'in' | 'post' => (x === 'in' ? 'in' : x === 'post' ? 'post' : 'pre');

/** pure: ESPN scoreboard-header JSON for cricket → matches, live first, then by start time (finished matches last, newest first) */
export function parseCricketHeader(j: unknown): CricketLive {
  const sport = arr((j as J | undefined)?.sports)[0];
  if (!sport || !Array.isArray(sport.leagues)) throw new ShapeError('espn cricket: no leagues');
  const out: CricketLiveMatch[] = [];
  for (const lg of arr(sport.leagues)) {
    for (const e of arr(lg.events)) {
      // the feed's own order is the order of the match name ("A v B"); its `order` field runs the other way for some matches, so it is not used
      const teams: CricketLiveTeam[] = arr(e.competitors)
        .map((c) => ({ name: str(c.displayName) ?? str(c.name) ?? '', short: str(c.abbreviation) ?? str(c.name) ?? '', score: str(c.score) ?? '', ...(c.winner === true ? { winner: true } : {}), ...(logo(c.logo) ? { logo: logo(c.logo) } : {}) }))
        .filter((t) => t.name);
      if (!e.id || teams.length < 2) continue;
      const st = state(e.status);
      const notes = arr(e.notes);
      const cop = notes.filter((n) => n.type === 'closeofplay' && str(n.text) && !/^day \d+$/i.test(String(n.text).trim())).pop();
      const m: CricketLiveMatch = {
        id: String(e.id), leagueId: String(lg.id ?? ''), league: str(lg.name) ?? '', name: str(e.name) ?? teams.map((t) => t.name).join(' v '), state: st,
        status: str(e.summary) ?? str(e.fullStatus?.type?.shortDetail) ?? (st === 'pre' ? 'Scheduled' : st === 'post' ? 'Result' : 'Live'),
        note: str(e.fullStatus?.longSummary) ?? str(e.fullStatus?.summary) ?? '', start: str(e.date) ?? '', teams,
      };
      const venue = str(e.location); if (venue) m.venue = venue;
      const desc = str(e.description); if (desc) m.description = desc;
      const days = str(notes.find((n) => n.type === 'matchdays')?.text); if (days) m.matchDays = days;
      if (cop) m.closeOfPlay = String(cop.text).trim();
      const link = str(e.link); if (link && /^https:\/\//.test(link)) m.link = link;
      out.push(m);
    }
  }
  const rank = (m: CricketLiveMatch): number => (m.state === 'in' ? 0 : m.state === 'pre' ? 1 : 2);
  out.sort((a, b) => rank(a) - rank(b) || (a.state === 'post' ? b.start.localeCompare(a.start) : a.start.localeCompare(b.start)));
  return { matches: out.slice(0, 80), live: out.filter((m) => m.state === 'in').length };
}

/** kept 20 s (live class); on a failure the stored copy is served flagged stale, with no stored copy the module is simply unavailable */
export function cricketLive(ctx: OpenCtx): Promise<Loaded<CricketLive>> {
  return ctx.load('espn', 'cricket:live', 'live', async () => parseCricketHeader(await ctx.json(cricketLiveUrl)));
}
