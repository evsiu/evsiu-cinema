// Watch replay: a finished game fetched on demand through Sportarr (server/src/sports/replay.ts) and played from Jellyfin's Sports library.

/** what the game page sends: enough to find the game in Sportarr (the ESPN ids stay the key) */
export interface ReplayRequest {
  league: string;
  id: string;
  /** ISO start time of the game */
  start: string;
  /** the game's name ("Abu Dhabi Grand Prix", "Timbers at FC Dallas") */
  name: string;
  /** away / home team names; left out for races, fight cards and tournaments */
  sides?: [string, string];
  /** search only, nothing is grabbed: the game page is open, so a later press goes straight to the fetch */
  ahead?: boolean;
}

/**
 * - `unavailable`: replays are not set up here (no Sportarr) or the league is not one Sportarr covers: the page shows nothing
 * - `idle`: nobody asked yet; `finding`: looking for a copy; `fetching`: a copy was found and is being made ready
 *   `step` of `steps` (REPLAY_STEPS): finding the game, looking for copies, getting it, adding it to Sports (the chip's bar)
 * - `ready`: play `titleId`; `none`: no full replay of this game is out there (yet)
 */
export type ReplayState =
  | { state: 'unavailable' }
  | { state: 'idle' }
  | { state: 'finding'; step?: number; steps?: number }
  | { state: 'fetching'; step?: number; steps?: number }
  | { state: 'ready'; titleId: string }
  | { state: 'none' };

/** the steps of a replay fetch, for the bar under the chip: 1 finding the game, 2 looking for copies, 3 getting it, 4 adding it to Sports */
export const REPLAY_STEPS = 4;
