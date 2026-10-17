// Round 8 — simulations: the cold-start Cues read, the head store's fill order, the pressure simulation of the
// 96 GB host, and the estimates model.
import { describe, expect, it } from 'vitest';
import { CLASSES, LINES, fillTime, runCell } from '../../shared/sim/startpath';
import { SCENARIOS, simulateMemory } from '../../shared/sim/memory';
import { capacity, libraryScale, requestToPlayable } from '../../shared/sim/estimates';

const cls = (id: string) => CLASSES.find((c) => c.id === id)!;

describe('start path: the Cues read at /api/play (round 8)', () => {
  it('cold 1080p WEB-DL on the median line: ≥ 200 ms faster at p50, never slower anywhere by more than noise', () => {
    const before = runCell({ cls: cls('webdl1080'), state: 'cold', line: LINES[0], conns: 20, runs: 60, full: false, tailWarm: false });
    const after = runCell({ cls: cls('webdl1080'), state: 'cold', line: LINES[0], conns: 20, runs: 60, full: false, tailWarm: true });
    expect(before.ttffP50 - after.ttffP50).toBeGreaterThan(200);
    expect(after.parts.tail).toBeLessThan(before.parts.tail / 3);
    for (const line of LINES)
      for (const c of CLASSES) {
        const a = runCell({ cls: c, state: 'cold', line, conns: 20, runs: 40, full: false, tailWarm: false });
        const b = runCell({ cls: c, state: 'cold', line, conns: 20, runs: 40, full: false, tailWarm: true });
        expect(b.ttffP50).toBeLessThanOrEqual(a.ttffP50 * 1.03);
      }
  });
  it('warm states are unaffected (the tail is local)', () => {
    const a = runCell({ cls: cls('remux4k'), state: 'ram', line: LINES[0], conns: 20, runs: 20, full: false, tailWarm: false });
    const b = runCell({ cls: cls('remux4k'), state: 'ram', line: LINES[0], conns: 20, runs: 20, full: false, tailWarm: true });
    expect(b.ttffP50).toBe(a.ttffP50);
  });
  it('evicted head-store files (pages dropped under pressure) start within ~10 % of RAM-warm and faster than rclone NVMe', () => {
    const ram = runCell({ cls: cls('imax4k'), state: 'ram', line: LINES[0], conns: 20, runs: 30, full: false });
    const ev = runCell({ cls: cls('imax4k'), state: 'evicted', line: LINES[0], conns: 20, runs: 30, full: false });
    const nv = runCell({ cls: cls('imax4k'), state: 'nvme', line: LINES[0], conns: 20, runs: 30, full: false });
    expect(ev.ttffP95).toBeLessThan(ram.ttffP95 * 1.1);
    expect(ev.ttffP95).toBeLessThan(nv.ttffP95);
  });
  it('head store fill: parallel head + tail is never slower to "ready" than tail-then-head', () => {
    for (const line of LINES)
      for (const c of CLASSES) {
        const s = fillTime({ cls: c, line, parallel: false, seed: 3 });
        const p = fillTime({ cls: c, line, parallel: true, seed: 3 });
        expect(p.readySec).toBeLessThanOrEqual(s.readySec + 1e-6);
      }
    // with a per-reader connection cap (one reader can't fill the pool) parallel is clearly faster
    const s = fillTime({ cls: cls('webdl1080'), line: LINES[0], parallel: false, seed: 3, usenet: { perStream: 4 } });
    const p = fillTime({ cls: cls('webdl1080'), line: LINES[0], parallel: true, seed: 3, usenet: { perStream: 4 } });
    expect(p.readySec).toBeLessThan(s.readySec * 0.9);
  });
});

describe('pressure simulation of the 96 GB host', () => {
  const runs = SCENARIOS.map((sc) => ({ sc, r: { tmpfs: simulateMemory(sc, 'tmpfs'), pagecache: simulateMemory(sc, 'pagecache'), controlled: simulateMemory(sc, 'controlled') } }));
  it('page-cache head store (with or without the controller): no OOM kill in any scenario', () => {
    for (const { r } of runs) {
      expect(r.controlled.ooms).toBe(0);
      expect(r.pagecache.ooms).toBe(0);
    }
  });
  it('the round-5 tmpfs head store OOM-kills something when everything happens at once', () => {
    expect(runs.find((x) => x.sc.id === 'all')!.r.tmpfs.ooms).toBeGreaterThan(0);
  });
  it('the controller yields within 10 s of any event, and never lets host MemAvailable under the floor', () => {
    for (const { sc, r } of runs) {
      if (sc.id === 'idle') continue;
      expect(r.controlled.yieldSec).not.toBeNull();
      expect(r.controlled.yieldSec!).toBeLessThanOrEqual(10);
      expect(r.controlled.secBelowFloor).toBe(0);
    }
  });
  it('the controller makes the kernel reclaim less than the uncontrolled page cache and keeps PSI lower (stepped hook)', () => {
    for (const { r } of runs) expect(r.controlled.churnGB).toBeLessThan(r.pagecache.churnGB);
    const s = runs.find((x) => x.sc.id === 'ai-hook-stepped')!.r;
    expect(s.controlled.peakPsi10).toBeLessThan(0.5);
    // the one-write hook throttles the LXC whatever the policy → the stepped hook is the recommendation
    expect(runs.find((x) => x.sc.id === 'ai-hook')!.r.controlled.peakPsi10).toBeGreaterThan(5);
  });
  it('bursts into idle RAM: on an idle evening the store keeps ≥ 15 GB of heads warm on average', () => {
    expect(runs.find((x) => x.sc.id === 'idle')!.r.controlled.avgWarmGB).toBeGreaterThan(15);
  });
});

describe('estimates model', () => {
  it('request → playable: Usenet faster than any torrent; small swarms slowest; p95 ≥ p50', () => {
    const r = requestToPlayable();
    const u = r.find((x) => x.path === 'usenet')!;
    for (const x of r) expect(x.p95Sec).toBeGreaterThanOrEqual(x.p50Sec);
    for (const x of r.filter((y) => y.path !== 'usenet')) expect(x.p50Sec).toBeGreaterThan(u.p50Sec);
    const small = r.find((x) => x.path === 'torrent-small')!;
    const big = r.find((x) => x.path === 'torrent-large')!;
    expect(small.p50Sec).toBeGreaterThan(big.p50Sec);
  });
  it('capacity: remote = 2 × 8 Mbps on the 18 Mbps upload; LAN streams bounded by line / connections', () => {
    const c = capacity();
    expect(c.remote.streams).toBe(2);
    expect(c.lan.find((x) => x.cls === 'webdl1080')!.coldStreams).toBeGreaterThan(c.lan.find((x) => x.cls === 'remux4k')!.coldStreams);
  });
  it('library scale: ledger and head-store footprint grow linearly; RAM budget fits the 96 GB plan', () => {
    const s = libraryScale();
    const a = s.find((x) => x.titles === 50 && x.profiles === 1)!;
    const b = s.find((x) => x.titles === 5000 && x.profiles === 20)!;
    expect(b.ledgerMB).toBeGreaterThan(a.ledgerMB);
    expect(b.headCandidates).toBeGreaterThan(a.headCandidates);
    for (const x of s) expect(x.ramWarmGB).toBeLessThanOrEqual(42);
  });
});
