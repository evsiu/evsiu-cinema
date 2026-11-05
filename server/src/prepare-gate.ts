// Two small guards for the "add episode / movie" pipeline (docs/prepare-pipeline-2026-11-05.md).
//
// PrepareGate    — "a person is waiting on a Preparing screen". AltMount imports serially: on 4 Nov a good release sat 53 s behind a
//                  synthetic test job. While any user prepare request is active, the background jobs that read through AltMount (the
//                  blocklist verifier, the post-import verifier, proven-source re-verification, the library healer sweep) yield:
//                  they skip their tick and run on the next one. A request ends when its status reaches ready / failed, when it is
//                  cancelled, or after PREPARE_GATE_MAX_SEC (default 240 s) so a forgotten tab can never starve the jobs.
// Coalescer      — duplicate requests for the same item inside a short window (a double click, a client retry 6 s later) share one
//                  result instead of starting a second search that walks the same dead releases.
export class PrepareGate {
  private active = new Map<string, number>();
  constructor(private maxMs = 240_000, private now: () => number = Date.now) {}

  /** a person asked for this item: background AltMount work yields until it ends */
  begin(key: string): void {
    this.active.set(key, this.now());
    if (this.active.size > 200) for (const k of this.active.keys()) { this.active.delete(k); break; }
  }

  end(key: string): void {
    this.active.delete(key);
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, at] of this.active) if (t - at > this.maxMs) this.active.delete(k);
  }

  /** keys of the requests a person is waiting on right now */
  keys(): string[] {
    this.sweep();
    return [...this.active.keys()];
  }

  /** is a user prepare request active? (a job that reads through AltMount should skip this tick) */
  busy(): boolean {
    this.sweep();
    return this.active.size > 0;
  }

  /** waits until idle, at most `maxWaitMs`; resolves true when idle, false when still busy at the deadline */
  async idle(maxWaitMs: number, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
    const until = this.now() + maxWaitMs;
    while (this.busy()) {
      if (this.now() >= until) return false;
      await sleep(Math.min(500, Math.max(1, until - this.now())));
    }
    return true;
  }
}

let shared: PrepareGate | undefined;
/** the process-wide gate (the app, the jobs and the routes all see the same one) */
export function prepareGate(): PrepareGate {
  return (shared ??= new PrepareGate(Number(process.env.PREPARE_GATE_MAX_SEC ?? 240) * 1000));
}
/** tests */
export function resetPrepareGate(g?: PrepareGate): void {
  shared = g;
}

export class Coalescer<T> {
  private m = new Map<string, { at: number; doneAt?: number; p: Promise<T> }>();
  constructor(private windowMs = 15_000, private now: () => number = Date.now) {}

  /**
   * Runs `fn` unless the same key ran less than `windowMs` ago (or is still running): then the earlier result is shared.
   * A failure is not remembered (the person may retry at once). `shared` tells the caller it was a duplicate.
   */
  run(key: string, fn: () => Promise<T>): { p: Promise<T>; shared: boolean } {
    const t = this.now();
    const hit = this.m.get(key);
    // still running, or finished less than `windowMs` ago
    if (hit && (hit.doneAt === undefined || t - hit.doneAt < this.windowMs)) return { p: hit.p, shared: true };
    const p = fn();
    const entry: { at: number; doneAt?: number; p: Promise<T> } = { at: t, p };
    this.m.set(key, entry);
    p.then(
      () => { entry.doneAt = this.now(); },
      () => { if (this.m.get(key) === entry) this.m.delete(key); },
    );
    if (this.m.size > 300) for (const [k, v] of this.m) if (v.doneAt !== undefined && t - v.doneAt >= this.windowMs) this.m.delete(k);
    return { p, shared: false };
  }

  forget(key: string): void {
    this.m.delete(key);
  }
}
