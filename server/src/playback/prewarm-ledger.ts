// Server-wide pre-warm bookkeeping that survives restarts: dedupe (48 h, same window as the Maintainerr eviction rule)
// and a global daily budget, persisted as a small JSON file in the cache dir.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PREWARM_TTL_MS } from '../../../shared/prewarm';

interface State {
  day: string;
  count: number;
  seen: Record<string, number>;
}

export class PrewarmLedger {
  private st: State;
  private file: string;
  constructor(cacheDir: string, private budget: number, private now: () => number = Date.now) {
    this.file = join(cacheDir, 'prewarm-ledger.json');
    try {
      this.st = JSON.parse(readFileSync(this.file, 'utf8')) as State;
    } catch {
      this.st = { day: '', count: 0, seen: {} };
    }
  }
  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }
  /** 'ok' reserves a slot (call `release` if the send fails). */
  claim(key: string): 'ok' | 'duplicate' | 'over-budget' {
    const t = this.now();
    for (const [k, at] of Object.entries(this.st.seen)) if (t - at >= PREWARM_TTL_MS) delete this.st.seen[k];
    if (this.st.seen[key] !== undefined) return 'duplicate';
    if (this.st.day !== this.today()) this.st = { ...this.st, day: this.today(), count: 0 };
    if (this.st.count >= this.budget) return 'over-budget';
    this.st.count++;
    this.st.seen[key] = t;
    this.save();
    return 'ok';
  }
  has(key: string): boolean {
    const at = this.st.seen[key];
    return at !== undefined && this.now() - at < PREWARM_TTL_MS;
  }
  /** the live (not expired) pre-warm claims of one title: its key itself, or `<key>:<episode / season>` */
  keysFor(titleId: string): string[] {
    const t = this.now();
    return Object.entries(this.st.seen).filter(([k, at]) => t - at < PREWARM_TTL_MS && (k === titleId || k.startsWith(`${titleId}:`))).map(([k]) => k);
  }
  /** forget a claim without giving its budget slot back (the fetch did happen) */
  drop(key: string): void {
    if (this.st.seen[key] === undefined) return;
    delete this.st.seen[key];
    this.save();
  }
  release(key: string): void {
    if (this.st.seen[key] === undefined) return;
    delete this.st.seen[key];
    this.st.count = Math.max(0, this.st.count - 1);
    this.save();
  }
  get usedToday(): number {
    return this.st.day === this.today() ? this.st.count : 0;
  }
  private save() {
    try {
      writeFileSync(this.file, JSON.stringify(this.st));
    } catch {
      /* best effort */
    }
  }
}
