// What a cancel stops, and what it must leave alone (1 Jan 2027, Dexter S1E1).
//
// The problem: a copy failed, the failover was searching for the next one (41 s), and the person left the page. The cancel stopped the
// follower but not the search already running, which then grabbed a good copy; the cancel's own repeat threw that copy away 10 s later.
// The next Play saw "grabbed a minute ago", took it for a copy on its way and started nothing. Three rules follow:
//   1. a search started before the cancel grabs nothing after it, unless the title is asked for again meanwhile (then it simply goes on),
//   2. a copy the cancel itself threw away is not "on its way", and may be taken again,
//   3. a title asked for again waits for a clean-up that is half way, so that one can't take the new copy.

/** the cancel keys a Preparing key falls under: `tmdb-tv-1396|now|tmdbep-1396-1-2` -> ep:1396:1:2, season:1396:1, series:1396 */
export function cancelKeysOf(noteKey: string): string[] {
  const [title = '', , ep = ''] = noteKey.split('|');
  const film = /^tmdb-movie-(\d+)/.exec(title);
  if (film) return [`movie:${film[1]}`];
  const show = /^tmdb-tv-(\d+)/.exec(title);
  if (!show) return [];
  const e = /^tmdbep-\d+-(\d+)-(\d+)$/.exec(ep);
  return e ? episodeCancelKeys(Number(show[1]), Number(e[1]), Number(e[2])) : [`series:${show[1]}`];
}
export const episodeCancelKeys = (tmdb: number, season: number, episode: number): string[] => [`ep:${tmdb}:${season}:${episode}`, `season:${tmdb}:${season}`, `series:${tmdb}`];

/** longer than any search or follow lives (grab-follow.ts: 15 min) */
const KEEP_MS = 30 * 60_000;

export class CancelBook {
  private cancelledAt = new Map<string, number>();
  private gens = new Map<string, number>();
  private busy = new Map<string, Promise<unknown>>();

  constructor(
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms).unref()),
    private cfg = { sweeps: 12, everyMs: 4_000, waitMs: 5_000 },
  ) {}

  /** changes with every cancel and every new request of an item */
  gen(key: string): number {
    return this.gens.get(key) ?? 0;
  }

  private bump(key: string): number {
    const g = this.gen(key) + 1;
    this.gens.set(key, g);
    return g;
  }

  /** was what this Preparing key stands for cancelled at or after `at`, and not asked for again since? */
  cancelledSince(noteKey: string, at: number): boolean {
    return cancelKeysOf(noteKey).some((k) => (this.cancelledAt.get(k) ?? -1) >= at);
  }

  private step<T>(key: string, run: () => Promise<T>): Promise<T> {
    const p = run();
    const held = p.catch(() => undefined).finally(() => { if (this.busy.get(key) === held) this.busy.delete(key); });
    this.busy.set(key, held);
    return p;
  }

  /**
   * Cancel an item now, then again every 4 s for about 48 s: Sonarr and Radarr search a failed grab again by themselves, and a grab can
   * reach their queue seconds late. A new request (or a newer cancel) of the item ends the repeats.
   */
  async cancel<T>(key: string, run: () => Promise<T>): Promise<T> {
    const t = this.now();
    for (const [k, at] of this.cancelledAt) if (t - at > KEEP_MS) this.cancelledAt.delete(k);
    this.cancelledAt.set(key, t);
    const gen = this.bump(key);
    let first: T;
    try {
      first = await this.step(key, run);
    } catch (e) {
      // the person is told that nothing was cancelled
      if (this.gen(key) === gen) this.cancelledAt.delete(key);
      throw e;
    }
    void this.sweep(key, gen, run);
    return first;
  }

  private async sweep(key: string, gen: number, run: () => Promise<unknown>): Promise<void> {
    for (let n = 0; n < this.cfg.sweeps; n++) {
      await this.sleep(this.cfg.everyMs);
      if (this.gen(key) !== gen) return;
      await this.step(key, run).catch(() => undefined);
    }
  }

  /** the item is asked for again: the cancel is over, and a clean-up that is half way is waited for (a few seconds at most) */
  async asked(keys: string[]): Promise<void> {
    const running: Promise<unknown>[] = [];
    for (const k of keys) {
      if (this.cancelledAt.delete(k)) this.bump(k);
      const b = this.busy.get(k);
      if (b) running.push(b);
    }
    if (running.length) await Promise.race([Promise.all(running), this.sleep(this.cfg.waitMs)]);
  }
}

/** the download ids our own cancel threw away, and whose they were */
export class ThrownGrabs {
  private owner = new Map<string, number>();
  private thrown = new Set<string>();
  private norm = (id: string): string => id.trim().replace(/^SABnzbd_/i, '').toLowerCase();

  /** `onThrown`: a copy of this item was thrown away */
  constructor(private onThrown: (itemId: number) => void) {}

  saw(id: string, itemId: number): void {
    this.owner.set(this.norm(id), itemId);
    if (this.owner.size > 500) this.owner.delete(this.owner.keys().next().value as string);
  }

  /** really removed (the arr's queue row or the download client's entry); ids of other items are ignored */
  throw(ids: string[]): void {
    for (const id of ids.map(this.norm)) {
      const item = this.owner.get(id);
      if (item === undefined || this.thrown.has(id)) continue;
      this.thrown.add(id);
      if (this.thrown.size > 500) this.thrown.delete(this.thrown.values().next().value as string);
      this.onThrown(item);
    }
  }

  has(id: string | null | undefined): boolean {
    return !!id && this.thrown.has(this.norm(id));
  }
}
