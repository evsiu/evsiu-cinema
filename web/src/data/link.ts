// Client-link estimate (R_client) without a speed test on every app start.
// Passive: Resource Timing of real traffic (artwork bursts, HLS segments, subtitle/trickplay files). Concurrent
// transfers are pooled (bytes of a burst ÷ the burst's wall time), because one 40 KB poster says little about a link.
// Active: a small probe (≤ 1 s, ≤ 4 MB) only when a big file is about to play and nothing passive is known.
import { ThroughputEstimator } from '../../../shared/quality/smartstart';

const FRESH_MS = 10 * 60_000;
/** how long a measured line counts: a slow one is not measured again before every film */
const LINE_FAST_MS = 30 * 60_000;
const LINE_SLOW_MS = 2 * 60 * 60_000;

class LinkSampler {
  private est = new ThroughputEstimator(0.3, 512 * 1024, 80);
  private at = 0;
  private started = false;

  start(): void {
    if (this.started || typeof PerformanceObserver === 'undefined') return;
    this.started = true;
    try {
      new PerformanceObserver((list) => this.ingest(list.getEntries() as PerformanceResourceTiming[])).observe({ type: 'resource', buffered: true });
    } catch {
      /* old engines: probe only */
    }
  }

  /** Pool entries that overlap in time into bursts and add each burst as one sample. */
  ingest(entries: Pick<PerformanceResourceTiming, 'startTime' | 'responseEnd' | 'transferSize' | 'encodedBodySize' | 'name'>[]): void {
    const xs = entries
      .filter((e) => (e.transferSize || e.encodedBodySize) > 0 && e.responseEnd > e.startTime && !/\/api\/(probe|warm|status|playback)/.test(e.name))
      .sort((a, b) => a.startTime - b.startTime);
    let i = 0;
    while (i < xs.length) {
      let start = xs[i].startTime;
      let end = xs[i].responseEnd;
      let bytes = xs[i].transferSize || xs[i].encodedBodySize;
      let j = i + 1;
      while (j < xs.length && xs[j].startTime <= end) {
        end = Math.max(end, xs[j].responseEnd);
        bytes += xs[j].transferSize || xs[j].encodedBodySize;
        j++;
      }
      start = Math.min(start, xs[i].startTime);
      const before = this.est.count;
      this.est.add(bytes, end - start);
      if (this.est.count > before) this.at = Date.now();
      i = j;
    }
  }

  /** Recent passive estimate (Mbps) or null. */
  get mbps(): number | null {
    return Date.now() - this.at < FRESH_MS ? this.est.mbps : null;
  }

  private line: { mbps: number; at: number } | null = null;
  /** The line as a real transfer measured it, never a guess from artwork (files out of the cache look like a very fast line). */
  get lineMbps(): number | null {
    if (!this.line) return null;
    return Date.now() - this.line.at < (this.line.mbps < 40 ? LINE_SLOW_MS : LINE_FAST_MS) ? this.line.mbps : null;
  }

  /** Small active probe: ≤ 1 s / ≤ 4 MB. */
  async probe(url: string, headers: Record<string, string>): Promise<number | null> {
    try {
      const t0 = performance.now();
      const res = await fetch(url, { cache: 'no-store', headers });
      if (!res.ok) return null;
      let bytes = 0;
      const reader = res.body?.getReader();
      if (reader)
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.length;
        }
      const ms = performance.now() - t0;
      // an active probe is the ground truth: it replaces whatever small passive samples (posters) guessed
      this.est.reset();
      this.est.add(bytes, ms);
      this.at = Date.now();
      if (bytes >= 256 * 1024) this.line = { mbps: (bytes * 8) / 1000 / Math.max(1, ms), at: this.at };
      return this.est.mbps;
    } catch {
      return null;
    }
  }
}

export const linkSampler = new LinkSampler();
