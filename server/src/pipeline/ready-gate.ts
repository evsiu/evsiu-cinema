// The "Checking it plays" state. Before this, the Ready probe (ready-probe.ts: 3 ranged reads through the mount, capped at 8 s) ran INSIDE the
// status request that was about to say Ready, so the screen was silent for up to 8 s with the bar at its last value. Now the probe runs once per
// item in the background (one in-flight check per key, the probe itself caches its verdict per file) and the status request waits for it only
// briefly (READY_VERIFY_WAIT_MS, default 1200 ms). If it has not answered by then the status says what is really happening:
//   stage / stageId 'verifying', message 'Checking it plays', step 'library', progress 0.97
// never Ready, never 100 %. The next poll finds the verdict (ok / slow / skip -> Ready as before; bad -> the file is being replaced).
import type { StatusResponse } from '../../../shared/api';
import { VERIFYING_MESSAGE } from '../../../shared/prepare-progress';
import type { ReadyVerdict } from './ready-probe';

export type ProbeQuery = { kind: 'tv' | 'movie'; tmdbId: number; season?: number; episode?: number };
export interface Checker {
  check(q: ProbeQuery): Promise<ReadyVerdict>;
}

export class ReadyGate {
  private inflight = new Map<string, Promise<ReadyVerdict>>();
  /** how many status requests had to say 'verifying' (admin counters) */
  verifyingServed = 0;
  constructor(private probe: Checker, private waitMs = 1200) {}

  /** the verdict if it arrives within the wait, else undefined (the probe keeps running; ask again on the next poll) */
  async verdict(key: string, q: ProbeQuery): Promise<ReadyVerdict | undefined> {
    const run = this.run(key, q);
    if (this.waitMs <= 0) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), this.waitMs); timer.unref?.(); });
    try {
      return await Promise.race([run, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The import just finished: start the check now, beside the library's listing, instead of after it. A check that ran keeps its verdict
   * (ready-probe.ts), so the status finds it. One that could not see the file yet says nothing, and the status asks again.
   */
  ahead(key: string, q: ProbeQuery): void {
    if (this.inflight.has(key)) return;
    const early = this.probe.check(q).catch((): ReadyVerdict => ({ verdict: 'skip' }));
    this.start(key, early.then((v) => (v.verdict === 'skip' ? this.ask(q) : v)));
  }

  private ask(q: ProbeQuery): Promise<ReadyVerdict> {
    return this.probe.check(q).catch((e): ReadyVerdict => ({ verdict: 'skip', reason: `check failed: ${String(e).slice(0, 80)}` }));
  }

  private start(key: string, p: Promise<ReadyVerdict>): Promise<ReadyVerdict> {
    this.inflight.set(key, p);
    void p.finally(() => { if (this.inflight.get(key) === p) this.inflight.delete(key); });
    return p;
  }

  private run(key: string, q: ProbeQuery): Promise<ReadyVerdict> {
    return this.inflight.get(key) ?? this.start(key, this.ask(q));
  }

  inFlight(): number {
    return this.inflight.size;
  }
}

/** the status while the probe runs: honest stage, own caption, below 100 %, no jellyfinId (nothing to play yet) */
export function verifyingStatus(r: StatusResponse): StatusResponse {
  const { jellyfinId: _omit, ...rest } = r;
  return {
    ...rest,
    availability: { state: 'preparing', progress: 0.97, note: VERIFYING_MESSAGE },
    event: { step: 'library', progress: 0.97, message: VERIFYING_MESSAGE, stage: 'verifying', stageId: 'verifying', stalled: false },
  };
}
