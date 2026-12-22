import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { binPackets, maxDeficitMb, minHeadStart, planSeries, planStart, simulatePipeline, syntheticTrace, ThroughputEstimator } from '../../shared/quality/smartstart';

const per = (trace: number[]) => ({ bins: trace, binSec: 1, avgMbps: trace.reduce((a, b) => a + b, 0) / trace.length, durationSec: trace.length });
/** smallest wait (s, 0.25 resolution) that avoids a stall in the simulator — the ground truth the planner must match */
function trueMinWait(trace: number[], r: number, rClient?: number, clientBufferMb?: number): number {
  const ok = (w: number) => simulatePipeline({ trace, wait: w, rIngest: r, rClient, clientBufferMb }).minBufferMb >= -1e-3;
  if (ok(0)) return 0;
  let lo = 0;
  let hi = 1;
  while (!ok(hi)) hi *= 2;
  while (hi - lo > 0.25) {
    const m = (lo + hi) / 2;
    if (ok(m)) hi = m;
    else lo = m;
  }
  return hi;
}

describe('smart start decisions (VBR-aware)', () => {
  it('regression: 4K WEB-DL (18 Mbps avg, VBR) on the evening line (22 Mbps) plays at full quality after a short head start — no transcode', () => {
    const trace = syntheticTrace(18, 2 * 3600, 7);
    const d = planStart({ rIngest: 22, rClient: 400, ...per(trace) });
    expect(d.mode).not.toBe('choice');
    expect(d.waitSec).toBeLessThan(300);
    // the old 1.6×-peak rule demanded (18·7200·(28.8−22))/(22·28.8)+10 ≈ 1,400 s and recommended a transcode
    expect(d.waitSec).toBeLessThan(1400 / 4);
  });
  it('regression: 65 Mbps remux behind the TV’s 94 Mbps Ethernet port starts at once or after seconds, never as a transcode', () => {
    // UHD Blu-ray remux VBR: busy scenes ~100–107 Mbps for up to a minute, long quieter stretches
    const trace = syntheticTrace(65, 2 * 3600, 11, 0.4);
    expect(Math.max(...trace)).toBeGreaterThan(94); // it does exceed the port at times
    const d = planStart({ rClient: 300, capMbps: 94, ...per(trace) });
    expect(d.bottleneck).toBe('client');
    expect(d.mode).not.toBe('choice');
    expect(d.headBytes).toBeLessThanOrEqual(120e6);
    // the old rule: P = 1.6·65 = 104 > 94 → (65·7200·10)/(94·104)+10 ≈ 489 s → "Play now at lower quality" (a transcode)
  });
  it('a remux whose busy scenes stay above the port for minutes is offered as a choice, never transcoded automatically', () => {
    const trace = [...Array(600).fill(60), ...Array(240).fill(125), ...Array(600).fill(60)];
    const d = planStart({ rClient: 300, capMbps: 94, ...per(trace) });
    expect(d.mode).toBe('choice');
    expect(d.reason).toMatch(/can only hold about 120 MB/);
  });
  it('the cap is only a smart-start input (never a transcode trigger)', () => {
    const d = planStart({ rClient: 400, capMbps: 94, bins: [40, 40], binSec: 30, avgMbps: 40, durationSec: 60 });
    expect(d).toMatchObject({ mode: 'now', R: 94 });
  });
  it('a local file (no ingest) on a fast client starts now', () => {
    expect(planStart({ bins: [], binSec: 2, avgMbps: 60, durationSec: 7200 }).mode).toBe('now');
  });
  it('remux over Usenet on a slow evening (22 Mbps ingest) → a real choice: long wait or lower quality', () => {
    const d = planStart({ rIngest: 22, ...per(syntheticTrace(58, 7200, 3)) });
    expect(d.mode).toBe('choice');
    expect(d.reason).toMatch(/Usenet runs at 22 Mbps/);
    expect(d.fallbackMbps).toBeCloseTo(15.4);
  });
  it('a head start bigger than the server cache becomes a choice', () => {
    const d = planStart({ rIngest: 20, bins: [], binSec: 2, avgMbps: 40, durationSec: 7200, serverCacheBytes: 2e9, maxWaitSec: Infinity });
    expect(d.headBytes).toBeGreaterThan(2e9);
    expect(d.mode).toBe('choice');
  });
  it('unprobed time uses the average with a 10 % margin', () => {
    expect(planSeries({ bins: [30], binSec: 10, avgMbps: 20, durationSec: 30 })).toEqual([30, 22, 22]);
  });
  it('minHeadStart is exact on a step trace', () => {
    // 60 s at 40 Mbps then quiet, R = 20: deficit peaks at 60 s → 60·40/20 − 60 = 60 s
    expect(minHeadStart(20, [...Array(60).fill(40), ...Array(60).fill(5)], 1)).toBeCloseTo(60);
  });
  it('ffprobe packets → Mbps bins', () => {
    const pk = [{ t: 0.1, bytes: 1_250_000 }, { t: 1.5, bytes: 2_500_000 }, { t: 2.2, bytes: 625_000 }];
    expect(binPackets(pk, 0, 2, 4)).toEqual([15, 2.5]);
  });
});

describe('property: no underrun, bounded over-buffering', () => {
  const traceArb = fc.record({
    avg: fc.double({ min: 3, max: 70, noNaN: true }),
    len: fc.integer({ min: 60, max: 900 }),
    seed: fc.integer({ min: 1, max: 1e6 }),
    spread: fc.double({ min: 0, max: 1.2, noNaN: true }),
  });
  it('VBR traces, ingest-limited: the planned wait never stalls and is at most the true minimum + safety + 1 s', () => {
    fc.assert(
      fc.property(traceArb, fc.double({ min: 2, max: 200, noNaN: true }), ({ avg, len, seed, spread }, R) => {
        const trace = syntheticTrace(avg, len, seed, spread);
        const d = planStart({ rIngest: R, ...per(trace), maxWaitSec: Infinity });
        const sim = simulatePipeline({ trace, wait: d.waitSec, rIngest: R, rClient: 1000, clientBufferMb: 60 * 8 });
        if (sim.minBufferMb < -1e-3) return false;
        return d.waitSec <= trueMinWait(trace, R) + 10 + 1;
      }),
      { numRuns: 250 },
    );
  });
  it('varying ingest rate that never drops below the planned R: still no stall', () => {
    fc.assert(
      fc.property(traceArb, fc.double({ min: 3, max: 120, noNaN: true }), fc.array(fc.double({ min: 1, max: 3, noNaN: true }), { minLength: 5, maxLength: 40 }), ({ avg, len, seed, spread }, R, ups) => {
        const trace = syntheticTrace(avg, len, seed, spread);
        const d = planStart({ rIngest: R, ...per(trace), maxWaitSec: Infinity });
        const rAt = (t: number) => R * ups[Math.floor(t / 20) % ups.length];
        return simulatePipeline({ trace, wait: d.waitSec, rIngest: rAt, rClient: 1000, clientBufferMb: 480 }).minBufferMb >= -1e-3;
      }),
      { numRuns: 200 },
    );
  });
  it('client-limited with a finite client buffer: either a stall-free wait that fits the buffer, or an honest choice', () => {
    fc.assert(
      fc.property(traceArb, fc.double({ min: 5, max: 150, noNaN: true }), ({ avg, len, seed, spread }, rc) => {
        const trace = syntheticTrace(avg, len, seed, spread);
        const bufMb = 120 * 8;
        const d = planStart({ rClient: rc, ...per(trace), clientBufferBytes: 120e6, maxWaitSec: Infinity });
        if (d.mode === 'choice') return d.headBytes * 1.03 > 120e6 || maxDeficitMb(rc, trace, 1) * 1.03 > bufMb;
        return simulatePipeline({ trace, wait: d.waitSec, rIngest: 10_000, rClient: rc, clientBufferMb: bufMb }).minBufferMb >= -1e-3;
      }),
      { numRuns: 200 },
    );
  });
  it('a full buffer keeps filling while it plays: a worst stretch that just fits does not stall (found by the test above, 22 Dec 2026)', () => {
    const trace = syntheticTrace(54.44286828004685, 724, 265954, 1.1999999999999147);
    const rc = 111.84866019642527;
    const d = planStart({ rClient: rc, ...per(trace), clientBufferBytes: 120e6, maxWaitSec: Infinity });
    expect(d.mode).toBe('now');
    expect(maxDeficitMb(rc, trace, 1)).toBeCloseTo(960 / 1.03, 6); // right at the most this buffer may be asked to hold
    expect(simulatePipeline({ trace, wait: 0, rIngest: 10_000, rClient: rc, clientBufferMb: 960 }).minBufferMb).toBeGreaterThan(0);
  });
  it('control: the old shorthand (D−t)(1−R/B)+10 stalls on a constant-bitrate film', () => {
    const R = 22, B = 50, D = 3600;
    const trace = Array(D).fill(B);
    expect(simulatePipeline({ trace, wait: D * (1 - R / B) + 10, rIngest: R }).minBufferMb).toBeLessThan(0);
    expect(simulatePipeline({ trace, wait: planStart({ rIngest: R, ...per(trace), maxWaitSec: Infinity }).waitSec, rIngest: R }).minBufferMb).toBeGreaterThanOrEqual(0);
  });
});

describe('throughput estimator', () => {
  it('EWMA over transfers ≥ 256 KB; partial (aborted) transfers count; reset per play', () => {
    const e = new ThroughputEstimator(0.5);
    e.add(100_000, 10); // too small to measure
    expect(e.mbps).toBeNull();
    e.add(12_500_000, 1000); // 100 Mbps
    e.add(2_500_000, 1000); // 20 Mbps (e.g. a range aborted by a seek)
    expect(e.mbps).toBe(60);
    expect(e.count).toBe(2);
    e.reset();
    expect(e.mbps).toBeNull();
  });
  it('a transfer faster than the clock (0–9 ms) still counts, as a conservative lower bound', () => {
    const e = new ThroughputEstimator(0.5);
    e.add(2_000_000, 0); // 2 MB in "0 ms" → clamped to 10 ms → 1600 Mbps lower bound
    expect(e.count).toBe(1);
    expect(e.mbps).toBe(1600);
  });
});
