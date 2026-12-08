// Channel -> live game link (for the player's play-location overlay). The venue gate's wrong-game check only means something if the
// game it is handed really is the one on screen, so this is deliberately strict: the channel's CURRENT programme must name BOTH
// teams of a game that is live right now, the programme must overlap the game's start, and exactly one game may qualify
// (a second candidate is settled only by the game's broadcast network naming this channel). Anything else links nothing.
// Pure and unit tested (tests/unit/venue-link.test.ts); the server feeds it the scoreboards (server/src/live/livegame.ts).
import type { SportGame, SportSide } from './sports';
import { channelForBroadcast } from './sports';
import { overlayMode } from './venue';
import type { SportsViewPrefs } from './types';

/** what a live play session carries about the game on screen */
export interface LiveGameLink { league: string; id: string; /** when the linked programme ends (ISO): the link is void after it */ until: string }
export interface LinkChannel { id: string; name: string; programs: { start: string; end: string; title?: string }[] }
export interface LinkGame { league: string; game: SportGame }

/** the programme may start this long before the game does (a pre-game lead-in)... */
export const START_EARLY_MS = 60 * 60_000;
/** ...or this long after it (a feed picked up a little late); any other gap is some other airing (a replay, a different slot) */
export const START_LATE_MS = 30 * 60_000;
/** a programme that says it is not the live game */
const NOT_LIVE = /\b(replay|re-?air|rerun|encore|classic|highlights?|recap|condensed|archive|tape.?delay|delayed|preview|pre-?game|post-?game|studio)\b/i;

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const hasPhrase = (hay: string, needle: string) => needle.length > 0 && ` ${hay} `.includes(` ${needle} `);

/** does the programme title name this side? Full name, or its nickname (last word, 4+ letters) unless the other side shares it ("United"), or a 3+ letter abbreviation as a whole word */
function names(title: string, side: SportSide, other: SportSide): boolean {
  const full = norm(side.name);
  if (hasPhrase(title, full)) return true;
  const nick = full.split(' ').pop() ?? '';
  const otherNick = norm(other.name).split(' ').pop() ?? '';
  if (nick.length >= 4 && nick !== otherNick && hasPhrase(title, nick)) return true;
  const short = norm(side.short);
  return short.length >= 3 && short !== norm(other.short) && hasPhrase(title, short);
}

/** the one live game the channel is airing right now, or undefined when none or more than one qualifies */
export function gameForChannel(ch: LinkChannel, games: LinkGame[], now: number): LiveGameLink | undefined {
  const p = ch.programs.find((x) => Date.parse(x.start) <= now && Date.parse(x.end) > now);
  if (!p?.title || NOT_LIVE.test(p.title)) return undefined;
  const title = norm(p.title);
  const ps = Date.parse(p.start);
  const hits = games.filter(({ game: g }) => {
    if (g.state !== 'in' || !g.sides) return false;
    const gs = Date.parse(g.start);
    if (!Number.isFinite(gs) || !Number.isFinite(ps)) return false;
    // the programme starts around the game's start: [-START_EARLY, +START_LATE]
    if (ps < gs - START_EARLY_MS || ps > gs + START_LATE_MS) return false;
    const [a, h] = g.sides;
    return names(title, a, h) && names(title, h, a);
  });
  let pick = hits;
  if (pick.length > 1) pick = hits.filter((x) => channelForBroadcast(x.game.broadcast, [ch]) !== undefined);
  if (pick.length !== 1) return undefined;
  return { league: pick[0].league, id: pick[0].game.id, until: p.end };
}

/** is a link still good at `now` (not past the programme it was made for) */
export function linkValid(l: LiveGameLink | undefined, now: number): l is LiveGameLink {
  return !!l && Date.parse(l.until) > now;
}

/** should the player fetch and show the overlay at all: a linked, still-current game, the profile's mode (per-sport override first) not off, scores not hidden */
export function venueWanted(game: LiveGameLink | undefined, prefs: Pick<SportsViewPrefs, 'liveOverlay' | 'perSport'>, spoilerFree: boolean, now: number): boolean {
  return linkValid(game, now) && !spoilerFree && overlayMode(prefs, game.league) !== 'off';
}
