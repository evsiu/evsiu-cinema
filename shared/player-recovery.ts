// Player recovery policy (pure, unit-tested in tests/unit/recovery.test.ts). The web player feeds it what went
// wrong — a <video> error, an hls.js ERROR, a stall, a resume after a long pause — and gets back what to do:
//
//   hls.js network error (5xx / timeout / offline)   → startLoad() with backoff, up to 3 times, then a new session
//   hls.js media error                                → recoverMediaError(), then swapAudioCodec()+recover, then new session
//   401 / 403 (play token expired: 8 h sliding, BFF restarted) or 404 / 410 (Jellyfin restarted, transcode gone)
//                                                     → a new session: POST /api/play again at the current position
//   direct play <video> error (network / src / decode) → a new session at the current position
//   stalled > stallMs with no progress                → hls: startLoad(); again → new session. direct: new session
//   stands still with the next seconds loaded         → a seek to the same spot after 4 s, and once more (shouldUnstick)
//   a jump never lands with its spot loaded          → hls.js: the player's buffer is built again; direct: the same seek again. After 3, 6 and 12 s (shouldSeekAgain)
//   resumed after a long pause                        → a new session (transcode reaped, token may be stale)
//
// Backoff 0.5 → 1 → 2 → 4 → 8 → 15 s. After `maxResessions` new sessions without `healthyMs` of good playback in
// between, it gives up (the player shows "Can't play this right now" with Try again).

export type FaultKind = 'network' | 'media' | 'auth' | 'gone' | 'stall' | 'long-pause' | 'decode' | 'unsupported' | 'offline';

export interface Fault {
  kind: FaultKind;
  /** HTTP status when known (hls.js response code) */
  status?: number;
  /** hls.js `fatal` — a non-fatal error is only acted on when it is an auth/gone status */
  fatal?: boolean;
}

export type RecoveryStep = 'ignore' | 'startLoad' | 'recoverMedia' | 'swapAudio' | 'resession' | 'give-up';

export interface RecoveryAction {
  step: RecoveryStep;
  delayMs: number;
  /** a short line for logs / the e2e log */
  reason: string;
}

export interface RecoveryOptions {
  maxNetworkRetries: number;
  maxResessions: number;
  /** playback that ran this long resets every counter */
  healthyMs: number;
  /** no progress while not paused this long = a stall */
  stallMs: number;
  /** resuming after a pause longer than this re-creates the session (hls) */
  longPauseHlsMs: number;
  /** … and for direct play (the play token is 8 h sliding) */
  longPauseDirectMs: number;
}

export const DEFAULT_RECOVERY: RecoveryOptions = {
  maxNetworkRetries: 3,
  maxResessions: 6,
  healthyMs: 15_000,
  stallMs: 20_000,
  longPauseHlsMs: 30 * 60_000,
  longPauseDirectMs: 4 * 3600_000,
};

/** this much film since the last fault, short waits and all, is good playback */
export const RAN_WELL_SEC = 60;

const BACKOFF = [500, 1000, 2000, 4000, 8000, 15000];
export const backoffMs = (n: number): number => BACKOFF[Math.max(0, Math.min(BACKOFF.length - 1, n))];

/** 401/403: the stream link (play token) or the BFF session expired; 404/410: the upstream item/transcode is gone */
export function faultFromStatus(status: number | undefined): FaultKind | null {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404 || status === 410) return 'gone';
  return null;
}

export class RecoveryPolicy {
  private network = 0;
  private media = 0;
  private stalls = 0;
  private resessions = 0;
  /** seconds of film since the last fault that was acted on */
  private ranSec = 0;
  /** the fault the last decide() was given (the player reports it to the server) */
  lastFault: Fault | null = null;
  constructor(readonly protocol: 'hls' | 'direct', readonly opts: RecoveryOptions = DEFAULT_RECOVERY, resessionsSoFar = 0) {
    this.resessions = resessionsSoFar;
  }

  /** how many new sessions this play has needed since it last played well */
  get resessionCount(): number {
    return this.resessions;
  }

  /** it stalled more than once without playing well in between */
  get stallsAgain(): boolean {
    return this.stalls >= 2;
  }

  /** playback has been fine for `healthyMs`: start counting from zero again */
  healthy(): void {
    this.network = this.media = this.stalls = this.resessions = this.ranSec = 0;
  }

  /** the clock moved this many seconds. On a weak line a film may never run `healthyMs` without a short wait, yet it does get on: RAN_WELL_SEC of film
   *  since the last fault counts as healthy too, or a few drops spread over an hour would add up and end it. True: the counts begin again */
  ran(sec: number): boolean {
    if (!(sec > 0 && sec < 5)) return false; // (a jump is not playback)
    this.ranSec += sec;
    if (this.ranSec < RAN_WELL_SEC) return false;
    this.healthy();
    return true;
  }

  private resession(reason: string): RecoveryAction {
    if (this.resessions >= this.opts.maxResessions) return { step: 'give-up', delayMs: 0, reason: `${reason}; gave up after ${this.resessions} new sessions` };
    const delayMs = backoffMs(this.resessions);
    this.resessions++;
    return { step: 'resession', delayMs, reason };
  }

  decide(f: Fault): RecoveryAction {
    this.lastFault = f;
    if (f.fatal !== false) this.ranSec = 0;
    const st = faultFromStatus(f.status);
    const kind = st ?? f.kind;
    if (kind === 'auth') return this.resession(`stream link refused (${f.status ?? 'auth'})`);
    if (kind === 'gone') return this.resession(`stream gone upstream (${f.status ?? 404})`);
    if (kind === 'long-pause') return this.resession('resumed after a long pause');
    if (this.protocol === 'hls') {
      if (f.fatal === false) return { step: 'ignore', delayMs: 0, reason: 'non-fatal' };
      switch (kind) {
        case 'network':
        case 'offline':
          if (this.network < this.opts.maxNetworkRetries) {
            const delayMs = backoffMs(this.network);
            this.network++;
            return { step: 'startLoad', delayMs, reason: `network error, retry ${this.network}/${this.opts.maxNetworkRetries}` };
          }
          return this.resession('network kept failing');
        case 'media':
        case 'decode':
          this.media++;
          if (this.media === 1) return { step: 'recoverMedia', delayMs: 0, reason: 'media error' };
          if (this.media === 2) return { step: 'swapAudio', delayMs: 0, reason: 'media error again' };
          return this.resession('media errors kept coming');
        case 'stall':
          this.stalls++;
          if (this.stalls === 1) return { step: 'startLoad', delayMs: 0, reason: 'stalled' };
          return this.resession('stalled again');
        default:
          return this.resession(kind);
      }
    }
    // direct play: the browser owns the HTTP requests; the only lever is a fresh session (new token, new URL)
    if (kind === 'stall') {
      this.stalls++;
      return this.resession('stalled');
    }
    return this.resession(kind === 'decode' ? 'decode error' : kind === 'unsupported' ? 'source refused' : 'network error');
  }

  /** was this pause long enough that the session should be re-created before playing on? */
  longPause(pausedMs: number): boolean {
    return pausedMs >= (this.protocol === 'hls' ? this.opts.longPauseHlsMs : this.opts.longPauseDirectMs);
  }
}

/** MediaError.code → fault (1 = aborted by the user agent: not a fault) */
export function faultFromMediaError(code: number | undefined): Fault | null {
  switch (code) {
    case 2:
      return { kind: 'network', fatal: true };
    case 3:
      return { kind: 'decode', fatal: true };
    case 4:
      // MEDIA_ERR_SRC_NOT_SUPPORTED is also what a 401/404 on the src looks like from the page
      return { kind: 'unsupported', fatal: true };
    default:
      return null;
  }
}

/** the clock stood still this long although the next seconds are loaded: the engine is stuck, not waiting for the network */
export const UNSTICK_MS = 4_000;
/**
 * The player's answer to a stuck engine: seek to the very spot it stands on, which restarts the decoders without moving the film
 * (22 Dec 2026: WebKit stood still after a language switch with the whole film loaded; hls.js only helps when there is a hole in what is
 * loaded, and the stall watchdog above took 40 s to get to a new session). Twice per spot, then the watchdog takes over.
 * @param stillMs how long the clock has stood still, not counting seeks and pauses
 * @param aheadSec loaded without a hole from the clock on (video and sound both)
 */
export function shouldUnstick(o: { stillMs: number; aheadSec: number; seeking: boolean; tries: number }): boolean {
  return !o.seeking && o.aheadSec >= 2 && o.tries < 2 && o.stillMs >= UNSTICK_MS;
}

/** a jump whose spot is loaded (2 s from it on) lands in well under a second; this long and the engine has lost it */
export const LOST_SEEK_MS = 3_000;
/** Ask a lost jump again? Three times, waiting twice as long each time: a slow box that is still decoding is not pushed over and over. */
export function shouldSeekAgain(o: { waitedMs: number; tries: number }): boolean {
  return o.tries < 3 && o.waitedMs >= LOST_SEEK_MS * 2 ** o.tries;
}

/** seconds loaded without a hole from the clock on (video and sound both) */
export function loadedAhead(v: { currentTime: number; buffered: { length: number; start(i: number): number; end(i: number): number } }): number {
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) > v.currentTime) return v.buffered.end(i) - v.currentTime;
  return 0;
}

/**
 * Was the clock running at this look, one second after the last? Only a film that ran can get stuck; one that just landed after a jump
 * may take its time. A slip back of a moment is not a jump: a clock that slipped back 0.06 s and then stood still was never freed
 * (23 Dec 2026, after a Firefox run on CI ended that way).
 * @param step seconds the clock moved since the last look (not 0)
 * @param ran the answer at the last look
 */
export function clockRan(step: number, ran: boolean): boolean {
  return step > 0 ? step < 5 : ran && step > -0.5;
}

/** the clock may stand this long (a short wait for data) before good playback has to be shown again from the start */
export const HEALTHY_STILL_MS = 3_000;
/**
 * Since when playback has been good: from the first look the clock ran, until it has stood still for a moment. Null: not good now.
 * @param step seconds the clock moved since the last look
 * @param stillMs how long the clock has stood
 */
export function healthyFrom(since: number | null, step: number, stillMs: number, now: number): number | null {
  if (step > 0 && step < 5) return since ?? now;
  return stillMs > HEALTHY_STILL_MS ? null : since;
}
