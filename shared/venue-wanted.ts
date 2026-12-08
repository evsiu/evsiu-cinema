// The live-overlay switch the player and the native gate ask on every live session. Kept free of shared/sports so the
// first-load bundle (native/liveGate.ts) doesn't carry the whole sports catalogue; venue.ts / venue-link.ts re-export these.
import type { LiveOverlayMode, SportsViewPrefs } from './types';

/** what a live play session carries about the game on screen */
export interface LiveGameLink { league: string; id: string; /** when the linked programme ends (ISO): the link is void after it */ until: string }

/** the overlay mode for a league: the per-sport override first, else the profile's default */
export function overlayMode(prefs: Pick<SportsViewPrefs, 'liveOverlay' | 'perSport'>, league: string): LiveOverlayMode {
  return prefs.perSport?.[league] ?? prefs.liveOverlay;
}

/** is a link still good at `now` (not past the programme it was made for) */
export function linkValid(l: LiveGameLink | undefined, now: number): l is LiveGameLink {
  return !!l && Date.parse(l.until) > now;
}

/** should the player fetch and show the overlay at all: a linked, still-current game, the profile's mode (per-sport override first) not off, scores not hidden */
export function venueWanted(game: LiveGameLink | undefined, prefs: Pick<SportsViewPrefs, 'liveOverlay' | 'perSport'>, spoilerFree: boolean, now: number): boolean {
  return linkValid(game, now) && !spoilerFree && overlayMode(prefs, game.league) !== 'off';
}
