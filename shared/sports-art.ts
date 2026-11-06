// League and team logos for the sports pages. Pure helpers shared by the BFF (server/src/sports-logos.ts) and the SPA (web/src/components/sportsArt.tsx).
// The browser never calls a logo CDN: ESPN logo URLs found in sports data are turned into /api/img/logo/:scope/:dir/:id, which the BFF fetches,
// validates, converts to WebP (alpha kept) and caches. Nothing here makes a request.
import type { League } from './sports';

export type LogoScope = 'team' | 'league' | 'country';
export interface LogoRef { scope: LogoScope; dir: string; id: string }

/** the only folders the BFF will ever ask ESPN for (a closed list: the route is not an open proxy) */
export const LOGO_DIRS: Record<LogoScope, readonly string[]> = {
  team: ['nfl', 'nba', 'wnba', 'mlb', 'nhl', 'ncaa', 'soccer', 'rugby', 'f1', 'cricket'],
  league: ['leagues', 'soccer'],
  country: ['countries'],
};
const ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const validLogoRef = (r: LogoRef): boolean => (LOGO_DIRS[r.scope] as readonly string[]).includes(r.dir) && ID.test(r.id);

/** the upstream URL for a reference (ESPN's 500 px logos) */
export function logoUpstream(r: LogoRef): string | undefined {
  if (!validLogoRef(r)) return undefined;
  if (r.scope === 'team') return `https://a.espncdn.com/i/teamlogos/${r.dir}/500/${r.id}.png`;
  if (r.scope === 'country') return `https://a.espncdn.com/i/teamlogos/countries/500/${r.id}.png`;
  return r.dir === 'soccer' ? `https://a.espncdn.com/i/leaguelogos/soccer/500/${r.id}.png` : `https://a.espncdn.com/i/teamlogos/leagues/500/${r.id}.png`;
}

/** an ESPN logo URL from the feeds (teamlogos, leaguelogos, the `-dark` and `/scoreboard/` variants) → its reference; undefined for any other URL */
export function parseLogoUrl(url: string | undefined): LogoRef | undefined {
  if (!url) return undefined;
  const m = /^https:\/\/a\.espncdn\.com\/i\/(teamlogos|leaguelogos)\/([a-z0-9-]+)\/(?:500|500-dark|scoreboard)\/([a-z0-9._-]+)\.png(?:\?.*)?$/i.exec(url.trim());
  if (!m) return undefined;
  const [, kind, dir, id] = m as unknown as [string, string, string, string];
  const ref: LogoRef = kind === 'leaguelogos' ? { scope: 'league', dir, id: id.toLowerCase() } : dir === 'leagues' ? { scope: 'league', dir, id: id.toLowerCase() } : dir === 'countries' ? { scope: 'country', dir, id: id.toLowerCase() } : { scope: 'team', dir, id: id.toLowerCase() };
  return validLogoRef(ref) ? ref : undefined;
}

/** the same-origin URL the browser asks for */
export const logoPath = (r: LogoRef, w?: number): string => `/api/img/logo/${r.scope}/${r.dir}/${r.id}${w ? `?w=${w}` : ''}`;

/** league id → its logo reference. These are ESPN's own league marks; ids/slugs not listed here simply draw the clean wordmark. */
const LEAGUE_LOGOS: Record<string, LogoRef> = {
  nfl: { scope: 'league', dir: 'leagues', id: 'nfl' }, nba: { scope: 'league', dir: 'leagues', id: 'nba' }, wnba: { scope: 'league', dir: 'leagues', id: 'wnba' },
  mlb: { scope: 'league', dir: 'leagues', id: 'mlb' }, nhl: { scope: 'league', dir: 'leagues', id: 'nhl' },
  'college-football': { scope: 'league', dir: 'leagues', id: 'college-football' }, 'mens-college-basketball': { scope: 'league', dir: 'leagues', id: 'mens-college-basketball' }, 'womens-college-basketball': { scope: 'league', dir: 'leagues', id: 'womens-college-basketball' },
  f1: { scope: 'league', dir: 'leagues', id: 'f1' }, pga: { scope: 'league', dir: 'leagues', id: 'pga' }, ufc: { scope: 'league', dir: 'leagues', id: 'ufc' },
  atp: { scope: 'league', dir: 'leagues', id: 'atp' }, wta: { scope: 'league', dir: 'leagues', id: 'wta' }, 'nascar-premier': { scope: 'league', dir: 'leagues', id: 'nascar-premier' }, irl: { scope: 'league', dir: 'leagues', id: 'irl' },
  'eng.1': { scope: 'league', dir: 'soccer', id: '23' }, 'usa.1': { scope: 'league', dir: 'soccer', id: '19' }, 'esp.1': { scope: 'league', dir: 'soccer', id: '15' },
  'ger.1': { scope: 'league', dir: 'soccer', id: '10' }, 'ita.1': { scope: 'league', dir: 'soccer', id: '12' }, 'fra.1': { scope: 'league', dir: 'soccer', id: '9' },
  'uefa.champions': { scope: 'league', dir: 'soccer', id: '2' }, 'uefa.europa': { scope: 'league', dir: 'soccer', id: '2310' }, 'mex.1': { scope: 'league', dir: 'soccer', id: '22' },
};
export const leagueLogoRef = (leagueId: string): LogoRef | undefined => LEAGUE_LOGOS[leagueId];

/** ESPN keeps US-league team logos under the lower-case abbreviation, college and soccer under the team id */
export function teamLogoGuess(league: Pick<League, 'id' | 'sport'>, side: { short?: string; teamId?: string }): LogoRef | undefined {
  const abbr = (side.short ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const id = side.teamId && /^\d{1,8}$/.test(side.teamId) ? side.teamId : undefined;
  let r: LogoRef | undefined;
  if (['nfl', 'nba', 'wnba', 'mlb', 'nhl'].includes(league.id)) r = abbr ? { scope: 'team', dir: league.id, id: abbr } : undefined;
  else if (league.id === 'college-football' || league.id.endsWith('college-basketball')) r = id ? { scope: 'team', dir: 'ncaa', id } : undefined;
  else if (league.sport === 'soccer') r = id ? { scope: 'team', dir: 'soccer', id } : undefined;
  return r && validLogoRef(r) ? r : undefined;
}

/** the letters a wordmark / initials badge shows: "Premier League" → PL, "Formula 1" → F1, "NFL" → NFL */
export function wordmark(short: string): string {
  const t = short.trim();
  if (!t) return '?';
  if (/^formula\s*1$/i.test(t)) return 'F1';
  if (t.length <= 5 || !/\s/.test(t)) return t.length <= 5 ? t.toUpperCase() : t.slice(0, 3).toUpperCase();
  return t.split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase();
}
