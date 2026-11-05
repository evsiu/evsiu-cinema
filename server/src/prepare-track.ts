// The Preparing screen's memory. The screen used to keep its own clock and "furthest step" in component state, so leaving and
// coming back restarted the timer at 0:00 and could show an earlier step (a retry searches again, a second queue item reports a
// smaller number). The truth lives here, per title (and episode): when it started, which steps it reached and when, the furthest
// step and progress so far. Every status poll passes through observe(); what comes out only ever moves forward.
//
// The time left is not made up either: finished preparations are recorded (how long a movie / an episode really took here) and
// the typical time is their median. Before there are any, a conservative default is used and flagged as such.
import type { PrepareEvent, PrepareStep } from '../../shared/types';

const ORDER: PrepareStep[] = ['requested', 'searching', 'found', 'mounted', 'library', 'ready'];
const idx = (s: PrepareStep): number => ORDER.indexOf(s);

export interface TrackedEvent extends PrepareEvent {
  /** how long this preparation has been going, by the server's clock (the client subtracts it from ITS clock: no skew) */
  elapsedMs: number;
  /** ms since the start at which each step was first reached */
  reachedMs: Partial<Record<PrepareStep, number>>;
  /** what this usually takes here (seconds): the median of finished ones, or a default */
  typicalSec: number;
  typicalFrom: 'history' | 'default';
}

interface Rec {
  startedAt: number;
  furthest: number;
  progress: number;
  message: string;
  reached: Partial<Record<PrepareStep, number>>;
  seen: number;
  doneAt?: number;
  /** start() ran for this record (a request really went out). A record made by a status poll alone has no true start. */
  began: boolean;
}

export interface TrackStore {
  load(): Record<string, number[]>;
  save(h: Record<string, number[]>): void;
}

const DEFAULT_SEC: Record<string, number> = { movie: 75, episode: 45 };
const KEEP = 40;
/** a record nobody has asked about for this long is a different preparation next time */
const STALE_MS = 45 * 60_000;
/** a finished one stays long enough for a re-entered screen to say "Ready" with its real time */
const DONE_MS = 10 * 60_000;

export class PrepareTracker {
  private recs = new Map<string, Rec>();
  private history: Record<string, number[]>;

  constructor(private store?: TrackStore, private now: () => number = Date.now) {
    this.history = store?.load() ?? {};
  }

  /** a request just went out: that is the true start (a poll that finds nothing recorded starts the clock only then) */
  start(key: string): void {
    const t = this.now();
    const r = this.recs.get(key);
    // only a request that really began keeps its clock: a record a status poll made earlier (the title page asking, a screen opened before the
    // request went out) used to win here, and the screen then showed minutes "elapsed" for a request that had just started (stale 184 s)
    if (r && r.began && !r.doneAt && t - r.seen < STALE_MS) return;
    this.recs.set(key, { startedAt: t, furthest: 0, progress: 0, message: '', reached: { requested: 0 }, seen: t, began: true });
  }

  /** the person cancelled this request: its clock and steps are forgotten */
  forget(key: string): void {
    this.recs.delete(key);
  }

  typical(kind: string): { sec: number; from: 'history' | 'default' } {
    const h = [...(this.history[kind] ?? [])].sort((a, b) => a - b);
    if (h.length >= 3) return { sec: Math.max(10, h[Math.floor(h.length / 2)]!), from: 'history' };
    return { sec: DEFAULT_SEC[kind] ?? 60, from: 'default' };
  }

  observe(key: string, kind: 'movie' | 'episode', ev: PrepareEvent): TrackedEvent {
    const t = this.now();
    this.sweep(t);
    let r = this.recs.get(key);
    if (r && (t - r.seen > STALE_MS || (r.doneAt !== undefined && t - r.doneAt > DONE_MS))) r = undefined;
    if (!r) {
      // already there when first asked about: nothing was waited for
      r = { startedAt: t, furthest: 0, progress: 0, message: '', reached: {}, seen: t, began: false };
      this.recs.set(key, r);
    }
    r.seen = t;
    const elapsed = t - r.startedAt;
    let out: PrepareEvent = ev;
    if (ev.step !== 'failed') {
      const i = idx(ev.step);
      if (i > r.furthest) {
        r.furthest = i;
        r.message = ev.message;
      } else if (i === r.furthest) {
        r.message = ev.message;
      }
      // reached steps are stamped, including any the arrs skipped past (a title that was already searching when we looked)
      for (let j = 0; j <= r.furthest; j++) if (r.reached[ORDER[j]!] === undefined) r.reached[ORDER[j]!] = elapsed;
      r.progress = Math.max(r.progress, ev.progress);
      out = { ...ev, step: ORDER[r.furthest]!, progress: r.progress, message: i < r.furthest ? r.message : ev.message };
      if (ev.step === 'ready' && r.doneAt === undefined) {
        r.doneAt = t;
        // only a preparation we watched from near its start teaches the next estimate
        if (elapsed >= 2_000 && elapsed <= 30 * 60_000) this.learn(kind, elapsed / 1000);
      }
    }
    const typ = this.typical(kind);
    let etaSec = out.etaSec;
    if (etaSec === undefined && out.step !== 'ready' && out.step !== 'failed') {
      const left = typ.sec - elapsed / 1000;
      // past the typical time there is no honest number: say nothing rather than count down from a guess
      etaSec = left > 3 ? Math.ceil(left) : undefined;
    }
    return { ...out, etaSec, elapsedMs: elapsed, reachedMs: { ...r.reached }, typicalSec: typ.sec, typicalFrom: typ.from };
  }

  private learn(kind: string, sec: number): void {
    const h = this.history[kind] ?? (this.history[kind] = []);
    h.push(Math.round(sec * 10) / 10);
    while (h.length > KEEP) h.shift();
    this.store?.save(this.history);
  }

  private sweep(t: number): void {
    if (this.recs.size < 300) return;
    for (const [k, r] of this.recs) if (t - r.seen > STALE_MS) this.recs.delete(k);
  }
}
