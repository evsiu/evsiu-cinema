// (its own file: only the pages that save or list copies need it, not the first load)
import { native, nativeFeatures } from './bridge';

/** Offline downloads saved by the TV app itself (Fire TV, Zidoo, Shield: "dl:1"). The WebView there has no service worker and
 *  the native player could not read one, so the bytes go into the app's Media3 download cache and play in the native player. */
export interface NativeDl {
  start(copy: object): '' | 'space' | 'bad';
  /** (`positionSec` / `positionAt` / `firstPlayedAt`: what happened to the copy while the web app was not there; newer apps only) */
  state(id: string): { state: 'queued' | 'downloading' | 'done' | 'failed' | 'space' | 'missing'; progress: number; bytes: number; positionSec?: number; positionAt?: number; firstPlayedAt?: number };
  /** the state as it is now. The Zidoo's app (GeckoView) answers every question one call late: `state` there is what the question before it
   *  found, or a plain "queued" for the first one. Absent = `state` is always the truth */
  read?(id: string): Promise<ReturnType<NativeDl['state']>>;
  /** "dlk:1": pieces are kept by what they are, not by the stream they came from, so a fresh stream carries on where the old one stopped; a whole
   *  file can be saved as it is, and the copy's sound and subtitle tracks can be picked offline */
  keeps?: boolean;
  pause(id: string): void;
  remove(id: string): void;
  update(copy: object): void;
  /** the disk's real numbers, in bytes */
  storage(): { free: number; used: number; total: number } | null;
  play(id: string): boolean;
}

export function nativeDownloads(): NativeDl | null {
  const n = native();
  if (!n || !nativeFeatures().has('dl:1') || typeof n.dlStart !== 'function' || typeof n.dlState !== 'function') return null;
  const parse = <T,>(s: string | undefined, d: T): T => {
    try {
      return s ? (JSON.parse(s) as T) : d;
    } catch {
      return d;
    }
  };
  const state: NativeDl['state'] = (id) => parse(n.dlState!(id), { state: 'missing' as const, progress: 0, bytes: 0 });
  // (`ready` is only there in the GeckoView app: its answers come back over a port)
  const late = typeof n.ready === 'function';
  return {
    keeps: nativeFeatures().has('dlk:1'),
    start: (c) => (n.dlStart!(JSON.stringify(c)) || '') as '' | 'space' | 'bad',
    state,
    ...(late
      ? {
          read: async (id: string) => {
            state(id);
            await new Promise((res) => setTimeout(res, 300));
            return state(id);
          },
        }
      : {}),
    pause: (id) => n.dlPause?.(id),
    remove: (id) => n.dlRemove?.(id),
    update: (c) => n.dlUpdate?.(JSON.stringify(c)),
    storage: () => parse(n.dlStorage?.(), null),
    play: (id) => !!n.dlPlay?.(JSON.stringify({ id })),
  };
}
