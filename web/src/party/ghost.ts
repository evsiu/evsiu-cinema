// A remote's stand-in player (a phone driving a TV plays nothing itself). Kept apart from session.ts so the sync tests use the real one.
import { PARTY, type PartyTitle } from '../../../shared/party';
import type { PartyPlayer } from './engine';

/** a remote's stand-in player: it shows what the screens in the party say (PartyEngine calls follow on every state from
 *  them). Its own presses show at once, but only for a moment: if no screen confirms one (a TV still loading, a lobby with
 *  no player yet), it goes back to what the screens last said. Its clock runs on from the last word for a while only: a
 *  screen that stops saying anything is not shown as playing on */
export function ghostPlayer(first: PartyTitle, now: () => number = Date.now): PartyPlayer {
  let title = first;
  let heard = { pos: 0, playing: false, at: now() };
  let mine: { pos: number; playing: boolean; at: number } | null = null;
  const cur = () => {
    if (mine && now() - mine.at > GHOST.pressMs) mine = null;
    return mine ?? heard;
  };
  const pos = () => {
    const c = cur();
    return c.playing ? c.pos + Math.min(now() - c.at, GHOST.runOnMs) / 1000 : c.pos;
  };
  const press = (p: number, pl: boolean) => void (mine = { pos: p, playing: pl, at: now() });
  return {
    pos,
    playing: () => cur().playing,
    play: () => press(pos(), true),
    pause: () => press(pos(), false),
    seek: (s) => press(s, cur().playing),
    title: () => title,
    follow: (p, pl, t) => {
      // (the next episode: this remote moves on with the screens, or its next press would take them back)
      title = t;
      heard = { pos: p, playing: pl, at: now() };
      mine = null;
    },
  };
}
export const GHOST = {
  /** a press shows for this long without a screen confirming it (the time-keeper answers in PARTY.confirmMs) */
  pressMs: 4000,
  /** the clock runs on this long past the last word from a screen (they speak every PARTY.tickMs while playing) */
  runOnMs: PARTY.tickMs * 2 + 2000,
};

