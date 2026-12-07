// A download that just finished: Radarr / Sonarr import it and Jellyfin lists it at its next scan, so the status poll asks for a library
// scan in the meantime. Only for a short while after the download was last seen, and never again once the title is on the NAS: a key
// kept forever (the old Set) made every later look at an evicted title (title page, Preparing poll of a re-request) scan the whole
// library and drop the TMDB index, every 10 s, for the life of the process.

export const LANDING_WINDOW_MS = 15 * 60_000;
const MAX_KEYS = 500;

export class LandingScan {
  /** title key → when the arr's download was last seen */
  private seen = new Map<string, number>();

  constructor(private windowMs = LANDING_WINDOW_MS) {}

  /** one status look at a title: true when a library scan should be asked for now (the scan itself is throttled by the caller) */
  check(key: string, o: { downloading: boolean; onNas: boolean }, now = Date.now()): boolean {
    if (o.downloading) {
      this.seen.delete(key);
      this.seen.set(key, now);
      if (this.seen.size > MAX_KEYS) this.seen.delete(this.seen.keys().next().value as string);
      return false;
    }
    const at = this.seen.get(key);
    if (at === undefined) return false;
    if (o.onNas || now - at > this.windowMs) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  /** keys still waiting for their title to land (tests, diagnostics) */
  get size(): number {
    return this.seen.size;
  }
}
