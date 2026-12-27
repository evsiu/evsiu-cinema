// Client-link estimate (R_client) without a speed test on every app start.
// Passive: Resource Timing of real traffic (artwork bursts, HLS segments, subtitle/trickplay files). Concurrent
// transfers are pooled (bytes of a burst ÷ the burst's wall time), because one 40 KB poster says little about a link.
// Active: a small probe (≤ 1 s, ≤ 4 MB) only when a big file is about to play and nothing passive is known.
import { ThroughputEstimator } from '../../../shared/quality/smartstart';

/** a line under this needs seconds for a big picture */
const SLOW_MBPS = 15;
const FRESH_MS = 10 * 60_000;
const PROBE_READ_MS = 1000;
/** less than this says nothing about a link */
const PROBE_MIN_BYTES = 32 * 1024;
/** ...and this much is enough to choose the picture for a play away from home */
const LINE_MIN_BYTES = 256 * 1024;
const PASSIVE_MIN_BYTES = 512 * 1024;
/** how long a measured line counts: a slow one is not measured again before every film */
const LINE_FAST_MS = 30 * 60_000;
const LINE_SLOW_MS = 2 * 60 * 60_000;

/** a line measured this recently is not measured again before a play */
const LINE_JUST_MS = 2 * 60_000;

class LinkSampler {
  private est = new ThroughputEstimator(0.3, PASSIVE_MIN_BYTES, 80);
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

  /** the last files that came over the line one by one say it carries less than this (known from the app's own code on, long before `mbps`) */
  get slow(): boolean {
    const t = Date.now();
    if (t - this.slowAt > 2000) {
      this.slowAt = t;
      this.wasSlow = this.readSlow();
    }
    return this.wasSlow;
  }
  private slowAt = 0;
  private wasSlow = false;
  private readSlow(): boolean {
    if (typeof performance === 'undefined' || !performance.getEntriesByType) return false;
    const xs = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => e.transferSize > 30_000 && e.responseEnd > e.responseStart).slice(-6);
    if (!xs.length) return false;
    // together, not one by one: files that share the line each look slow
    const ms = Math.max(...xs.map((e) => e.responseEnd)) - Math.min(...xs.map((e) => e.responseStart));
    const busy = Math.min(ms, xs.reduce((n, e) => n + e.responseEnd - e.responseStart, 0));
    return (xs.reduce((n, e) => n + e.transferSize, 0) * 8) / busy / 1000 < SLOW_MBPS;
  }

  /** Recent passive estimate (Mbps) or null. */
  get mbps(): number | null {
    return Date.now() - this.at < FRESH_MS ? this.est.mbps : null;
  }

  private probing: AbortController | null = null;
  private line: { mbps: number; at: number } | null = null;
  /** The line as a real transfer measured it, never a guess from artwork (files out of the cache look like a very fast line). */
  get lineMbps(): number | null {
    if (!this.line) return null;
    return Date.now() - this.line.at < (this.line.mbps < 40 ? LINE_SLOW_MS : LINE_FAST_MS) ? this.line.mbps : null;
  }

  /** The line as measured moments ago: recent enough to lower a picture on (an old one may be another network). */
  get justMeasured(): number | null {
    return this.line && Date.now() - this.line.at < LINE_JUST_MS ? this.line.mbps : null;
  }
  /** a play from a title page opened now needs no measurement of its own */
  get lineIsRecent(): boolean {
    return !!this.line && Date.now() - this.line.at < FRESH_MS;
  }

  /**
   * Small active probe: ≤ 1 s of reading / ≤ 4 MB. The server stops SENDING after a second, but what the network had queued by then kept
   * coming for 2-5 s on a phone away from home, with the film waiting (23 Dec), so the reading stops after a second too.
   */
  async probe(url: string, headers: Record<string, string>): Promise<number | null> {
    // one at a time: the title page's, still running when Play is pressed, would take half the line from the player's
    this.probing?.abort();
    const stop = (this.probing = new AbortController());
    // nothing at all in 3 s: no answer, never a hung start
    let timer = setTimeout(() => stop.abort(), 3000);
    let bytes = 0;
    let t0 = performance.now();
    let last = t0;
    try {
      const res = await fetch(url, { cache: 'no-store', headers, signal: stop.signal });
      if (!res.ok) return null;
      const reader = res.body?.getReader();
      if (reader) {
        clearTimeout(timer);
        t0 = last = performance.now();
        timer = setTimeout(() => stop.abort(), PROBE_READ_MS);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.length;
          last = performance.now();
        }
      }
    } catch {
      /* cut off after its second (or the network failed): what arrived until then is the measurement */
    } finally {
      clearTimeout(timer);
    }
    if (this.probing !== stop) return null;
    this.probing = null;
    if (bytes < PROBE_MIN_BYTES) return null;
    // an active probe is the ground truth: it replaces whatever small passive samples (posters) guessed
    const mbps = (bytes * 8) / (Math.max(last - t0, 80) / 1000) / 1e6;
    this.est.seed(mbps);
    this.at = Date.now();
    if (bytes >= LINE_MIN_BYTES) this.line = { mbps, at: this.at };
    return this.est.mbps;
  }
}

export const linkSampler = new LinkSampler();
