// Scroll-velocity gate (pure; the DOM side is art/scrollWatch.ts). "Fast" means the page moves more than FAST_VIEWPORTS_PER_S
// viewports a second: a D-pad row step (one card row in ~300 ms ≈ 1 viewport/s) is never fast, a held key or a swipe fling is.
// The gate opens again once the speed has stayed under the limit for SETTLE_MS (or the scroll events simply stop).

export const FAST_VIEWPORTS_PER_S = 1.6;
export const SETTLE_MS = 80;

export class ScrollGate {
  private last = new Map<string, { pos: number; t: number }>();
  private lastT = 0;
  private slowSince = 0;
  /** speed in viewports per second (smoothed) */
  speed = 0;
  fast = false;
  /** +1 scrolling toward the end (down / right), -1 back, 0 unknown */
  dirY = 0;
  dirX = 0;

  /**
   * One sample from a scroll event: `axis` 'y' | 'x', the new scroll offset and the viewport size on that axis, `t` in ms, `key`
   * which scroller (the page and every rail have their own offsets). Returns true when `fast` changed.
   */
  sample(axis: 'x' | 'y', pos: number, viewport: number, t: number, key = ''): boolean {
    const k = axis + key;
    const prev = this.last.get(k);
    this.last.set(k, { pos, t });
    if (this.last.size > 64) this.last.delete(this.last.keys().next().value as string);
    this.lastT = t;
    if (!prev || viewport <= 0) return false;
    const dt = Math.max(1, t - prev.t);
    const d = pos - prev.pos;
    if (d === 0) return false; // the other axis moved
    {
      if (axis === 'y') this.dirY = d > 0 ? 1 : -1;
      else this.dirX = d > 0 ? 1 : -1;
    }
    const inst = (Math.abs(d) / viewport) * (1000 / dt);
    // a short low-pass: one event can be a coalesced burst
    this.speed = this.speed * 0.5 + inst * 0.5;
    const was = this.fast;
    if (this.speed > FAST_VIEWPORTS_PER_S) {
      this.fast = true;
      this.slowSince = 0;
    } else if (this.fast) {
      if (!this.slowSince) this.slowSince = t;
      if (t - this.slowSince >= SETTLE_MS) this.fast = false;
    }
    return was !== this.fast;
  }

  /** no scroll event for SETTLE_MS: the page has stopped */
  idle(t: number): boolean {
    if (!this.fast || t - this.lastT < SETTLE_MS) return false;
    this.fast = false;
    this.speed = 0;
    this.slowSince = 0;
    return true;
  }
}
