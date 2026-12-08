// Pressure simulation of the 96 GB host (round 8): does the head store's cache get out of the way when something else
// needs the RAM, and does anything get OOM-killed?
//
// A fluid model at 100 ms steps of what the kernel does with memory, driven by scripted events:
//   unreclaimable  = Proxmox host + its ARC + pinned VMs (TrueNAS 20 GB, AI VM 24 GB while running) + the media LXC's
//                    anonymous memory (+ shmem: tmpfs) — only swappable into zram (8 GB, lz4 ≈ 3:1), else OOM
//   reclaimable    = page cache: the head store's warm files ("ours") + everything else the LXC reads (rclone VFS,
//                    library files), dropped by kswapd in the background (≈ 2 GB/s for clean pages) or by direct
//                    reclaim when allocations outrun it (that is when tasks stall → PSI)
//   cgroup         = the LXC's memory.high (reclaim + throttle above it) and memory.max (OOM above it, after reclaim)
// PSI "some" is modelled from the share of each step that allocations wait for direct reclaim or swap, averaged like
// the kernel's avg10 (EWMA, 2 s period). The BFF's controller (server/src/playback/memctl.ts `step`, the same function) runs
// every 2 s on the MemAvailable / cgroup / PSI it would read, and acts: DONTNEED down to its budget at once, warm up
// to it at NVMe speed.
//
// Three head-store policies are compared:
//   tmpfs      the round-5 plan: 24 GB in /dev/shm (shmem: unreclaimable)
//   pagecache  page-cache files, no controller: warm everything wanted, re-warm every 10 min; the kernel reclaims
//   controlled page-cache files + the controller (round 8)
import { DEFAULT_MEM_PARAMS, initialMemState, step, type MemParams, type MemState } from './memctl';

const GB = 1e9;

export interface HostModel {
  totalGB: number;
  hostGB: number;
  /** Proxmox host ZFS ARC (zfs_arc_max) */
  arcGB: number;
  truenasGB: number;
  aiVmGB: number;
  lxcMaxGB: number;
  lxcHighGB: number;
  /** with the AI VM running (ai-vm-hook.sh) */
  lxcMaxAiGB: number;
  lxcHighAiGB: number;
  /** the media LXC's anonymous memory, typical (Jellyfin, NzbDav, *arr, rclone buffers, Seerr …) */
  lxcAnonGB: number;
  /** Jellyfin /transcode tmpfs in use (shmem) */
  transcodeGB: number;
  /** other page cache the LXC accumulates (rclone VFS reads, library) — grows into free RAM */
  otherCacheMaxGB: number;
  otherCacheGrowGBps: number;
  zramGB: number;
  zramRatio: number;
  /** the LXC's swap allowance (into the host's zram) */
  lxcSwapGB: number;
  floorGB: number;
  cgroupFloorGB: number;
  /** heads the store would like warm (every profile's candidates) */
  wantGB: number;
  /** kernel minimum free (watermarks) */
  minFreeGB: number;
  kswapdGBps: number;
  directGBps: number;
  swapGBps: number;
  warmGBps: number;
  /** the store re-reads its warm set this often when calm (HEADSTORE_REWARM_MIN) */
  rewarmSec: number;
}

export const DEFAULT_HOST: HostModel = {
  totalGB: 96, hostGB: 2, arcGB: 4, truenasGB: 20, aiVmGB: 24, lxcMaxGB: 56, lxcHighGB: 52, lxcMaxAiGB: 38, lxcHighAiGB: 34,
  lxcAnonGB: 8, transcodeGB: 0.5, otherCacheMaxGB: 30, otherCacheGrowGBps: 0.05, zramGB: 8, zramRatio: 3, lxcSwapGB: 4, floorGB: 12, cgroupFloorGB: 2,
  wantGB: 40, minFreeGB: 0.5, kswapdGBps: 2, directGBps: 4, swapGBps: 0.5, warmGBps: 1.5, rewarmSec: 600,
};

export type Policy = 'tmpfs' | 'pagecache' | 'controlled';

/** an event: from `at` s, ramp `gb` of a kind of memory over `rampSec`, hold `holdSec` (Infinity = stays) */
export interface MemEvent {
  label: string;
  at: number;
  kind: 'lxc-anon' | 'host-pinned' | 'host-arc' | 'lxc-cache';
  gb: number;
  rampSec: number;
  holdSec: number;
  /** AI VM: the hook lowers the LXC's memory.high/max this many seconds before the allocation (null = no hook) */
  hookLeadSec?: number | null;
  /** how fast the hook lowers memory.high (GB/s); Infinity = one write (deploy/proxmox/ai-vm-hook.sh as of round 7) */
  hookGBps?: number;
}

export interface Scenario {
  id: string;
  label: string;
  /** as deployed, does this happen on the host at all? (Immich/Nextcloud/ARC live inside the pinned TrueNAS VM) */
  asDeployed: string;
  events: MemEvent[];
  durationSec: number;
}

const burst = (label: string, at: number, gb: number, n: number, every: number, len: number): MemEvent[] => Array.from({ length: n }, (_, k) => ({ label, at: at + k * every, kind: 'lxc-anon' as const, gb, rampSec: 2, holdSec: len }));

export const SCENARIOS: Scenario[] = [
  { id: 'idle', label: 'Idle evening (burst into free RAM)', asDeployed: 'yes', events: [], durationSec: 900 },
  { id: 'immich', label: 'Immich ML spike +6 GB for 3 min', asDeployed: 'no — inside the TrueNAS VM (stress: as if it ran in the LXC)', events: [{ label: 'Immich ML', at: 120, kind: 'lxc-anon', gb: 6, rampSec: 5, holdSec: 180 }], durationSec: 900 },
  {
    id: 'nextcloud', label: 'Nextcloud preview burst: 5 × 3 GB + 10 GB of file reads', asDeployed: 'no — inside the TrueNAS VM (stress: in the LXC)',
    events: [...burst('previews', 120, 3, 5, 40, 20), { label: 'preview reads', at: 120, kind: 'lxc-cache', gb: 10, rampSec: 200, holdSec: Infinity }], durationSec: 900,
  },
  { id: 'ai-hook', label: 'AI VM start (24 GB pinned), ai-vm-hook.sh lowers memory.high in one write', asDeployed: 'yes', events: [{ label: 'AI VM', at: 120, kind: 'host-pinned', gb: 24, rampSec: 8, holdSec: Infinity, hookLeadSec: 5, hookGBps: Infinity }], durationSec: 900 },
  { id: 'ai-hook-stepped', label: 'AI VM start, hook lowers memory.high 2 GB/s (recommended)', asDeployed: 'yes, with the stepped hook', events: [{ label: 'AI VM', at: 120, kind: 'host-pinned', gb: 24, rampSec: 8, holdSec: Infinity, hookLeadSec: 12, hookGBps: 2 }], durationSec: 900 },
  { id: 'ai-nohook', label: 'AI VM start (24 GB pinned), hook NOT installed', asDeployed: 'yes, if the hook is skipped', events: [{ label: 'AI VM', at: 120, kind: 'host-pinned', gb: 24, rampSec: 8, holdSec: Infinity, hookLeadSec: null }], durationSec: 900 },
  { id: 'arc', label: 'ZFS ARC growth +10 GB (zfs_arc_max not applied)', asDeployed: 'no — TrueNAS ARC is inside its pinned VM; host ARC capped at 4 GB (stress: uncapped host ARC)', events: [{ label: 'ARC', at: 120, kind: 'host-arc', gb: 10, rampSec: 60, holdSec: Infinity }], durationSec: 900 },
  {
    id: 'all', label: 'Everything at once: AI VM (stepped hook) + Immich + Nextcloud', asDeployed: 'AI VM part only',
    events: [{ label: 'AI VM', at: 120, kind: 'host-pinned', gb: 24, rampSec: 8, holdSec: Infinity, hookLeadSec: 12, hookGBps: 2 }, { label: 'Immich ML', at: 125, kind: 'lxc-anon', gb: 6, rampSec: 5, holdSec: 180 }, ...burst('previews', 130, 3, 5, 40, 20)], durationSec: 900,
  },
];

export interface MemRunResult {
  scenario: string;
  policy: Policy;
  ooms: number;
  oomLog: string[];
  minHostAvailGB: number;
  secBelowFloor: number;
  peakPsi10: number;
  /** seconds from the first event until the head store's cache stopped being in anyone's way (≤ its fair cap) */
  yieldSec: number | null;
  /** seconds from the first event until host MemAvailable is back above the floor (0 = never went below) */
  floorRestoredSec: number | null;
  /** average GB of heads warm in RAM (the benefit), whole run */
  avgWarmGB: number;
  /** warm GB at the end */
  endWarmGB: number;
  maxSwapGB: number;
  prefetchOffSec: number;
  /** GB the kernel had to reclaim (work + later refaults), and how much of it was other services' cache */
  churnGB: number;
  otherEvictedGB: number;
  trace: { t: number; ours: number; budget: number | null; hostAvail: number; psi10: number; anon: number; pinned: number; other: number; mode?: string }[];
}

function eventGB(e: MemEvent, t: number): number {
  if (t < e.at) return 0;
  const end = e.at + e.rampSec + e.holdSec;
  if (t >= end + e.rampSec) return 0;
  if (t < e.at + e.rampSec) return (e.gb * (t - e.at)) / e.rampSec;
  if (t < end) return e.gb;
  return e.gb * (1 - (t - end) / e.rampSec);
}

export function simulateMemory(sc: Scenario, policy: Policy, h: HostModel = DEFAULT_HOST, params: Partial<MemParams> = {}): MemRunResult {
  const dt = 0.1;
  const p: MemParams = { ...DEFAULT_MEM_PARAMS, maxBytes: h.wantGB * GB, ...params };
  let ours = 0; // page cache GB (tmpfs counted as shmem below)
  const shmemOurs = policy === 'tmpfs' ? 24 : 0;
  let other = 12; // the LXC's other page cache at the start of the evening
  let arcExtraHeld = 0;
  let swapped = 0; // GB of anon in zram (RAM cost swapped / ratio)
  let ctl: MemState = initialMemState(p, 0);
  let psiAcc = 0;
  let psiN = 0;
  let psi10 = 0;
  let lastRewarm = 0;
  const r: MemRunResult = { scenario: sc.id, policy, ooms: 0, oomLog: [], minHostAvailGB: Infinity, secBelowFloor: 0, peakPsi10: 0, yieldSec: null, floorRestoredSec: null, avgWarmGB: 0, endWarmGB: 0, maxSwapGB: 0, prefetchOffSec: 0, churnGB: 0, otherEvictedGB: 0, trace: [] };
  const t0 = sc.events.length ? Math.min(...sc.events.map((e) => e.at)) : Infinity;
  const killed = new Set<MemEvent>();
  let below = false;
  let warmSum = 0;
  let steps = 0;
  const ewma = Math.exp(-2 / 10);
  let believed = 0;
  const fairLog: number[] = [];
  const oursLog: number[] = [];
  for (let k = 0; k * dt < sc.durationSec; k++) {
    const t = k * dt;
    // ---- exogenous memory
    let lxcAnonExtra = 0;
    let hostPinnedExtra = 0;
    let arcTarget = 0;
    let otherCacheExtra = 0;
    let hookSince: number | null = null;
    let hookRate = Infinity;
    for (const e of sc.events) {
      if (killed.has(e)) continue;
      const g = eventGB(e, t);
      if (e.kind === 'lxc-anon') lxcAnonExtra += g;
      else if (e.kind === 'host-pinned') {
        hostPinnedExtra += g;
      } else if (e.kind === 'host-arc') arcTarget += g;
      else otherCacheExtra += g;
      if (e.kind === 'host-pinned' && e.hookLeadSec != null && t >= e.at - e.hookLeadSec) {
        hookSince = e.at - e.hookLeadSec;
        hookRate = e.hookGBps ?? Infinity;
      }
    }
    const lxcHigh = hookSince === null ? h.lxcHighGB : Math.max(h.lxcHighAiGB, h.lxcHighGB - hookRate * (t - hookSince));
    // the hook sets memory.max once memory.current is under it
    const lxcMax = hookSince === null ? h.lxcMaxGB : Math.max(h.lxcMaxAiGB, lxcHigh + (h.lxcMaxGB - h.lxcHighGB));
    // ARC grows toward its target but is a cache: it yields (slowly) under pressure
    arcExtraHeld = Math.min(arcTarget, arcExtraHeld + 0.2 * dt);
    const lxcAnon = h.lxcAnonGB + lxcAnonExtra + h.transcodeGB + shmemOurs;
    const lxcAnonResident = Math.max(0, lxcAnon - swapped);
    const pinned = h.hostGB + h.arcGB + h.truenasGB + hostPinnedExtra;
    other = Math.min(h.otherCacheMaxGB + otherCacheExtra, other + h.otherCacheGrowGBps * dt + (otherCacheExtra > 0 ? 0.05 * dt : 0));
    // ---- kernel. Host: keep minFree free. LXC cgroup: keep usage under memory.high (reclaim + throttle), OOM only
    //      when its unreclaimable part exceeds memory.max (after its 4 GB of zram swap)
    let stall = 0;
    let free = h.totalGB - pinned - arcExtraHeld - lxcAnonResident - swapped / h.zramRatio - ours - other;
    const hostNeed = Math.max(0, h.minFreeGB - free);
    const cgNeed = Math.max(0, lxcAnonResident + ours + other - lxcHigh);
    const need = Math.max(hostNeed, cgNeed);
    let took = 0;
    if (need > 0) {
      // reclaim page cache: LRU — ours and other in proportion to size (DONTNEED'd pages are already gone);
      // kswapd (background) + direct reclaim (in the allocating task) bound how fast cache can be freed
      const cache = ours + other + arcExtraHeld * 0.5;
      took = Math.min(need, cache, (h.kswapdGBps + h.directGBps) * dt);
      const fromOurs = cache > 0 ? (took * ours) / cache : 0;
      const fromArc = cache > 0 ? (took * arcExtraHeld * 0.5) / cache : 0;
      ours -= fromOurs;
      arcExtraHeld -= fromArc;
      other -= took - fromOurs - fromArc;
      r.churnGB += took;
      r.otherEvictedGB += took - fromOurs - fromArc;
      free += took;
      // clean page cache within kswapd's pace costs nobody a wait; beyond it the allocating task reclaims itself
      const rate = took / dt;
      stall += 0.002 * Math.min(1, rate / h.kswapdGBps);
      if (rate > h.kswapdGBps) stall += 0.5 * Math.min(1, (rate - h.kswapdGBps) / h.directGBps);
    }
    // cgroup over memory.high and nothing left to reclaim this step: the LXC's tasks are throttled (a stall, not a kill)
    if (cgNeed - took > 0.01) stall = Math.max(stall, Math.min(1, (cgNeed - took) / ((h.kswapdGBps + h.directGBps) * dt)));
    // host genuinely short (pinned + anon > RAM): swap LXC anon/tmpfs into zram, else OOM
    let hostShort = hostNeed - took;
    if (hostShort > 0.01 || lxcAnonResident > lxcHigh) {
      const want = Math.max(hostShort * h.zramRatio / (h.zramRatio - 1), lxcAnonResident - lxcHigh);
      const s = Math.max(0, Math.min(h.lxcSwapGB - swapped, want, h.swapGBps * dt));
      swapped += s;
      hostShort -= s * (1 - 1 / h.zramRatio);
      if (s > 0) stall = Math.max(stall, 0.8);
      if (hostShort > 0.05) {
        stall = 1;
        const victim = [...sc.events].reverse().find((e) => !killed.has(e) && e.kind === 'lxc-anon' && eventGB(e, t) > 0);
        if (victim) killed.add(victim);
        r.ooms++;
        r.oomLog.push(`${t.toFixed(1)} s: host OOM kill (${victim?.label ?? 'a media-stack container'})`);
        if (!victim) swapped = Math.max(0, swapped - 2);
      }
    }
    if (lxcAnon - swapped > lxcMax + 0.01) {
      const victim = [...sc.events].reverse().find((e) => !killed.has(e) && e.kind === 'lxc-anon' && eventGB(e, t) > 0);
      if (victim) killed.add(victim);
      r.ooms++;
      r.oomLog.push(`${t.toFixed(1)} s: LXC memory.max OOM kill (${victim?.label ?? (policy === 'tmpfs' ? 'evsiu-cinema holding the tmpfs' : 'a container')})`);
      if (!victim && policy === 'tmpfs') break; // the BFF (holding the tmpfs) is killed; nothing more to model
    }
    // slow swap-in once there is room again
    if (swapped > 0 && free > h.minFreeGB + 4 && lxcAnon - swapped < lxcHigh - 2) swapped = Math.max(0, swapped - 0.05 * dt);
    psiAcc += stall;
    psiN++;
    const hostAvail = h.totalGB - pinned - arcExtraHeld * 0.5 - lxcAnonResident - swapped / h.zramRatio - 0.05 * (ours + other);
    const cgAvail = lxcHigh - (lxcAnon - swapped);
    // ---- every 2 s: PSI averages, and the BFF's controller
    if (psiN >= Math.round(2 / dt)) {
      const pct = (psiAcc / psiN) * 100;
      psi10 = psi10 * ewma + pct * (1 - ewma);
      psiAcc = 0;
      psiN = 0;
      r.peakPsi10 = Math.max(r.peakPsi10, psi10);
      if (policy === 'controlled') {
        const headroom = Math.min(hostAvail - h.floorGB, cgAvail - h.cgroupFloorGB) * GB;
        ctl = step(ctl, { t: t * 1000, headroom, psi10, psiNow: pct }, p);
        const b = ctl.budget / GB;
        // DONTNEED: our pages go first, at once (and are no longer believed warm)
        if (ours > b) ours = b;
        believed = Math.min(believed, b);
      }
    }
    // ---- the head store warming
    if (policy === 'controlled') {
      // the store only warms what it does not believe is warm already; pages the kernel took quietly stay gone
      // until the budget grows again (no re-warm fight)
      // every rewarmSec, when calm, re-read the wanted set (what the kernel took quietly comes back)
      if (t > 0 && Math.abs(t % h.rewarmSec) < dt / 2 && (ctl.mode === 'steady' || ctl.mode === 'burst')) believed = ours;
      const goal = Math.min(h.wantGB, ctl.budget / GB);
      if (ctl.prefetch && believed < goal) {
        const x = Math.min(goal - believed, h.warmGBps * dt);
        believed += x;
        ours += x;
      }
      if (!ctl.prefetch) r.prefetchOffSec += dt;
    } else if (policy === 'pagecache') {
      // naive: re-read every wanted head every 10 min (refaults whatever the kernel took)
      if (t - lastRewarm >= 600 || t === 0) lastRewarm = t;
      if (t - lastRewarm < 60 && ours < h.wantGB) ours = Math.min(h.wantGB, ours + h.warmGBps * dt);
    }
    fairLog.push(Math.max(0, Math.min(hostAvail - h.floorGB, cgAvail - h.cgroupFloorGB)));
    oursLog.push(policy === 'tmpfs' ? shmemOurs : ours);
    // ---- metrics
    const warmNow = policy === 'tmpfs' ? shmemOurs : ours;
    warmSum += warmNow;
    steps++;
    r.minHostAvailGB = Math.min(r.minHostAvailGB, hostAvail);
    r.maxSwapGB = Math.max(r.maxSwapGB, swapped);
    if (hostAvail < h.floorGB) {
      r.secBelowFloor += dt;
      below = true;
    } else if (below && r.floorRestoredSec === null && t >= t0) r.floorRestoredSec = t - t0;
    if (k % 10 === 0) r.trace.push({ t, ours: warmNow, budget: policy === 'controlled' ? ctl.budget / GB : null, hostAvail, psi10, anon: lxcAnon, pinned, other, mode: policy === 'controlled' ? ctl.mode : undefined });
  }
  if (r.secBelowFloor === 0) r.floorRestoredSec = 0;
  else if (below && r.floorRestoredSec === null) r.floorRestoredSec = null;
  r.avgWarmGB = warmSum / Math.max(1, steps);
  r.endWarmGB = policy === 'tmpfs' ? shmemOurs : ours;
  // yield: from the first event, how long until the head store held no more than what fits above the floor during
  // the event's first minute (or what it held before, if less) — 0 when it was never in the way
  if (Number.isFinite(t0) && policy !== 'tmpfs') {
    const k0 = Math.round(t0 / dt);
    const win = fairLog.slice(k0, k0 + Math.round(60 / dt));
    const target = Math.min(oursLog[k0] ?? 0, Math.min(...win));
    const k = oursLog.findIndex((x, i) => i >= k0 && x <= target + 0.25);
    r.yieldSec = k < 0 ? null : (k - k0) * dt;
  } else r.yieldSec = null;
  return r;
}
