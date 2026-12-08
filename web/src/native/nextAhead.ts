// "Prepare the next episode" for a session the native player (Fire TV / Android TV shell) plays. The web player does this in Player.tsx from
// its own clock; a native session never sets the web player's clock, so the next episode was not prepared ahead on Fire TV. The native
// player's progress events drive the same rule here: once the viewer has settled in (shared/prewarm nextPrewarmDue), the next episode is
// resolved and asked for (one episode, through Sonarr: the server never fetches a whole show), so Next Episode / the credits start it at once.
import { nextPrewarmDue } from '../../../shared/prewarm';
import type { CinemaSource, PlaybackSession, PrepareEvent, TitleSummary } from '../../../shared/types';
import { resolveEpisodeAhead } from '../data/resolve';

const RETRY_MS = 60_000;
const MAX_TRIES = 3;

export function nativeNextAhead(source: Pick<CinemaSource, 'prepare' | 'resolveAhead'>, s: Pick<PlaybackSession, 'next' | 'durationSec'>, enabled: boolean, now: () => number = Date.now) {
  const next = s.next;
  // only an episode that is not on the NAS yet needs asking for (a jfep id is already in the library)
  const wanted = enabled && !!next && next.episodeId.startsWith('tmdbep-');
  let tries = 0;
  let busy = false;
  let retryAt = 0;
  let cancel: (() => void) | undefined;
  return {
    progress(positionSec: number): void {
      if (!wanted || busy || tries >= MAX_TRIES || now() < retryAt || !nextPrewarmDue(positionSec, s.durationSec)) return;
      busy = true;
      tries++;
      resolveEpisodeAhead(source as CinemaSource, next!.titleId, next!.episodeId, 'next-episode');
      const title = { id: next!.titleId, availability: { state: 'ondemand' } } as TitleSummary;
      cancel = source.prepare(title, (e: PrepareEvent) => {
        if (e.step === 'ready') {
          tries = MAX_TRIES;
          busy = false;
        } else if (e.step === 'failed') {
          busy = false;
          retryAt = now() + RETRY_MS;
        }
      }, { episodeId: next!.episodeId, background: true });
    },
    stop(): void {
      cancel?.();
      cancel = undefined;
    },
  };
}
