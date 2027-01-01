// Fail over to the next copy at once (10 Dec 2026, Dune: Part Two).
//
// The problem: a person asks for a title, the arr (or our own pre-filter) grabs a copy, AltMount finds it taken down and fails it in 1-5 s.
// Since 9 Dec the arrs no longer re-grab by themselves (autoRedownloadFailed off: it looped 38 times on one film), and the Researcher only
// searches again after 10 minutes. So ONE dead copy ended the request: "No copy found" 30 s later, while other copies were still there.
//
// While a person waits on the Preparing screen, this follows the item: it reads the arr's history for that one film / episode every
// GRAB_FOLLOW_POLL_MS. When the newest event is a failed download and nothing newer was grabbed, it runs the pre-filter again at once
// (the failed copy is on the arr's blocklist by then, so the triaged search moves on to the next live one). It stops when:
//   · the item imported (or the file is there),
//   · GRAB_FOLLOW_MAX (default 6) copies were tried this way, or nothing usable was left to grab,
//   · GRAB_FOLLOW_WINDOW_MIN (default 15) passed since the request,
//   · the request was cancelled (stop()).
// While a retry is being searched, active() is true and the status says "trying another copy" instead of "No copy found".
// GRAB_FOLLOW=off disables it (the request behaves as before).
import { arrCall } from '../arr/arrhttp';
import type { ArrEndpoint } from '../arr/arrstatus';
import { envNumber, envOff } from '../envparse';
import type { AuditSink } from '../state';

export interface FollowConfig {
  enabled: boolean;
  pollMs: number;
  /** poll this often for the first fastForMs after a grab: a failed copy is replaced within about a second, not 3-4 s */
  fastPollMs?: number;
  fastForMs?: number;
  maxRetries: number;
  windowMs: number;
  /**
   * a grab the app made that never shows in the arr's history (no grabbed / failed / imported event) after this long did not land: the arr
   * could not fetch its NZB (an indexer's download cap answering 429). It is treated like a failed copy (GRAB_FOLLOW_LANDED_SEC, 30; 0 = off)
   */
  landedMs?: number;
}

export function followConfigFromEnv(env: NodeJS.ProcessEnv = process.env): FollowConfig {
  return {
    enabled: !envOff((env.GRAB_FOLLOW ?? 'on').toLowerCase()),
    pollMs: Math.max(250, envNumber(env.GRAB_FOLLOW_POLL_MS, 2000)),
    fastPollMs: Math.max(200, envNumber(env.GRAB_FOLLOW_FAST_POLL_MS, 500)),
    fastForMs: Math.max(0, envNumber(env.GRAB_FOLLOW_FAST_SEC, 120) * 1000),
    maxRetries: Math.max(0, Math.floor(envNumber(env.GRAB_FOLLOW_MAX, 6))),
    windowMs: Math.max(60_000, envNumber(env.GRAB_FOLLOW_WINDOW_MIN, 15) * 60_000),
    landedMs: Math.max(0, envNumber(env.GRAB_FOLLOW_LANDED_SEC, 30) * 1000),
  };
}

/** one film (Radarr movie id) or one episode (Sonarr episode id) a person is waiting for */
export interface FollowTarget {
  /** the Preparing screen's key (titleId|lane|episodeId) */
  key: string;
  kind: 'radarr' | 'sonarr';
  e: ArrEndpoint;
  itemId: number;
  label: string;
  /** when the app itself grabbed a copy for this item (the pre-filter said 'grabbed'): checked to have landed in the arr, see landedMs */
  expectGrabAt?: number;
}

export interface HistoryRow {
  eventType?: string;
  date?: string;
  sourceTitle?: string;
  data?: { message?: string };
}

/** what one retry did: grabbed = a new copy is on its way (ours, or the arr's own) */
export type RetryResult = { grabbed: boolean; reason: string };

export interface FollowDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** search again and grab the best live copy (the pre-filter, not background: the answer is final) */
  retry: (t: FollowTarget, attempt: number) => Promise<RetryResult>;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  /** called on every look of a follow's first `WAITING_MS`: somebody sits on the Preparing screen, background reads give way */
  onWaiting?: () => void;
  /**
   * the follow ended with no copy on its way: every allowed copy failed ('exhausted') or the retry found nothing to grab ('nothing-left').
   * The catalog records it as not found, so the status stops saying "Searching" while nothing searches, and the not-found schedule keeps trying
   */
  onGiveUp?: (t: FollowTarget, why: 'exhausted' | 'nothing-left', reason: string) => void;
}

/** background reads give way to a new title for at most this long (a title nobody can find must not hold them for the whole window) */
const WAITING_MS = 3 * 60_000;

const IMPORTED = /imported|downloadFolderImported|movieFileRenamed|episodeFileRenamed/i;
const t = (s?: string) => Date.parse(s ?? '') || 0;

/** the newest event for the item since `since` that decides what happens next */
export function decide(rows: HistoryRow[], since: number, now: number, settleMs: number, handledUpTo = 0): 'imported' | 'failed' | 'wait' {
  // `handledUpTo`: the failure a retry already answered (and everything before it) never triggers another one
  const recent = rows.filter((r) => t(r.date) >= since - 5_000 && t(r.date) > handledUpTo).sort((a, b) => t(b.date) - t(a.date));
  const top = recent[0];
  if (!top) return 'wait';
  if (IMPORTED.test(top.eventType ?? '')) return 'imported';
  // the arr may still re-grab by itself (redownload on): give it a moment before acting, so there is never a second copy
  if (top.eventType === 'downloadFailed') return now - t(top.date) >= settleMs ? 'failed' : 'wait';
  return 'wait';
}

interface Run {
  target: FollowTarget;
  startedAt: number;
  since: number;
  retries: number;
  retrying: boolean;
  stopped: boolean;
  /** the newest failure already answered with a retry */
  handledUpTo: number;
  /** the arr's history showed the app's grab (or anything after it) */
  landed?: boolean;
}

export class GrabFollower {
  private fetchImpl: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private runs = new Map<string, Run>();
  counters = { follows: 0, retries: 0, recovered: 0, exhausted: 0, imported: 0, expired: 0, errors: 0 };

  constructor(readonly cfg: FollowConfig, private d: FollowDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get enabled(): boolean {
    return this.cfg.enabled && this.cfg.maxRetries > 0;
  }

  /** a retry for this Preparing key is being searched right now (the status must not say "No copy found" meanwhile) */
  active(key: string): boolean {
    return !!this.runs.get(key)?.retrying;
  }

  /** follow this item (idempotent: a second call for the same key while it is followed only refreshes the target) */
  follow(target: FollowTarget, since = this.now()): Promise<void> | undefined {
    if (!this.enabled) return undefined;
    const cur = this.runs.get(target.key);
    if (cur && !cur.stopped) {
      cur.target = target;
      return undefined;
    }
    if (this.runs.size > 100) for (const [k, r] of this.runs) if (r.stopped) this.runs.delete(k);
    const run: Run = { target, startedAt: this.now(), since, retries: 0, retrying: false, stopped: false, handledUpTo: 0 };
    this.runs.set(target.key, run);
    this.counters.follows++;
    return this.loop(run).catch((err) => {
      this.counters.errors++;
      this.d.log?.('grab follow failed', { key: target.key, error: String(err).slice(0, 160) });
    }).finally(() => {
      run.stopped = true;
      run.retrying = false;
    });
  }

  /** the request was cancelled (or the title is Ready): stop following */
  stop(key: string): void {
    const r = this.runs.get(key);
    if (r) r.stopped = true;
  }

  /** stop every followed key the predicate matches (a cancel names the title, not the Preparing key) */
  stopMatching(match: (key: string) => boolean): number {
    let n = 0;
    for (const [k, r] of this.runs) if (!r.stopped && match(k)) { r.stopped = true; n++; }
    return n;
  }

  private async history(tg: FollowTarget): Promise<HistoryRow[]> {
    if (tg.kind === 'radarr') {
      const rows = await arrCall<HistoryRow[]>(this.fetchImpl, tg.e, 'GET', '/api/v3/history/movie', { movieId: tg.itemId }, undefined, 8_000);
      return Array.isArray(rows) ? rows : [];
    }
    const page = await arrCall<{ records?: HistoryRow[] }>(this.fetchImpl, tg.e, 'GET', '/api/v3/history', { episodeId: tg.itemId, page: 1, pageSize: 20, sortKey: 'date', sortDirection: 'descending' }, undefined, 8_000);
    return page?.records ?? [];
  }

  private audit(action: string, run: Run, ok: boolean, detail: Record<string, unknown>): void {
    this.d.audit?.add({ actor: 'grab-follow', actorName: 'Next-copy failover', action, target: run.target.label, ok, detail: { key: run.target.key, retries: run.retries, afterMs: this.now() - run.startedAt, ...detail } });
  }

  private giveUp(run: Run, why: 'exhausted' | 'nothing-left', reason: string): void {
    if (run.stopped) return; // cancelled meanwhile: nobody waits for it any more
    try { this.d.onGiveUp?.(run.target, why, reason); } catch { /* best effort */ }
  }

  private async loop(run: Run): Promise<void> {
    // a failure is final once Radarr logged it: nothing re-grabs on its own (autoRedownloadFailed off, the app owns film searches), so wait
    // only long enough for a same-second newer grab to show in the history
    const fastPoll = Math.min(this.cfg.fastPollMs ?? this.cfg.pollMs, this.cfg.pollMs);
    const settleMs = Math.min(500, fastPoll);
    let fastFrom = this.now();
    while (!run.stopped) {
      if (this.now() - run.startedAt > this.cfg.windowMs) {
        this.counters.expired++;
        return;
      }
      if (this.now() - run.startedAt < WAITING_MS) this.d.onWaiting?.();
      await this.sleep(this.now() - fastFrom < (this.cfg.fastForMs ?? 0) ? fastPoll : this.cfg.pollMs);
      if (run.stopped) return;
      let rows: HistoryRow[];
      try {
        rows = await this.history(run.target);
      } catch {
        continue; // the arr did not answer: look again next tick, nothing is decided on an error
      }
      if (run.stopped) return; // cancelled while the arr answered
      let what = decide(rows, run.since, this.now(), settleMs, run.handledUpTo);
      let notLanded = false;
      const expectAt = run.target.expectGrabAt;
      if (expectAt !== undefined && !run.landed && (this.cfg.landedMs ?? 0) > 0) {
        // any grab / outcome for the item after the last failure already answered (a copy the arr itself had on its way counts too)
        const floor = Math.max(run.since - 5_000, run.handledUpTo);
        if (rows.some((r) => t(r.date) > floor && /grabbed|downloadFailed|imported|FileRenamed/i.test(r.eventType ?? ''))) run.landed = true;
        else if (what === 'wait' && this.now() - expectAt >= this.cfg.landedMs!) {
          // our grab never reached the arr's history: its NZB could not be fetched (12 Dec 2026, Weathering with You: a Usenet-Crawler copy
          // answered 429, Radarr logged nothing a failover could see, and the title sat 3 min until a re-search)
          notLanded = true;
          what = 'failed';
          this.audit('grab.follow.not-landed', run, false, { waitedMs: this.now() - expectAt });
        }
      }
      if (what === 'wait') continue;
      if (what === 'imported') {
        this.counters.imported++;
        if (run.retries) {
          this.counters.recovered++;
          this.audit('grab.follow.recovered', run, true, {});
        }
        return;
      }
      // failed, and nothing newer was grabbed
      if (run.retries >= this.cfg.maxRetries) {
        this.counters.exhausted++;
        this.audit('grab.follow.exhausted', run, false, { reason: `${run.retries} other copies tried` });
        this.giveUp(run, 'exhausted', `${run.retries} other copies tried, each failed`);
        return;
      }
      const failed: HistoryRow | undefined = notLanded
        ? { eventType: 'grabFailed', sourceTitle: '(the grab never reached the arr)', data: { message: 'its NZB could not be fetched' } }
        : rows.filter((r) => r.eventType === 'downloadFailed').sort((a, b) => t(b.date) - t(a.date))[0];
      if (!notLanded) run.handledUpTo = Math.max(run.handledUpTo, t(failed?.date));
      // a retry that grabs is checked to have landed the same way; one the arr made by itself shows in its history anyway
      run.target = { ...run.target, expectGrabAt: undefined };
      run.landed = false;
      run.retries++;
      this.counters.retries++;
      run.retrying = true;
      let res: RetryResult;
      try {
        res = await this.d.retry(run.target, run.retries);
      } catch (err) {
        res = { grabbed: false, reason: `retry error: ${String(err).slice(0, 100)}` };
      } finally {
        run.retrying = false;
      }
      this.audit('grab.follow.retry', run, res.grabbed, { failed: failed?.sourceTitle?.slice(0, 140), why: failed?.data?.message?.slice(0, 160), grabbed: res.grabbed, reason: res.reason });
      if (!res.grabbed) {
        this.counters.exhausted++;
        this.giveUp(run, 'nothing-left', res.reason);
        return; // nothing usable left: the arr's own state ("no release") is now the truth
      }
      fastFrom = this.now(); // the new copy gets the same quick watch
      if ((this.cfg.landedMs ?? 0) > 0) run.target = { ...run.target, expectGrabAt: this.now() };
    }
  }
}
