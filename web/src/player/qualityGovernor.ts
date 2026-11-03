// Adaptive quality for live channels, on top of hls.js's own bandwidth ABR. ABR reacts to download speed, but a TV that stutters
// because it cannot decode a high rendition downloads fine and never steps down. This watches what the viewer actually gets
// (rebuffering) and caps the allowed rendition: two stalls within 45 s step it down one level; after a long clean stretch it tries one level
// up again, and if that stalls quickly the cap goes back and stays for ten minutes (no flapping). Pure, time is passed in.
export interface GovernorOptions { stallsToStep: number; stallWindowMs: number; upAfterMs: number; revertWindowMs: number; blockUpMs: number }
export const DEFAULT_GOVERNOR: GovernorOptions = { stallsToStep: 2, stallWindowMs: 45_000, upAfterMs: 90_000, revertWindowMs: 60_000, blockUpMs: 10 * 60_000 };

export interface CapChange { dir: 'down' | 'up'; /** new cap (level index); -1 = no cap */ cap: number; /** the level to switch to now */ level: number }

export class QualityGovernor {
  /** the highest rendition ABR may use; -1 = unrestricted */
  cap = -1;
  private stalls: number[] = [];
  private changedAt = 0;
  private lastStall = 0;
  private upBlockedUntil = 0;
  private lastUpAt = -Infinity;
  constructor(private readonly opts: GovernorOptions = DEFAULT_GOVERNOR) {}

  /** a rebuffer the viewer felt. `current` = the level now playing (index, ascending quality), `levels` = how many renditions exist */
  stall(now: number, current: number, levels: number): CapChange | null {
    this.lastStall = now;
    this.stalls = this.stalls.filter((t) => now - t < this.opts.stallWindowMs);
    this.stalls.push(now);
    if (levels < 2) return null;
    const quickAfterUp = now - this.lastUpAt < this.opts.revertWindowMs;
    if (!quickAfterUp && this.stalls.length < this.opts.stallsToStep) return null;
    const top = this.cap < 0 ? Math.max(0, current) : Math.min(this.cap, Math.max(0, current));
    if (top <= 0) return null; // already on the lowest rendition: nothing left to give up
    this.stalls = [];
    this.cap = top - 1;
    this.changedAt = now;
    if (quickAfterUp) this.upBlockedUntil = now + this.opts.blockUpMs; // the higher level did not hold: stay put for a while
    return { dir: 'down', cap: this.cap, level: this.cap };
  }

  /** called regularly while the picture plays smoothly */
  healthy(now: number, levels: number): CapChange | null {
    if (this.cap < 0 || levels < 2) return null;
    if (now < this.upBlockedUntil || now - this.changedAt < this.opts.upAfterMs || now - this.lastStall < this.opts.upAfterMs) return null;
    const next = this.cap + 1;
    this.changedAt = now;
    this.lastUpAt = now;
    this.cap = next >= levels - 1 ? -1 : next;
    return { dir: 'up', cap: this.cap, level: Math.min(next, levels - 1) };
  }
}

/** "720p" for a level, or null when the manifest carries no height */
export function levelLabel(l: { height?: number; width?: number } | undefined): string | null {
  return l?.height ? `${l.height}p` : null;
}
