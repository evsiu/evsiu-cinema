// Keeps this device's downloads going without anybody opening the Downloads page: a copy the app's closing cut off carries on at the next
// start, the rest of a season too, a lost connection picks up again by itself, and a copy whose time is up is deleted. Loaded in its own
// chunk, and only on a device that has used Downloads.
import type { CinemaSource } from '../../../shared/types';
import { getEngine, getQueue, supportsDownloads } from './index';

const PAUSES_MIN = [1, 2, 4, 8, 15, 30];
let started: CinemaSource | null = null;
let turn = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | null = null;

async function round(source: CinemaSource): Promise<void> {
  const e = getEngine(source);
  await e.recoverInterrupted();
  await e.sweep();
  await e.sweepOrphans();
  await e.sync();
  void getQueue(source).pump();
}

/** line everything up now (single flight) */
export function keepDownloads(source: CinemaSource): Promise<void> {
  if (!supportsDownloads(source)) return Promise.resolve();
  if (started !== source) {
    const first = !started;
    started = source;
    if (first) {
      const again = () => {
        if (!started || document.visibilityState !== 'visible') return;
        turn = 0;
        getQueue(started).poke();
        void keepDownloads(started);
      };
      addEventListener('online', again);
      document.addEventListener('visibilitychange', again);
    }
  }
  return (running ??= round(source).catch(() => undefined).then(() => {
    running = null;
    clearTimeout(timer);
    // less and less often while nothing changes; coming back to the app or the network returning starts it over
    timer = setTimeout(() => started && void keepDownloads(started), PAUSES_MIN[Math.min(turn++, PAUSES_MIN.length - 1)]! * 60_000);
  }));
}
