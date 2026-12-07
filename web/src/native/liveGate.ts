// When does a live channel play in the native Android TV / Fire TV player, and when must the web player keep it?
//
// The native player does the picture (HLS, passthrough audio, HDR) and a compact channel bar (channel up / down, now / next,
// timeshift, Go live). Your own ads (covering the channel's own CUE-OUT / SCTE-35 breaks, nothing else) are native
// too, but only in an app that advertises `ads:1` (an older app has no ad player). It does NOT do the venue overlay (PlayerVenue, the
// play-location scene for a live game: DOM/SVG fed by the web app's game feed and accuracy gate). Rather than lose what it cannot
// do, a channel that needs it stays in the web player: decided per channel, per play, here.
//
// Pure and unit-tested (tests/unit/native-live-gate.test.ts).
import { venueWanted } from '../../../shared/venue-wanted';
import { DEFAULT_SPORTS_VIEW } from '../../../shared/types';
import type { PlaybackSession, Settings } from '../../../shared/types';

/** why a live session is kept in the web player */
export type LiveBlock = 'no-support' | 'preview' | 'ads' | 'venue';

type LiveSettings = Partial<Pick<Settings, 'ads' | 'adsOverLive' | 'sportsView' | 'spoilerFree'>>;

/**
 * Would the web player run any of your ads on this live session? Mirrors Player.tsx: `adsOn = settings.ads && !session.preview`, and on a
 * live channel the only ads are the covers of the channel's own breaks (`adsOverLive`): no ad on tuning in, none by the clock
 * (`adsPre` / `adsEvery` are for films and episodes).
 */
export function liveAdsActive(s: LiveSettings): boolean {
  return !!s.ads && !!s.adsOverLive;
}

/** Would PlayerVenue draw the play-location overlay for this session right now? (same predicate as the component) */
export function liveVenueActive(session: PlaybackSession, s: LiveSettings, now: number): boolean {
  const game = session.live?.game;
  if (!game) return false;
  return venueWanted(game, s.sportsView ?? DEFAULT_SPORTS_VIEW, !!s.spoilerFree, now);
}

/** null = the native player may take this live session; otherwise the reason the web player keeps it */
export function liveNativeBlock(
  session: PlaybackSession,
  settings: LiveSettings,
  supportsLive: boolean,
  now: number = Date.now(),
  /** the installed app advertises `ads:1`: it plays your ads itself (it covers the channel's own breaks) */
  supportsAds = false,
): LiveBlock | null {
  if (!supportsLive) return 'no-support';
  if (session.preview) return 'preview'; // a tile preview is a <video> inside the page, never a full-screen play
  if (!supportsAds && liveAdsActive(settings)) return 'ads';
  if (liveVenueActive(session, settings, now)) return 'venue';
  return null;
}
