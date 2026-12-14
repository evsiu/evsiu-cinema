// The live zapping lineup, kept for 5 minutes (LiveBar.tsx, Player.tsx, the native bridge).
import type { LiveChannel } from '../../../shared/types';

let lineup: { at: number; p: Promise<LiveChannel[]> } | null = null;
/** the channel list for zapping (refreshed every 5 min) */
export function liveLineup(load: () => Promise<LiveChannel[]>): Promise<LiveChannel[]> {
  // a failed guide isn't cached for 5 minutes as "no channels": the next zap asks again
  if (!lineup || Date.now() - lineup.at > 5 * 60_000)
    lineup = {
      at: Date.now(),
      p: load().catch(() => {
        lineup = null;
        return [];
      }),
    };
  return lineup.p;
}
/** a star changed the order (favourites lead the zap list): the next zap reads it again */
export function forgetLineup(): void {
  lineup = null;
}
