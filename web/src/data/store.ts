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
