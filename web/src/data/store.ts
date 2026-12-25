// localStorage helpers. Storage can be missing/blocked (private windows, previews, Tizen quirks) so every access is guarded.

const PREFIX = 'evsiu.cinema.';

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function save<T>(key: string, value: T): void {
  try {
    globalThis.localStorage?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* storage unavailable: state stays in memory for this session */
  }
}

export function remove(key: string): void {
  try {
    globalThis.localStorage?.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

export const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** how long a Preparing screen's start time is remembered on this device (when the server supplies no elapsedMs) */
export const PREPARE_START_TTL_MS = 30 * 60_000;
type PrepareStarts = Record<string, number>;
/** When this title / episode first showed the Preparing screen on this device: leaving and coming back continues the same count
 *  instead of restarting at 0:00. Entries older than the TTL are dropped, so a later request starts a fresh clock. */
export function prepareStartedAt(key: string, now: number = Date.now(), ttl: number = PREPARE_START_TTL_MS): number {
  const all = load<PrepareStarts>('prepareStarts', {});
  const live: PrepareStarts = {};
  for (const k of Object.keys(all)) {
    const t = all[k];
    if (typeof t === 'number' && now - t >= 0 && now - t < ttl) live[k] = t;
  }
  const started = live[key] ?? now;
  live[key] = started;
  save('prepareStarts', live);
  return started;
}
/** is this title (any episode of it) being got ready from this device? The server's own word comes with its next answer */
export function preparingHere(id: string, now: number = Date.now()): boolean {
  const all = load<PrepareStarts>('prepareStarts', {});
  return Object.keys(all).some((k) => k.startsWith(`${id}:`) && now - all[k]! < PREPARE_START_TTL_MS);
}
/** forget a title's start time (it is ready, or the request failed) */
export function clearPrepareStart(key: string): void {
  const all = load<PrepareStarts>('prepareStarts', {});
  if (key in all) {
    delete all[key];
    save('prepareStarts', all);
  }
}
