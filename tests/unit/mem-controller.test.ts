// Round 8 — the elastic memory controller: parsers, the pure step function (unit + fast-check properties), and the
// MemController wiring against fake /proc and cgroup files.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MEM_PARAMS, MemController, cgroupAvailable, initialMemState, memConfigFromEnv, parseCgroup, parseMeminfo, parsePsi, readSources, step, type MemConfig, type MemInput, type MemParams, type MemState } from '../../server/src/playback/memctl';

const GiB = 1024 ** 3;
const P: MemParams = { ...DEFAULT_MEM_PARAMS, maxBytes: 64 * GiB };
const TICK = 2000;

const MEMINFO = `MemTotal:       100663296 kB
MemFree:         4194304 kB
MemAvailable:   50331648 kB
Buffers:          102400 kB
Cached:         40000000 kB
`;
const PSI = (avg10: number, total: number) => `some avg10=${avg10.toFixed(2)} avg60=0.00 avg300=0.00 total=${total}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;

describe('parsers', () => {
  it('meminfo (kB → bytes), PSI rows, cgroup v2 with "max", cgroup v1 with its no-limit sentinel', () => {
    const m = parseMeminfo(MEMINFO);
    expect(m.MemTotal).toBe(96 * GiB);
    expect(m.MemAvailable).toBe(48 * GiB);
    const psi = parsePsi(PSI(1.25, 123456))!;
    expect(psi.some).toEqual({ avg10: 1.25, avg60: 0, avg300: 0, total: 123456 });
    expect(psi.full?.total).toBe(0);
    expect(parsePsi('garbage')).toBeNull();
    // v2: memory.high "max" → the limit is memory.max; file − shmem is reclaimable
    const v2 = parseCgroup({ current: String(30 * GiB), high: 'max', max: String(56 * GiB), stat: `anon ${10 * GiB}\nfile ${20 * GiB}\nshmem ${2 * GiB}\n` })!;
    expect(v2).toMatchObject({ version: 2, limit: 56 * GiB, usage: 30 * GiB, reclaimable: 18 * GiB, shmem: 2 * GiB, anon: 10 * GiB });
    expect(cgroupAvailable(v2)).toBe(56 * GiB - 30 * GiB + 18 * GiB);
    // both "max" (Proxmox's lxc/<id>/ns child, where the CT's limit is set one level up): no limit here
    expect(parseCgroup({ current: '1', high: 'max', max: 'max', stat: '' })!.limit).toBeNull();
    expect(cgroupAvailable(parseCgroup({ current: '1', high: 'max', max: 'max' })!)).toBeNull();
    const v1 = parseCgroup({ v1Usage: String(3 * GiB), v1Limit: '9223372036854771712', stat: `cache ${2 * GiB}\nrss ${GiB}\nshmem 0\n` })!;
    expect(v1).toMatchObject({ version: 1, limit: null, usage: 3 * GiB, reclaimable: 2 * GiB });
    expect(parseCgroup({})).toBeNull();
  });

  it('env names match deploy/compose.yml; the floor is 12 GiB when MEM_FLOOR_GB is set, automatic otherwise', () => {
    const c = memConfigFromEnv({ MEM_FLOOR_GB: '12', MEM_MEMINFO: '/host/meminfo', MEM_HOST_MEMINFO: '/host-stats/meminfo', MEM_CGROUP_DIR: '/nonexistent-cg', MEM_PSI: '/host-cgroup/memory.pressure' });
    expect(c).toMatchObject({ floorBytes: 12 * GiB, floorAuto: false, meminfo: '/host/meminfo', hostMeminfo: '/host-stats/meminfo', psi: '/host-cgroup/memory.pressure', intervalMs: 2000 });
    expect(c.cgroupDirs).not.toContain('/nonexistent-cg');
    expect(memConfigFromEnv({}).floorAuto).toBe(true);
    expect(memConfigFromEnv({ MEM_CTL: 'off' }).enabled).toBe(false);
  });
});

describe('readSources: headroom = the tightest source', () => {
  const cfg: MemConfig = { enabled: true, intervalMs: 2000, floorBytes: 12 * GiB, floorAuto: false, cgroupFloorBytes: 2 * GiB, meminfo: '/lxc/meminfo', hostMeminfo: '/host/meminfo', cgroupDirs: [], psi: '/psi', params: P };
  it('host floor 12 GiB on the host view, the 2 GiB cgroup margin on the LXC view; PSI now from total', async () => {
    const files: Record<string, string> = {
      '/host/meminfo': 'MemTotal: 100663296 kB\nMemAvailable: 31457280 kB\n', // 30 GiB
      '/lxc/meminfo': 'MemTotal: 58720256 kB\nMemAvailable: 41943040 kB\n', // 40 GiB
      '/psi': PSI(0.2, 1_000_000),
    };
    const read = async (p: string) => {
      if (!(p in files)) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return files[p];
    };
    const a = await readSources(cfg, null, 10_000, read);
    expect(a.headroom).toBe(18 * GiB); // host 30 − 12 beats LXC 40 − 2
    expect(a.src.psiNow).toBeUndefined();
    files['/psi'] = PSI(0.3, 1_000_000 + 100_000); // 100 ms stalled in 2 s = 5 %
    const b = await readSources(cfg, a.psiTotal, 12_000, read);
    expect(b.src.psiNow).toBeCloseTo(5, 5);
    // a missing source is skipped, not fatal; without the host view the 12 GiB floor applies to the LXC's view
    const c = await readSources({ ...cfg, hostMeminfo: '/missing' }, null, 0, read);
    expect(c.headroom).toBe(28 * GiB);
    expect(c.src.errors[0]).toMatch(/ENOENT/);
  });
});

describe('step: the rules', () => {
  const at = (s: MemState, t: number, headroom: number | null, psi10 = 0, psiNow = psi10) => step(s, { t, headroom, psi10, psiNow }, P);
  it('bursts toward the headroom when idle, halving the gap each tick', () => {
    let s = initialMemState(P, 0);
    s = at(s, 0, 40 * GiB);
    expect(s.mode).toBe('burst');
    expect(s.budget).toBe(20 * GiB);
    s = at(s, TICK, 40 * GiB);
    // not calm for 10 s yet after the first (init) tick: hold
    expect(s.mode).toBe('hold');
    for (let t = 2 * TICK; t <= 12 * TICK; t += TICK) s = at(s, t, 40 * GiB);
    expect(s.budget).toBeGreaterThan(38 * GiB);
    expect(s.budget).toBeLessThanOrEqual(40 * GiB);
  });
  it('PSI ≥ 0.5 % shrinks ×0.6 at once; ≥ 5 % also stops prefetch; below the floor → shrink to fit, prefetch off', () => {
    const s0: MemState = { ...initialMemState(P, 0, 30 * GiB), mode: 'steady' };
    const a = at(s0, TICK, 40 * GiB, 0.1, 0.8);
    expect(a.mode).toBe('shrink');
    expect(a.budget).toBeCloseTo(18 * GiB, -3);
    expect(a.prefetch).toBe(true);
    const b = at(s0, TICK, 40 * GiB, 6, 6);
    expect(b.mode).toBe('stop');
    expect(b.prefetch).toBe(false);
    const c = at(s0, TICK, -1 * GiB, 0, 0);
    expect(c.mode).toBe('floor');
    expect(c.budget).toBe(0);
    expect(c.prefetch).toBe(false);
  });
  it('a lagging avg10 after the spike stops prefetch but does not keep shrinking', () => {
    const s0: MemState = { ...initialMemState(P, 0, 30 * GiB), mode: 'steady' };
    const a = at(s0, TICK, 40 * GiB, 7, 0);
    expect(a.budget).toBe(30 * GiB);
    expect(a.prefetch).toBe(false);
  });
  it('follows a falling headroom without pressure (another app took RAM), no ceiling', () => {
    const s0: MemState = { ...initialMemState(P, 0, 30 * GiB), mode: 'steady' };
    const a = at(s0, TICK, 10 * GiB);
    expect(a.budget).toBe(10 * GiB);
    expect(a.mode).toBe('follow');
    expect(a.ceiling).toBeNull();
  });
  it('blind (no source readable): holds the budget', () => {
    const s0: MemState = { ...initialMemState(P, 0, 5 * GiB), mode: 'steady' };
    expect(at(s0, TICK, null).budget).toBe(5 * GiB);
    expect(at(s0, TICK, null).mode).toBe('blind');
  });
});

// ---------------------------------------------------------------- properties
const input = fc.record({
  headroom: fc.oneof(fc.constant(null), fc.double({ min: -20 * GiB, max: 120 * GiB, noNaN: true })),
  psi10: fc.double({ min: 0, max: 60, noNaN: true }),
  psiNow: fc.double({ min: 0, max: 100, noNaN: true }),
});

function runSeq(inputs: { headroom: number | null; psi10: number; psiNow: number }[], s0 = initialMemState(P, 0)) {
  const states: MemState[] = [];
  let s = s0;
  inputs.forEach((x, k) => {
    s = step(s, { t: k * TICK, ...x } as MemInput, P);
    states.push(s);
  });
  return states;
}

describe('step: properties (fast-check)', () => {
  it('bounds: always within [min, max] and never above the headroom (free minus floor)', () => {
    fc.assert(
      fc.property(fc.array(input, { minLength: 1, maxLength: 200 }), (xs) => {
        const st = runSeq(xs);
        st.forEach((s, k) => {
          expect(s.budget).toBeGreaterThanOrEqual(P.minBytes);
          expect(s.budget).toBeLessThanOrEqual(P.maxBytes);
          const h = xs[k].headroom;
          if (h !== null) expect(s.budget).toBeLessThanOrEqual(Math.max(P.minBytes, h) + 1);
        });
      }),
      { numRuns: 300 },
    );
  });

  it('bounded reaction: pressure shrinks the budget in the same tick; PSI ≥ 5 % or below the floor stops prefetch in the same tick', () => {
    fc.assert(
      fc.property(fc.array(input, { minLength: 2, maxLength: 120 }), (xs) => {
        const st = runSeq(xs);
        for (let k = 1; k < st.length; k++) {
          const x = xs[k];
          if (x.headroom === null) continue;
          if (x.psiNow >= P.psiShrink || x.headroom < 0) expect(st[k].budget).toBeLessThanOrEqual(Math.max(P.minBytes, st[k - 1].budget * P.shrinkFactor) + 1);
          if (Math.max(x.psi10, x.psiNow) >= P.psiStop || x.headroom < 0) expect(st[k].prefetch).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('hysteresis: no growth within holdMs of any pressure tick, and none while avg10 ≥ the calm threshold', () => {
    fc.assert(
      fc.property(fc.array(input, { minLength: 2, maxLength: 150 }), (xs) => {
        const st = runSeq(xs);
        let lastP = -Infinity;
        for (let k = 0; k < st.length; k++) {
          const x = xs[k];
          if (x.headroom !== null && (x.psiNow >= P.psiShrink || x.headroom < 0)) lastP = k * TICK;
          if (k > 0 && st[k].budget > st[k - 1].budget + 1 && st[k - 1].mode !== 'init') {
            expect(k * TICK - lastP).toBeGreaterThanOrEqual(P.holdMs);
            expect(x.psi10).toBeLessThan(P.psiCalm);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it('no oscillation under a constant input: the budget moves one way only and settles within 40 ticks', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100 * GiB, noNaN: true }),
        fc.double({ min: 0, max: 64 * GiB, noNaN: true }),
        fc.constantFrom(0, 0.05),
        (h, b0, psi) => {
          const st = runSeq(Array.from({ length: 80 }, () => ({ headroom: h, psi10: psi, psiNow: psi })), { ...initialMemState(P, -1e9, b0), mode: 'steady', calmSince: -1e9 });
          let ups = 0;
          let downs = 0;
          for (let k = 1; k < st.length; k++) {
            if (st[k].budget > st[k - 1].budget + 1) ups++;
            if (st[k].budget < st[k - 1].budget - 1) downs++;
          }
          expect(ups === 0 || downs === 0).toBe(true);
          const target = Math.min(P.maxBytes, h);
          expect(Math.abs(st[40].budget - target)).toBeLessThan(P.minStepBytes + 1);
          expect(st[79].budget).toBe(st[40].budget);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('closed loop, self-inflicted pressure (PSI 2 % whenever our budget exceeds T): ≤ 1 pressure episode per 10 min, budget stays near T', () => {
    fc.assert(
      fc.property(fc.double({ min: 2 * GiB, max: 40 * GiB, noNaN: true }), fc.double({ min: 45 * GiB, max: 90 * GiB, noNaN: true }), (T, h) => {
        let s = initialMemState(P, 0);
        let episodes = 0;
        let inEp = false;
        const ticks = (30 * 60_000) / TICK;
        let over = 0;
        let sum = 0;
        for (let k = 0; k < ticks; k++) {
          const psi = s.budget > T ? 2 : 0;
          if (psi > 0 && !inEp) episodes++;
          inEp = psi > 0;
          if (psi > 0) over++;
          s = step(s, { t: k * TICK, headroom: h, psi10: psi, psiNow: psi }, P);
          if (k >= ticks / 3) sum += s.budget;
        }
        // one episode to find T, then at most one more each time the 10-min ceiling expires
        expect(episodes).toBeLessThanOrEqual(1 + Math.ceil(30 / (P.ceilingMs / 60_000)));
        // over T (= causing pressure) in at most 3 % of the ticks
        expect(over / ticks).toBeLessThanOrEqual(0.03);
        // and not starved: on average well above half of T after the first 10 min
        expect(sum / (ticks - Math.ceil(ticks / 3))).toBeGreaterThan(T * 0.5);
      }),
      { numRuns: 200 },
    );
  });

  it('closed loop, a plant that pushes back (MemAvailable falls as the cache grows): converges monotonically', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 0.2, noNaN: true }), fc.double({ min: 5 * GiB, max: 80 * GiB, noNaN: true }), (eps, h0) => {
        let s = initialMemState(P, 0);
        const bs: number[] = [];
        for (let k = 0; k < 200; k++) {
          s = step(s, { t: k * TICK, headroom: h0 - eps * s.budget, psi10: 0, psiNow: 0 }, P);
          bs.push(s.budget);
        }
        let changes = 0;
        const d = (k: number) => (Math.abs(bs[k] - bs[k - 1]) < 1 ? 0 : Math.sign(bs[k] - bs[k - 1]));
        let last = 0;
        for (let k = 1; k < bs.length; k++) {
          if (d(k) !== 0 && last !== 0 && d(k) !== last) changes++;
          if (d(k) !== 0) last = d(k);
        }
        expect(changes).toBeLessThanOrEqual(1);
        const fixed = Math.min(P.maxBytes, h0 / (1 + eps));
        expect(Math.abs(bs[199] - fixed)).toBeLessThan(P.minStepBytes + 0.01 * fixed);
      }),
      { numRuns: 200 },
    );
  });
});

describe('MemController (fake files, fake clock)', () => {
  it('ticks: bursts, then shrinks on PSI, notifies listeners, exposes a snapshot', async () => {
    let now = 0;
    let avail = 60 * GiB;
    let total = 0;
    const files = () => ({ '/m': `MemTotal: 100663296 kB\nMemAvailable: ${avail / 1024} kB\n`, '/psi': PSI(0, total) });
    const read = async (p: string) => (files() as Record<string, string>)[p];
    const c = new MemController({ enabled: true, intervalMs: 2000, floorBytes: 12 * GiB, floorAuto: false, cgroupFloorBytes: 2 * GiB, meminfo: '/m', cgroupDirs: [], psi: '/psi', params: P }, { read, now: () => now });
    const seen: number[] = [];
    c.onChange((s) => seen.push(s.budget));
    await c.tick();
    expect(c.budget).toBe(24 * GiB); // (60 − 12) / 2
    for (now = 2000; now <= 24_000; now += 2000) await c.tick();
    expect(c.budget).toBeGreaterThan(46 * GiB);
    // 300 ms stalled in 2 s = 15 % now
    total += 300_000;
    now += 2000;
    await c.tick();
    expect(c.state.mode).toBe('stop');
    expect(c.prefetch).toBe(false);
    expect(c.budget).toBeLessThan(30 * GiB);
    avail = 8 * GiB;
    now += 2000;
    await c.tick();
    expect(c.budget).toBe(0);
    const snap = c.snapshot();
    expect(snap).toMatchObject({ enabled: true, mode: 'floor', prefetch: false, floorBytes: 12 * GiB });
    expect(snap.headroomBytes).toBe(-4 * GiB);
    expect(seen.length).toBeGreaterThan(3);
  });
  it('MEM_CTL=off: full budget, prefetch always on', () => {
    const c = new MemController({ ...memConfigFromEnv({ MEM_CTL: 'off' }), params: P });
    expect(c.budget).toBe(P.maxBytes);
    expect(c.prefetch).toBe(true);
  });
});
