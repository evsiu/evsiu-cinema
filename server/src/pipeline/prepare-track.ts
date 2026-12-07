// The Preparing screen's memory. The screen used to keep its own clock and "furthest step" in component state, so leaving and
// coming back restarted the timer at 0:00 and could show an earlier step (a retry searches again, a second queue item reports a
// smaller number). The truth lives here, per title (and episode): when it started, which steps it reached and when, the furthest
// step and progress so far. Every status poll passes through observe(); what comes out only ever moves forward.
//
// The time left is not made up either: finished preparations are recorded (how long a movie / an episode really took here) and
// the typical time is their median. Before there are any, a conservative default is used and flagged as such.
import type { PrepareEvent, PrepareStep } from '../../../shared/types';
import { stageIdFor } from '../../../shared/prepare-progress';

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
  /** the Ready was withdrawn (AltMount repaired / replaced the file, or the Ready probe failed): when it was noticed */
  replacingSince?: number;
  /** ms since the stage, sub-progress, retry count or queue position last changed (the stall detector's input; survives a re-opened screen) */
  idleMs: number;
}

interface Rec {
  startedAt: number;
  furthest: number;
  progress: number;
  message: string;
  reached: Partial<Record<PrepareStep, number>>;
  seen: number;
  doneAt?: number;
  failedNoted?: boolean;
  /** since when a preparation that reported Ready has stopped being Ready (its file went away again) */
  regress?: number;
  replacingSince?: number;
  learned?: boolean;
  /** start() ran for this record (a request really went out). A record made by a status poll alone has no true start. */
  began: boolean;
  /** the last time anything visible changed, and what "visible" looked like then */
  changedAt: number;
  sig: string;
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

/** hooks for the persisted timings (prepare-timings.ts) */
export interface TrackListener {
  onStart?(key: string, kind: 'movie' | 'episode'): void;
  onStep?(key: string, step: PrepareStep, ms: number): void;
  onFinish?(key: string, kind: 'movie' | 'episode', outcome: 'ready' | 'failed', ms: number): void;
}

/** a preparation that reached Ready stays known this long, so "the file went away again" can be told apart from "never there" */
const READY_MEMORY_MS = 60 * 60_000;

export class PrepareTracker {
  private recs = new Map<string, Rec>();
  private history: Record<string, number[]>;
  private readyAt = new Map<string, number>();
  listener?: TrackListener;

  constructor(private store?: TrackStore, private now: () => number = Date.now) {
    this.history = store?.load() ?? {};
  }

  /** a preparation we watched from its request that has not reported Ready yet (the Ready probe only looks at these) */
  pendingReady(key: string): boolean {
    const r = this.recs.get(key);
    return !!r && r.doneAt === undefined && this.now() - r.seen < STALE_MS;
  }

  /** when this item last reported Ready (within the last hour), else undefined */
  recentReady(key: string): number | undefined {
    const at = this.readyAt.get(key);
    return at !== undefined && this.now() - at < READY_MEMORY_MS ? at : undefined;
  }

  /** the Ready was withdrawn (the file failed its check): the next Ready counts as a new one */
  unready(key: string): void {
    const r = this.recs.get(key);
    if (r) { r.doneAt = undefined; r.furthest = Math.min(r.furthest, idx('library')); }
  }

  /** a request just went out: that is the true start (a poll that finds nothing recorded starts the clock only then) */
  start(key: string): void {
    const t = this.now();
    const r = this.recs.get(key);
    this.readyAt.delete(key);
    // only a request that really began keeps its clock: a record a status poll made earlier (the title page asking, a screen opened before the
    // request went out) used to win here, and the screen then showed minutes "elapsed" for a request that had just started (stale 184 s)
    if (r && r.began && !r.doneAt && t - r.seen < STALE_MS) return;
    this.recs.set(key, { startedAt: t, furthest: 0, progress: 0, message: '', reached: { requested: 0 }, seen: t, began: true, changedAt: t, sig: '' });
    this.listener?.onStart?.(key, key.split('|')[2] || key.includes('tmdb-tv') ? 'episode' : 'movie');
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
      r = { startedAt: t, furthest: 0, progress: 0, message: '', reached: {}, seen: t, began: false, changedAt: t, sig: '' };
      this.recs.set(key, r);
    }
    r.seen = t;
    const elapsed = t - r.startedAt;
    // it said Ready and now the library no longer has it: not a glitch if that holds for 4 s. Report the real step again, flagged as a replacement
    if (r.doneAt !== undefined && ev.step !== 'ready' && ev.step !== 'failed') {
      r.regress ??= t;
      if (t - r.regress >= 4_000) {
        r.doneAt = undefined;
        r.furthest = idx(ev.step);
        r.progress = ev.progress;
        r.message = ev.message;
        r.replacingSince = r.regress;
        r.learned = true;
      }
    } else if (ev.step === 'ready') r.regress = undefined;
    let out: PrepareEvent = ev;
    if (ev.step === 'failed' && !r.failedNoted) {
      r.failedNoted = true;
      this.listener?.onFinish?.(key, kind, 'failed', elapsed);
    }
    if (ev.step !== 'failed') {
      const i = idx(ev.step);
      if (i > r.furthest) {
        r.furthest = i;
        r.message = ev.message;
      } else if (i === r.furthest) {
        r.message = ev.message;
      }
      // reached steps are stamped, including any the arrs skipped past (a title that was already searching when we looked)
      for (let j = 0; j <= r.furthest; j++) if (r.reached[ORDER[j]!] === undefined) { r.reached[ORDER[j]!] = elapsed; this.listener?.onStep?.(key, ORDER[j]!, elapsed); }
      r.progress = Math.max(r.progress, ev.progress);
      out = { ...ev, step: ORDER[r.furthest]!, progress: r.progress, message: i < r.furthest ? r.message : ev.message };
      if (ev.step === 'ready' && r.doneAt === undefined) {
        r.doneAt = t;
        this.readyAt.set(key, t);
        if (this.readyAt.size > 300) this.readyAt.delete(this.readyAt.keys().next().value as string);
        this.listener?.onFinish?.(key, kind, 'ready', elapsed);
        // only a preparation we watched from near its start teaches the next estimate
        if (!r.learned && elapsed >= 2_000 && elapsed <= 30 * 60_000) this.learn(kind, elapsed / 1000);
        r.learned = true;
        r.replacingSince = undefined;
      }
    }
    // the stage id of the event as it is NOW (not clamped forward: a retry says 'searching' again, `retries` says why), and how long nothing has changed
    const stageId = out.stageId ?? stageIdFor(out);
    const sig = `${out.step}|${out.stage ?? ''}|${stageId ?? ''}|${Math.round(out.progress * 100)}|${out.sub?.done ?? ''}|${out.queue?.ahead ?? ''}|${out.retries ?? ''}`;
    if (sig !== r.sig) { r.sig = sig; r.changedAt = t; }
    const typ = this.typical(kind);
    let etaSec = out.etaSec;
    if (etaSec === undefined && out.step !== 'ready' && out.step !== 'failed') {
      const left = typ.sec - elapsed / 1000;
      // past the typical time there is no honest number: say nothing rather than count down from a guess
      etaSec = left > 3 ? Math.ceil(left) : undefined;
    }
    return { ...out, ...(stageId ? { stageId } : {}), etaSec, idleMs: t - r.changedAt, elapsedMs: elapsed, reachedMs: { ...r.reached }, typicalSec: typ.sec, typicalFrom: typ.from, ...(r.replacingSince !== undefined && out.step !== 'ready' ? { replacingSince: r.replacingSince } : {}) };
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
