// "Preparing" time budget (pure; tests/unit/prepare.test.ts). The page polls /api/status; this decides when to
// stop pretending it's about to start:
//
//   ok     progress is moving, or it's early
//   slow   nothing changed for longer than the stage normally takes → "Taking longer than usual" + Notify me
//   stuck  the server says nothing will move on its own (no releases / indexers / download client down) → say so,
//          offer Notify me (the BFF keeps watching and tells every device when it's ready)
//
// Transient poll errors (network, 5xx, 429) are retried with backoff and never end the wait by themselves; only
// `maxPollErrors` in a row (≈ 2 minutes) does.
import type { PrepareEvent } from './types';

export interface BudgetOptions {
  /** searching / requested with no change */
  searchMs: number;
  /** downloading / found with no progress change */
  downloadMs: number;
  /** adding to the library (import + Jellyfin scan) */
  libraryMs: number;
  maxPollErrors: number;
}

export const DEFAULT_BUDGET: BudgetOptions = { searchMs: 3 * 60_000, downloadMs: 5 * 60_000, libraryMs: 4 * 60_000, maxPollErrors: 8 };

export interface Stamped {
  e: PrepareEvent;
  at: number;
}

export type Verdict = { state: 'ok' } | { state: 'slow' | 'stuck'; reason: string };

/** the time of the last real change (step, stage, or ≥ 1 % progress) */
export function lastChange(events: Stamped[]): number {
  let at = events[0]?.at ?? 0;
  for (let i = 1; i < events.length; i++) {
    const a = events[i - 1].e;
    const b = events[i].e;
    if (a.step !== b.step || a.stage !== b.stage || Math.abs(b.progress - a.progress) >= 0.01) at = events[i].at;
  }
  return at;
}

export function prepareVerdict(events: Stamped[], now: number, o: BudgetOptions = DEFAULT_BUDGET): Verdict {
  const last = events[events.length - 1]?.e;
  if (!last || last.step === 'ready' || last.step === 'failed') return { state: 'ok' };
  if (last.stalled) return { state: 'stuck', reason: last.message };
  const idle = now - lastChange(events);
  const budget = last.step === 'library' ? o.libraryMs : last.step === 'searching' || last.step === 'requested' ? o.searchMs : o.downloadMs;
  if (idle > budget) {
    const min = Math.round(idle / 60_000);
    return {
      state: 'slow',
      reason:
        last.step === 'requested'
          ? `Still waiting for the request to be approved (${min} min).`
          : last.step === 'searching'
            ? `No release has turned up in ${min} min. It may take a while.`
            : last.step === 'library'
              ? 'It’s downloaded; the library scan is taking longer than usual.'
              : `No progress for ${min} min.`,
    };
  }
  return { state: 'ok' };
}

/** transient = worth retrying: network failure (no status), 408, 429, 5xx */
export function transientPollError(status: number | undefined): boolean {
  return status === undefined || status === 0 || status === 408 || status === 429 || status >= 500;
}

/**
 * How long until the next look at a preparing title. The server holds an answer until something changes (`wait`), so after a change, or after an
 * answer it held, the next question goes out at once and is held in turn: "ready" shows the moment it happens. (Until 24 Dec 2026 every change was
 * followed by a 2 to 4 s pause, so a title that became ready right after another step showed up that much later.) An instant answer with nothing new
 * comes from a server that does not hold: that one keeps the slow back-off (`interval`).
 */
export const nextLookMs = (o: { heldMs: number; changed: boolean; interval: number }): number => (o.heldMs >= 1000 ? 50 : o.changed ? 250 : o.interval);

/** after the n-th error in a row; one without a status is a broken line, and the film may be ready by the time it is back: asked again soon */
export const pollBackoffMs = (n: number, status?: number): number => Math.min(status ? 30_000 : 5000, 2000 * 2 ** Math.max(0, n - 1));

/**
 * How long a question may stay unanswered. The server holds one for 3 s at most, so much more than that means the answer was lost on the way
 * (a phone that changed networks): the question is asked again. Each loss doubles the patience, for a server that really is that slow.
 */
export const lostAfterMs = (losses: number): number => Math.min(60_000, 9000 * 2 ** losses);

/**
 * Title page refresh while the title itself is being fetched (audit fix): only `requested` / `preparing` are "in
 * progress" — an On-demand title waits for an explicit Get and is never polled. 3 s, then ×1.5 up to 30 s.
 */
const TITLE_POLL_STATES = ['requested', 'preparing'] as const;
export function titlePollActive(state: string | undefined): boolean {
  return !!state && (TITLE_POLL_STATES as readonly string[]).includes(state);
}
export function titlePollDelayMs(attempt: number): number {
  return Math.min(30_000, Math.round(3000 * Math.pow(1.5, Math.max(0, attempt))));
}
