// Settings > Setup > Storage and speed: the machine facts the plan is worked out from, the plan running now, the one
// waiting for the updater, and the hand-off. The maths is shared/storage-plan.ts (the installer runs the same file).
// A saved plan goes to the updater as storage.env (its status folder); the updater applies it when nobody is watching
// (it restarts AltMount, rclone and the app) and writes storage-result.json. Without an updater (a hand-made stack) the
// page shows the plan and its estimates but can't apply them.
import { mkdirSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import type { JobProgress } from '../../../shared/progress';
import { readJob } from './jobs';
import { clampPlan, estimate, pinsFromEnv, planEnv, planFromEnv, recommend, type Estimate, type Machine, type Plan } from '../../../shared/storage-plan';

export interface StorageView {
  machine: Machine;
  recommended: Plan;
  /** what runs now (undefined: never set: the services run their defaults) */
  current?: Plan;
  /** saved here, waiting for the updater */
  pending?: { plan: Plan; stuck?: boolean };
  result?: { ok: boolean; detail?: string; at?: number };
  /** the updater is switching over right now (it took the plan off the waiting list) */
  progress?: JobProgress;
  estimates: { recommended: Estimate; current?: Estimate };
  /** an updater runs: Save applies it */
  canApply: boolean;
}

const GIB = 1024 ** 3;

/** free GiB on the disk the caches use (the app's cache folder lives beside them) */
export function freeGb(dir: string): number {
  try {
    const s = statfsSync(dir);
    return (s.bavail * s.bsize) / GIB;
  } catch {
    return 0;
  }
}

function readLine(dir: string, env: NodeJS.ProcessEnv): number | undefined {
  try {
    const r = JSON.parse(readFileSync(join(dir, 'line.json'), 'utf8')) as { mbps?: unknown };
    if (typeof r.mbps === 'number' && r.mbps > 0) return Math.round(r.mbps);
  } catch {
    /* never measured here */
  }
  const n = Number(env.LINE_MBPS);
  return n > 0 ? Math.round(n) : undefined;
}

function readPending(dir: string): StorageView['pending'] {
  try {
    const file = join(dir, 'storage.env');
    const env = Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const plan = planFromEnv(env);
    if (!plan) return undefined;
    // the updater waits for a quiet moment, so only a long wait with nothing playing counts as stuck: 6 h
    return { plan, stuck: Date.now() - statSync(file).mtimeMs > 6 * 3600_000 || undefined };
  } catch {
    return undefined;
  }
}

function readResult(dir: string): StorageView['result'] {
  try {
    const r = JSON.parse(readFileSync(join(dir, 'storage-result.json'), 'utf8')) as { ok?: unknown; detail?: unknown; at?: unknown };
    return { ok: r.ok === true, detail: typeof r.detail === 'string' ? r.detail.slice(0, 160) : undefined, at: typeof r.at === 'number' ? r.at : undefined };
  } catch {
    return undefined;
  }
}

export interface StorageDeps {
  updaterDir: string;
  cacheDir: string;
  /** the updater runs (a home install) */
  canApply: () => boolean;
  /** Usenet connections the server is set to use (Settings > Setup may have changed it) */
  connections: () => number;
  env?: NodeJS.ProcessEnv;
  ramBytes?: number;
}

export function storageView(d: StorageDeps): StorageView {
  const env = d.env ?? process.env;
  const current = planFromEnv(env);
  const pending = readPending(d.updaterDir);
  const progress = pending ? undefined : readJob(d.updaterDir, 'storage');
  // what the caches may hold already counts as available: the recommendation doesn't shrink as they fill
  const held = (pending?.plan ?? current) ? sum(pending?.plan ?? current!) : 0;
  const machine: Machine = {
    freeGb: Math.round(freeGb(d.cacheDir) + held),
    ramGb: Math.round(((d.ramBytes ?? totalmem()) / GIB) * 10) / 10,
    lineMbps: readLine(d.updaterDir, env),
    connections: d.connections(),
    pins: pinsFromEnv(env),
  };
  const recommended = recommend(machine);
  return {
    machine,
    recommended,
    current,
    pending,
    progress,
    result: pending || progress ? undefined : readResult(d.updaterDir),
    estimates: { recommended: estimate(recommended, machine), current: current ? estimate(current, machine) : undefined },
    canApply: d.canApply(),
  };
}

const sum = (p: Plan) => p.openingsGb + p.recentGb + p.streamGb;

/** hand a plan to the updater (kept inside the knobs' limits); returns the plan as saved */
export function queueStorage(d: StorageDeps, raw: unknown): Plan {
  const v = storageView(d);
  const plan = clampPlan(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}, v.current ?? v.recommended);
  mkdirSync(d.updaterDir, { recursive: true });
  const lines = Object.entries(planEnv(plan, v.machine)).map(([k, x]) => `${k}=${x}`);
  writeFileSync(join(d.updaterDir, 'storage.env'), `${lines.join('\n')}\n`, { mode: 0o600 });
  rmSync(join(d.updaterDir, 'storage-result.json'), { force: true });
  return plan;
}

/** the line, measured the way the installer does: 4 downloads side by side for ~6 s from Cloudflare's speed test */
export async function measureLine(d: StorageDeps, f: typeof fetch = fetch, ms = 6000): Promise<number | undefined> {
  const stop = AbortSignal.timeout(ms);
  const t0 = Date.now();
  const one = async (): Promise<number> => {
    let n = 0;
    try {
      // 25 MB pieces, one after another: the test site refuses a single 200 MB one
      while (!stop.aborted) {
        const r = await f('https://speed.cloudflare.com/__down?bytes=25000000', { signal: stop });
        const body = r.ok ? r.body?.getReader() : undefined;
        if (!body) break;
        for (;;) {
          const { done, value } = await body.read();
          if (done) break;
          n += value.byteLength;
        }
      }
    } catch {
      /* the timeout ends it: what arrived counts */
    }
    return n;
  };
  const bytes = (await Promise.all([one(), one(), one(), one()])).reduce((a, b) => a + b, 0);
  const sec = Math.max(1, (Date.now() - t0) / 1000);
  if (bytes < 1_000_000) return undefined;
  const mbps = Math.round((bytes * 8) / sec / 1e6);
  mkdirSync(d.updaterDir, { recursive: true });
  writeFileSync(join(d.updaterDir, 'line.json'), `${JSON.stringify({ mbps, at: Date.now() })}\n`);
  return mbps;
}
