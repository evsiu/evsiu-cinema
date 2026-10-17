// Elastic shared-memory controller (round 7 §A / round 8).
//
// The 96 GB host is shared: TrueNAS VM (pinned), an AI VM that pins 24 GB when it starts, the media LXC with Jellyfin,
// NzbDav, the *arrs … The head store may "momentarily take it all" when the box is idle, but must give it back before
// anything else suffers. It does that by caching ONLY in the page cache (files on the NVMe cache volume, warmed by
// reading them; the kernel reclaims page cache under pressure without killing anything) and by steering how much it
// actively keeps warm with this controller:
//
//   every 2 s: read MemAvailable (the LXC's lxcfs /proc/meminfo, the whole host's meminfo, the cgroup's own
//   memory.high − unreclaimable usage) and PSI (memory.pressure "some" avg10 + the instantaneous rate from `total`)
//     headroom = min over sources (available − floor)        [MemAvailable already counts our page cache as available]
//     PSI ≥ 5 % or headroom < 0  → budget × 0.6 (at most the headroom), prefetch OFF               (stop)
//     PSI ≥ 0.5 %                → budget × 0.6 (at most the headroom)                              (shrink)
//     budget > headroom          → budget = headroom                                                (follow)
//     PSI avg10 < 0.1 % for 10 s, no pressure for 30 s → grow by half the gap to the headroom      (burst / steady)
//   after a shrink, growth is capped at 90 % of the level that caused it for 10 min (no AIMD sawtooth)
//
// `step` is a pure function (unit + property tests: bounds, one-tick reaction, no growth inside the hold window, no
// oscillation against a plant that pushes back). MemController wires it to the files; it never allocates memory for
// caching itself — it only tells the head store how much page cache to keep warm.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const GiB = 1024 ** 3;

// ---------------------------------------------------------------- parsers (pure)

/** /proc/meminfo (or lxcfs's copy) → bytes per key */
export function parseMeminfo(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^([\w()]+):\s+(\d+)(?:\s+kB)?/);
    if (m) out[m[1]] = Number(m[2]) * (/kB/.test(line) ? 1024 : 1);
  }
  return out;
}

export interface Psi {
  some: { avg10: number; avg60: number; avg300: number; total: number };
  full?: { avg10: number; avg60: number; avg300: number; total: number };
}

/** /proc/pressure/memory or a cgroup's memory.pressure */
export function parsePsi(text: string): Psi | null {
  const rows: Record<string, Psi['some']> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^(some|full)\s+avg10=([\d.]+)\s+avg60=([\d.]+)\s+avg300=([\d.]+)\s+total=(\d+)/);
    if (m) rows[m[1]] = { avg10: Number(m[2]), avg60: Number(m[3]), avg300: Number(m[4]), total: Number(m[5]) };
  }
  return rows.some ? { some: rows.some, full: rows.full } : null;
}

const num = (s: string | undefined): number | null => {
  const t = (s ?? '').trim();
  if (!t || t === 'max') return null;
  const n = Number(t);
  // cgroup v1 reports "no limit" as ~2^63 rounded to the page size
  return Number.isFinite(n) && n < 2 ** 60 ? n : null;
};

export interface CgroupMem {
  version: 1 | 2;
  /** min(memory.high, memory.max) (v2) or memory.limit_in_bytes (v1); null = unlimited here */
  limit: number | null;
  usage: number;
  /** page cache that is reclaimable (file − shmem) */
  reclaimable: number;
  shmem: number;
  anon: number;
}

/** a cgroup's memory files → what it may still use; null when the directory has no memory controller files */
export function parseCgroup(files: { current?: string; high?: string; max?: string; stat?: string; v1Limit?: string; v1Usage?: string }): CgroupMem | null {
  const stat: Record<string, number> = {};
  for (const line of (files.stat ?? '').split('\n')) {
    const [k, v] = line.trim().split(/\s+/);
    if (k && v !== undefined && Number.isFinite(Number(v))) stat[k] = Number(v);
  }
  if (files.current !== undefined) {
    const usage = num(files.current) ?? 0;
    const hi = num(files.high);
    const mx = num(files.max);
    const limit = hi === null ? mx : mx === null ? hi : Math.min(hi, mx);
    const shmem = stat.shmem ?? 0;
    return { version: 2, limit, usage, reclaimable: Math.max(0, (stat.file ?? 0) - shmem), shmem, anon: stat.anon ?? Math.max(0, usage - (stat.file ?? 0)) };
  }
  if (files.v1Usage !== undefined) {
    const usage = num(files.v1Usage) ?? 0;
    const shmem = stat.total_shmem ?? stat.shmem ?? 0;
    const cache = stat.total_cache ?? stat.cache ?? 0;
    return { version: 1, limit: num(files.v1Limit), usage, reclaimable: Math.max(0, cache - shmem), shmem, anon: stat.total_rss ?? stat.rss ?? Math.max(0, usage - cache) };
  }
  return null;
}

/** what the cgroup can still take before its limit, counting its reclaimable page cache as available (like MemAvailable) */
export const cgroupAvailable = (c: CgroupMem): number | null => (c.limit === null ? null : c.limit - c.usage + c.reclaimable);

// ---------------------------------------------------------------- the controller (pure, in shared/sim/memctl.ts)
import { DEFAULT_MEM_PARAMS, initialMemState, step, type MemMode, type MemParams, type MemState } from '../../shared/sim/memctl';
export { DEFAULT_MEM_PARAMS, initialMemState, step, type MemInput, type MemMode, type MemParams, type MemState } from '../../shared/sim/memctl';

// ---------------------------------------------------------------- wiring to the files

export interface MemConfig {
  enabled: boolean;
  intervalMs: number;
  /** host-wide floor (bytes): applied to the host meminfo when given, else to MEM_MEMINFO */
  floorBytes: number;
  /** MEM_FLOOR_GB unset: the floor is min(12 GiB, 15 % of that source's MemTotal) so a dev box isn't always "below the floor" */
  floorAuto: boolean;
  /** floor kept below a cgroup's limit (bytes) — the kernel starts throttling at memory.high */
  cgroupFloorBytes: number;
  meminfo?: string;
  hostMeminfo?: string;
  cgroupDirs: string[];
  psi?: string;
  params: MemParams;
}

const gb = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d) * GiB;

/** env names match deploy/compose.yml: MEM_FLOOR_GB, MEM_MEMINFO, MEM_HOST_MEMINFO, MEM_CGROUP_DIR, MEM_PSI */
export function memConfigFromEnv(env: NodeJS.ProcessEnv = process.env, maxBytes = DEFAULT_MEM_PARAMS.maxBytes): MemConfig {
  const exists = (p: string) => {
    try {
      return existsSync(p);
    } catch {
      return false;
    }
  };
  // the container's own cgroup (Docker: its mem_limit — page cache it reads is charged here) + the LXC's
  const self = env.MEM_SELF_CGROUP_DIR ?? '/sys/fs/cgroup';
  const dirs = [env.MEM_CGROUP_DIR, self].filter((d): d is string => !!d && d !== 'off');
  const cgroupDirs = [...new Set(dirs)].filter((d) => exists(join(d, 'memory.current')) || exists(join(d, 'memory.usage_in_bytes')));
  const psi = env.MEM_PSI ?? [...cgroupDirs.map((d) => join(d, 'memory.pressure')), '/proc/pressure/memory'].find(exists);
  return {
    enabled: env.MEM_CTL !== 'off',
    intervalMs: Number(env.MEM_INTERVAL_MS ?? 2000),
    floorBytes: gb(env.MEM_FLOOR_GB, 12),
    floorAuto: !env.MEM_FLOOR_GB,
    cgroupFloorBytes: gb(env.MEM_CGROUP_FLOOR_GB, 2),
    meminfo: env.MEM_MEMINFO ?? (exists('/proc/meminfo') ? '/proc/meminfo' : undefined),
    hostMeminfo: env.MEM_HOST_MEMINFO || undefined,
    cgroupDirs,
    psi,
    params: {
      ...DEFAULT_MEM_PARAMS,
      maxBytes: env.MEM_MAX_GB ? gb(env.MEM_MAX_GB, 0) : maxBytes,
      psiShrink: Number(env.MEM_PSI_SHRINK ?? DEFAULT_MEM_PARAMS.psiShrink),
      psiStop: Number(env.MEM_PSI_STOP ?? DEFAULT_MEM_PARAMS.psiStop),
    },
  };
}

export interface MemSources {
  hostAvail?: number;
  lxcAvail?: number;
  lxcTotal?: number;
  cgroups: { dir: string; version: 1 | 2; limit: number | null; avail: number | null; usage: number; reclaimable: number }[];
  psi10: number;
  psiNow?: number;
  /** each source's available − floor; headroom = the smallest */
  headrooms: Record<string, number>;
  errors: string[];
}

type Reader = (path: string) => Promise<string>;

/** read every configured source once; `prevPsi` gives the instantaneous PSI from `total` (µs) */
export async function readSources(cfg: MemConfig, prevPsi: { total: number; at: number } | null, now: number, read: Reader = (p) => readFile(p, 'utf8')): Promise<{ src: MemSources; headroom: number | null; psiTotal: { total: number; at: number } | null }> {
  const src: MemSources = { cgroups: [], psi10: 0, headrooms: {}, errors: [] };
  const tryRead = async (p: string | undefined) => {
    if (!p) return undefined;
    try {
      return await read(p);
    } catch (e) {
      src.errors.push(`${p}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
      return undefined;
    }
  };
  const [lxc, host, psiText] = await Promise.all([tryRead(cfg.meminfo), tryRead(cfg.hostMeminfo), tryRead(cfg.psi)]);
  const floor = (total: number | undefined) => (cfg.floorAuto && total ? Math.min(cfg.floorBytes, total * 0.15) : cfg.floorBytes);
  if (host) {
    const m = parseMeminfo(host);
    if (m.MemAvailable !== undefined) {
      src.hostAvail = m.MemAvailable;
      src.headrooms.host = m.MemAvailable - floor(m.MemTotal);
    }
  }
  if (lxc) {
    const m = parseMeminfo(lxc);
    if (m.MemAvailable !== undefined) {
      src.lxcAvail = m.MemAvailable;
      src.lxcTotal = m.MemTotal;
      // with a host view, the 12 GB floor is host-wide and the LXC only keeps the cgroup margin
      src.headrooms.meminfo = m.MemAvailable - (src.hostAvail !== undefined ? cfg.cgroupFloorBytes : floor(m.MemTotal));
    }
  }
  for (const dir of cfg.cgroupDirs) {
    const f = async (n: string) => (existsSync(join(dir, n)) ? tryRead(join(dir, n)) : undefined);
    const [current, high, max, stat, v1Limit, v1Usage] = await Promise.all([f('memory.current'), f('memory.high'), f('memory.max'), f('memory.stat'), f('memory.limit_in_bytes'), f('memory.usage_in_bytes')]);
    const c = parseCgroup({ current, high, max, stat, v1Limit, v1Usage });
    if (!c) continue;
    const avail = cgroupAvailable(c);
    src.cgroups.push({ dir, version: c.version, limit: c.limit, avail, usage: c.usage, reclaimable: c.reclaimable });
    if (avail !== null) src.headrooms[`cgroup:${dir}`] = avail - cfg.cgroupFloorBytes;
  }
  let psiTotal = prevPsi;
  const psi = psiText ? parsePsi(psiText) : null;
  if (psi) {
    src.psi10 = psi.some.avg10;
    if (prevPsi && now > prevPsi.at) src.psiNow = Math.max(0, Math.min(100, ((psi.some.total - prevPsi.total) / ((now - prevPsi.at) * 1000)) * 100));
    psiTotal = { total: psi.some.total, at: now };
  }
  const hs = Object.values(src.headrooms);
  return { src, headroom: hs.length ? Math.min(...hs) : null, psiTotal };
}

export interface MemSnapshot {
  enabled: boolean;
  mode: MemMode;
  budgetBytes: number;
  prefetch: boolean;
  headroomBytes: number | null;
  psiSome10: number;
  psiNow?: number;
  hostAvailBytes?: number;
  lxcAvailBytes?: number;
  cgroups: MemSources['cgroups'];
  floorBytes: number;
  shrinks: number;
  updatedAt: number;
  errors: string[];
}

export class MemController {
  state: MemState;
  private timer: NodeJS.Timeout | null = null;
  private last: { src: MemSources; headroom: number | null } | null = null;
  private psiPrev: { total: number; at: number } | null = null;
  private listeners = new Set<(s: MemState, prev: MemState) => void>();
  private ticking = false;

  constructor(readonly cfg: MemConfig, private deps: { read?: Reader; now?: () => number } = {}) {
    // start at the minimum and burst up after the first calm stretch (we don't know the box yet)
    this.state = initialMemState(cfg.params, this.now());
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  get budget(): number {
    return this.cfg.enabled ? this.state.budget : this.cfg.params.maxBytes;
  }

  get prefetch(): boolean {
    return this.cfg.enabled ? this.state.prefetch : true;
  }

  onChange(fn: (s: MemState, prev: MemState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async tick(): Promise<MemState> {
    if (this.ticking) return this.state;
    this.ticking = true;
    try {
      const t = this.now();
      const r = await readSources(this.cfg, this.psiPrev, t, this.deps.read);
      this.psiPrev = r.psiTotal;
      this.last = { src: r.src, headroom: r.headroom };
      const prev = this.state;
      this.state = step(prev, { t, headroom: r.headroom, psi10: r.src.psi10, psiNow: r.src.psiNow }, this.cfg.params);
      if (prev.budget !== this.state.budget || prev.prefetch !== this.state.prefetch) for (const fn of this.listeners) fn(this.state, prev);
      return this.state;
    } finally {
      this.ticking = false;
    }
  }

  start(): void {
    if (!this.cfg.enabled || this.timer) return;
    void this.tick().catch(() => undefined);
    this.timer = setInterval(() => void this.tick().catch(() => undefined), this.cfg.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  snapshot(): MemSnapshot {
    return {
      enabled: this.cfg.enabled, mode: this.state.mode, budgetBytes: this.budget, prefetch: this.prefetch, headroomBytes: this.last?.headroom ?? null, psiSome10: this.last?.src.psi10 ?? 0, psiNow: this.last?.src.psiNow,
      hostAvailBytes: this.last?.src.hostAvail, lxcAvailBytes: this.last?.src.lxcAvail, cgroups: this.last?.src.cgroups ?? [], floorBytes: this.cfg.floorBytes, shrinks: this.state.shrinks, updatedAt: this.state.t, errors: this.last?.src.errors.slice(0, 5) ?? [],
    };
  }
}
