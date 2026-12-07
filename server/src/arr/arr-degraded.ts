// Transient Radarr / Sonarr failures while the Preparing screen polls. A 503, a timeout or a dropped connection on the arr's queue / history /
// movie lookup used to read as "empty": the overlay was skipped, the status fell back to Seerr's coarser event (progress jumps back) or, with
// an empty queue, to "searching" / "no release". Now:
//   * a failed read makes the status HOLD the last good state (same stage, same progress, same numbers), marked `degraded` + `stale`;
//   * the arr is asked again with a backoff (1 s, 2 s, 4 s, 8 s, 15 s ...) instead of on every poll; polls in between get the held state;
//   * only when the failures last longer than `failAfterMs` (default 120 s, ARR_DEGRADED_FAIL_SEC) the status becomes a failure, with a clear
//     reason ("Sonarr answered 503 for 2 minutes"), and the first good read after that clears it again.
// Pure (injected clock), unit tested in tests/unit/arr-degraded.test.ts and through the BFF in tests/contract/zk-arr-faults.test.ts.
import type { StatusResponse } from '../../../shared/api';
import type { PrepareDegraded } from '../../../shared/types';

export interface DegradedOptions {
  failAfterMs: number;
  /** backoff schedule after the 1st, 2nd, ... consecutive failure; the last entry repeats */
  backoffMs: number[];
}
export const DEFAULT_DEGRADED: DegradedOptions = { failAfterMs: 120_000, backoffMs: [1000, 2000, 4000, 8000, 15_000] };

export function degradedOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): DegradedOptions {
  const n = Number(env.ARR_DEGRADED_FAIL_SEC);
  return { ...DEFAULT_DEGRADED, failAfterMs: Number.isFinite(n) && n > 0 ? n * 1000 : DEFAULT_DEGRADED.failAfterMs };
}

interface Entry {
  good?: StatusResponse['event'];
  since?: number;
  fails: number;
  nextTryAt: number;
  reason: string;
  app: string;
}

export class ArrDegraded {
  private m = new Map<string, Entry>();
  counters = { held: 0, failed: 0, recovered: 0, skippedReads: 0 };
  constructor(readonly opts: DegradedOptions = DEFAULT_DEGRADED, private now: () => number = Date.now) {}

  /** false = still backing off from a failure: do not ask the arr, use `hold()` */
  due(key: string): boolean {
    const e = this.m.get(key);
    if (!e || e.since === undefined) return true;
    if (this.now() >= e.nextTryAt) return true;
    this.counters.skippedReads++;
    return false;
  }

  /** a good read: remember this event as the last good state, clear any failure run */
  ok(key: string, ev: StatusResponse['event']): void {
    const e = this.m.get(key) ?? { fails: 0, nextTryAt: 0, reason: '', app: '' };
    if (e.since !== undefined) this.counters.recovered++;
    this.m.set(key, { good: ev, fails: 0, nextTryAt: 0, reason: '', app: '', since: undefined });
    if (this.m.size > 400) this.m.delete(this.m.keys().next().value as string);
  }

  /** a failed read */
  fail(key: string, app: string, reason: string): void {
    const t = this.now();
    const e = this.m.get(key) ?? { fails: 0, nextTryAt: 0, reason: '', app };
    e.since ??= t;
    e.fails++;
    e.reason = reason;
    e.app = app;
    e.nextTryAt = t + this.opts.backoffMs[Math.min(e.fails, this.opts.backoffMs.length) - 1]!;
    this.m.delete(key);
    this.m.set(key, e);
  }

  /** is this item in a failure run now (tests, admin) */
  degraded(key: string): PrepareDegraded | undefined {
    const e = this.m.get(key);
    if (!e || e.since === undefined) return undefined;
    return { source: 'arr', since: e.since, reason: e.reason, failsInSec: Math.max(0, Math.ceil((e.since + this.opts.failAfterMs - this.now()) / 1000)) };
  }

  /**
   * The status to return while the arr cannot be read. Within the window: the last good event (or, with none, the event the caller already has),
   * never reset to an earlier one, flagged. After the window: a failure with the reason.
   */
  hold(key: string, r: StatusResponse): StatusResponse {
    const e = this.m.get(key);
    const d = this.degraded(key);
    if (!e || !d) return r;
    const t = this.now();
    if (t - e.since! >= this.opts.failAfterMs) {
      this.counters.failed++;
      const secs = Math.round((t - e.since!) / 1000);
      const message = `${e.app} hasn’t answered for ${secs >= 90 ? `${Math.round(secs / 60)} minutes` : `${secs} seconds`} (${e.reason}). Nothing was lost: try again in a moment.`;
      return {
        ...r,
        availability: { state: 'unavailable', note: message },
        event: { step: 'failed', progress: e.good?.progress ?? 0, message, ...(e.good?.stageId ? { stageId: e.good.stageId } : {}), degraded: { ...d, failsInSec: 0 }, stale: true },
      };
    }
    this.counters.held++;
    // the better of the held state and what the caller has (a held state never replaces a more advanced event, and never an earlier one replaces it)
    const base = e.good && e.good.progress >= r.event.progress ? e.good : r.event;
    return { ...r, event: { ...base, degraded: d, stale: true } };
  }

  forget(key: string): void {
    this.m.delete(key);
  }
}
