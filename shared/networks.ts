// The TV networks and streaming services a scoreboard names for a game: their full names, the short text that says where a game is on,
// and which of our channels is really that network. Pure: no DOM, no clock, no network.
import type { SportGame } from './sports';

/** the feed's own short forms (ESPN's scoreboards) and the name people know */
const FULL: Record<string, string> = {
  'usa net': 'USA Network', usa: 'USA Network', 'nfl net': 'NFL Network', nfln: 'NFL Network', 'mlb net': 'MLB Network', mlbn: 'MLB Network', 'nhl net': 'NHL Network', nhln: 'NHL Network',
  'golf chnl': 'Golf Channel', golf: 'Golf Channel', 'tennis chnl': 'Tennis Channel', tele: 'Telemundo', uni: 'Univision', univ: 'Univision',
  secn: 'SEC Network', accn: 'ACC Network', btn: 'Big Ten Network', cbssn: 'CBS Sports Network', nbcsn: 'NBCSN', 'prime video': 'Prime Video', amazon: 'Prime Video', 'the cw': 'The CW', cw: 'The CW',
};
export const networkName = (s: string): string => FULL[s.trim().toLowerCase()] ?? s.trim();

/**
 * Where a game is on, in a few words: "Netflix", "ABC, ESPN". The national broadcast when there is one, else the teams' own; the league's
 * paid package ("NBA League Pass") only when nothing else is listed. Undefined for a finished game and when the feed names nobody.
 */
export function airsOn(g: Pick<SportGame, 'state' | 'broadcast' | 'broadcasts'>, max = 2): string | undefined {
  if (g.state === 'post') return undefined;
  const listed = g.broadcasts ?? [];
  const national = listed.filter((b) => b.market === 'national');
  const names = (national.length ? national : listed).flatMap((b) => b.names);
  const all = [...new Set((names.length ? names : (g.broadcast ?? '').split(',')).map(networkName).filter(Boolean))];
  const own = all.filter((n) => !/league pass/i.test(n));
  return (own.length ? own : all).slice(0, max).join(', ') || undefined;
}

/** a name as words, digits on their own ("ESPN2 HD" = espn 2, "Paramount+" = paramount plus); picture sizes say nothing about the channel */
const split = (s: string): string[] =>
  s.toLowerCase().replace(/\b(?:4k|u?hd|sd|720p|1080[ip])\b/g, ' ').replace(/\+/g, ' plus ').replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2').match(/[a-z]+|\d+/g) ?? [];
// (asked for every game against the whole lineup, over 2,000 channels: each name is taken apart once)
const seen = new Map<string, { words: string[]; joined: string }>();
const parts = (s: string) => {
  let p = seen.get(s);
  if (!p) {
    const w = split(s);
    if (seen.size > 6000) seen.clear();
    seen.set(s, (p = { words: w, joined: w.join('') }));
  }
  return p;
};
/** the same network under another name on a channel list */
const ALSO: Record<string, string[]> = { 'fs 1': ['fox sports 1'], 'fs 2': ['fox sports 2'], 'usa network': ['usa'], 'big ten network': ['btn'], 'cbs sports network': ['cbssn'] };
/** words that leave a channel the same network: "YES Network", "ESPN USA", "ABC East" */
const SAME = new Set(['the', 'tv', 'network', 'us', 'usa', 'east', 'west']);
/** a local station of these is named with its number ("FOX 10", "ABC15"); on the antenna that is the network itself, on a free list it is the station's news stream */
const LOCAL = /^(?:abc|cbs|fox|nbc|the cw)$/;
/** off the antenna these names are the leagues' own free channels (old games and shows), not the paid channel a game is on (seen 26 Dec 2026: NBA TV
 *  showed an old Clippers game during Suns at Mavericks) */
const FREE_TWIN = /^(?:nba tv|nhl network)$/;

/**
 * how well a channel's name says it IS this network: 0 exact, 1+ the harmless words left over, undefined when it is another channel. "FOX"
 * is not FOX Weather, "NBC" not NBC Sports NOW, "ESPN" not ESPN 2, and "Paramount+" not Paramount Network.
 */
export function networkFit(net: string, channel: { name: string; source?: string }): number | undefined {
  const full = parts(networkName(net)).words.join(' ');
  if (full.length < 2 || (FREE_TWIN.test(full) && !!channel.source && channel.source !== 'antenna')) return undefined;
  const { words: ch, joined } = parts(channel.name);
  let best: number | undefined;
  for (const want of [full, ...(ALSO[full] ?? [])]) {
    const key = want.replace(/ /g, '');
    if (!joined.includes(key)) continue;
    for (let i = 0; i < ch.length; i++) {
      for (let j = i + 1; j <= ch.length && ch.slice(i, j).join('').length <= key.length; j++) {
        if (ch.slice(i, j).join('') !== key) continue;
        const rest = [...ch.slice(0, i), ...ch.slice(j)];
        const station = channel.source === 'antenna' && LOCAL.test(full);
        if (rest.every((w) => SAME.has(w) || (station && /^\d+$/.test(w))) && (best === undefined || rest.length < best)) best = rest.length;
      }
    }
  }
  return best;
}
