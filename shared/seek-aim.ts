/**
 * A head start for a skip (24 Dec 2026): while the person still holds the bar on a spot, the server already reads the film there, so the
 * wait for a part nobody loaded yet begins before the finger lifts. `GET <stream>/evsiu/aim?sec=` answers at once (204). Every player
 * uses the same address: the web player here, the Android TV player through core/SeekAim.kt (same rules).
 */
/** how long the bar has to rest on a spot before the server is told */
export const AIM_REST_MS = 120;
/** spots closer than this are the same spot (a finger is never quite still) */
export const AIM_STEP_SEC = 15;

/** the address that announces `sec`, or null when the stream isn't the server's own */
export function aimUrl(streamUrl: string, sec: number): string | null {
  const m = /^(.*\/api\/stream\/[^/?#]+)\//.exec(streamUrl);
  return m && Number.isFinite(sec) && sec >= 0 ? `${m[1]}/evsiu/aim?sec=${Math.floor(sec)}` : null;
}

/** false when the player already holds the spot: nothing to fetch */
export const aimNeeded = (sec: number, buffered: readonly { a: number; b: number }[]): boolean => !buffered.some((r) => sec >= r.a && sec < r.b - 1);
