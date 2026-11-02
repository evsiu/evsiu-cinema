// One shared 30-second clock for every countdown on a sports page. Components that need "starts in 25 min" subscribe to it
// instead of each page re-rendering all of its cards on a timer; with no subscribers the timer is not running at all.
import { useSyncExternalStore } from 'react';

let snap = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const subs = new Set<() => void>();

function subscribe(cb: () => void): () => void {
  if (!subs.size) {
    snap = Date.now();
    timer = setInterval(() => {
      snap = Date.now();
      subs.forEach((f) => f());
    }, 30_000);
  }
  subs.add(cb);
  return () => {
    subs.delete(cb);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** the current time, refreshed every 30 s for everyone who asks (the `ms` argument of the old hook is gone: one clock fits all) */
export function useNow(_ms?: number): number {
  return useSyncExternalStore(subscribe, () => snap, () => snap);
}
