// Bounded "decoded pictures kept" list for low-RAM TVs (pure). touch() marks a picture as just seen; when more than `max` are held
// the least recently seen are returned for the caller to give back (src removed, the browser frees the bitmap).

export class DecodedLru<K> {
  private m = new Map<K, () => void>();
  constructor(public max: number) {}
  get size(): number {
    return this.m.size;
  }
  has(k: K): boolean {
    return this.m.has(k);
  }
  /** register or refresh `k`; `drop` gives its bitmap back. Returns the keys evicted (already dropped). */
  touch(k: K, drop?: () => void, keep?: (k: K) => boolean): K[] {
    const prev = this.m.get(k);
    this.m.delete(k);
    this.m.set(k, drop ?? prev ?? (() => {}));
    const out: K[] = [];
    if (this.m.size <= this.max) return out;
    for (const [key, d] of this.m) {
      if (this.m.size <= this.max) break;
      if (key === k) continue;
      if (keep?.(key)) continue; // still on screen / right next to it: it stays (it is refreshed below)
      this.m.delete(key);
      d();
      out.push(key);
    }
    return out;
  }
  delete(k: K): void {
    this.m.delete(k);
  }
}
