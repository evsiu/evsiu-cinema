// Pre-warming: request On-demand titles in the background (Play-now lane only) so they're ready by the time Play is
// pressed. Usenet grabs via NzbDav cost nothing until played; unplayed pre-warms are evicted after 48 h (Maintainerr).
// Dedupe per title/episode within the TTL and rate-limit with a token bucket so browsing can't flood Seerr.

export type PrewarmReason = 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching';
export type PrewarmResult = 'sent' | 'duplicate' | 'rate-limited' | 'disabled' | 'over-budget' | 'skipped';

export interface PrewarmOptions {
  /** burst size and refill (tokens per minute) */
  burst?: number;
  perMinute?: number;
  /** dedupe window; matches the 48 h eviction rule */
  ttlMs?: number;
  now?: () => number;
  enabled?: () => boolean;
}

export const PREWARM_TTL_MS = 48 * 3600_000;
/** Play must be focused this long before we treat it as intent. */
export const PLAY_FOCUS_DWELL_MS = 600;

export class Prewarmer {
  private seen = new Map<string, number>();
  private tokens: number;
  private last: number;
  private readonly burst: number;
  private readonly perMinute: number;
  private readonly ttl: number;
  private readonly now: () => number;
  private readonly enabled: () => boolean;
  readonly log: { key: string; reason: PrewarmReason; result: PrewarmResult; at: number }[] = [];
  get seenCount(): number {
    return this.seen.size;
  }

  constructor(private send: (titleId: string, opts: { episodeId?: string; season?: number; reason: PrewarmReason }) => Promise<unknown> | void, o: PrewarmOptions = {}) {
    this.burst = o.burst ?? 4;
    this.perMinute = o.perMinute ?? 6;
    this.ttl = o.ttlMs ?? PREWARM_TTL_MS;
    this.now = o.now ?? (() => Date.now());
    this.enabled = o.enabled ?? (() => true);
    this.tokens = this.burst;
    this.last = this.now();
  }

  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 60_000) * this.perMinute);
    this.last = t;
  }

  request(titleId: string, reason: PrewarmReason, opts: { episodeId?: string; season?: number } = {}): PrewarmResult {
    const key = `${titleId}${opts.season !== undefined ? `:s${opts.season}` : ''}${opts.episodeId ? `:${opts.episodeId}` : ''}`;
    let result: PrewarmResult;
    if (!this.enabled()) result = 'disabled';
    else {
      const t = this.now();
      const prev = this.seen.get(key);
      if (prev !== undefined && t - prev < this.ttl) result = 'duplicate';
      else {
        this.refill();
        if (this.tokens < 1) result = 'rate-limited';
        else {
          this.tokens -= 1;
          this.seen.set(key, t);
          result = 'sent';
          void Promise.resolve(this.send(titleId, { ...opts, reason })).catch(() => this.seen.delete(key));
        }
      }
    }
    this.log.push({ key, reason, result, at: this.now() });
    // bounded memory: keep the last 200 log lines and drop expired dedupe keys
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
    if (this.seen.size > 500) {
      const t = this.now();
      for (const [k, at] of this.seen) if (t - at >= this.ttl) this.seen.delete(k);
    }
    return result;
  }
}
