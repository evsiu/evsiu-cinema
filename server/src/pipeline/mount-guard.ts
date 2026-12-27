// Mount sentinel. The library's files are symlinks into the rclone mount of the remote media (WARM_ROOTS / RCLONE_MOUNT_ROOT).
// When that mount is stale or gone (ENOTCONN, EIO, an empty mountpoint) every realpath / stat / read fails, which looks exactly like
// "every file was taken down": acting then (mark failed, delete the file, search again) would wipe a healthy library, and a fresh
// library has fewer than the 5 probed files the outage ratio needs. So BEFORE any heal / verify-demote / proven-demote the sentinel
// must say the mount is alive:
//   1. every mount root is readable and listable (and not empty: an unmounted mountpoint is an empty directory)
//   2. a recently seen good file under it is still statable (a small ring of last-known-good paths; a file that was legitimately
//      deleted drops out of the ring while another one still answers, and entries older than 6 h expire)
// When it fails: do not heal, do not count a strike, log it, retry later.
import { mountFs } from '../playback/mountio';

export interface MountCheck {
  ok: boolean;
  reason?: string;
}

/** what the healer / verifier / proven store ask */
export interface MountSentinel {
  check(): Promise<MountCheck>;
  /** a path that was just read successfully */
  noteGood(path: string): void;
}

export class MountDownError extends Error {
  constructor(readonly reason: string) {
    super(`mount not healthy (${reason}): not touching the library`);
    this.name = 'MountDownError';
  }
}

export interface MountFs {
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<unknown>;
}

export interface MountGuardOpts {
  roots: string[];
  fs?: MountFs;
  now?: () => number;
  /** one fs call may take this long before the mount counts as hung (a stale FUSE mount blocks forever) */
  timeoutMs?: number;
  /** a healthy verdict is reused this long (a failed one is re-checked after failTtlMs) */
  okTtlMs?: number;
  failTtlMs?: number;
  /** an empty mount root is a failure (an unmounted mountpoint is an empty directory); default true */
  requireNonEmpty?: boolean;
  /** how many good paths to remember, and for how long */
  ring?: number;
  goodMaxAgeMs?: number;
  /** survives a restart (optional) */
  persist?: { load(): string[]; save(paths: string[]): void };
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

/** the mount root(s): RCLONE_MOUNT_ROOT, else WARM_ROOTS (the same value vfscache.ts / healer.ts / warm.ts use), else /mnt/remote */
export function mountRootsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.RCLONE_MOUNT_ROOT || env.WARM_ROOTS || '/mnt/remote';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

const realFs: MountFs = mountFs('play');

export class MountGuard implements MountSentinel {
  private good: { path: string; at: number }[] = [];
  private last: { at: number; res: MountCheck } | null = null;
  private inflight: Promise<MountCheck> | null = null;
  /** calls that ran out of time and have still not come back: not asked again until they do (each one holds a thread) */
  private stuck = new Set<string>();
  private fs: MountFs;
  private now: () => number;

  constructor(private o: MountGuardOpts) {
    this.fs = o.fs ?? realFs;
    this.now = o.now ?? Date.now;
    for (const p of o.persist?.load() ?? []) this.good.push({ path: p, at: this.now() });
  }

  noteGood(path: string): void {
    if (!path) return;
    const t = this.now();
    this.good = [{ path, at: t }, ...this.good.filter((g) => g.path !== path)].slice(0, this.o.ring ?? 5);
    try {
      this.o.persist?.save(this.good.map((g) => g.path));
    } catch {
      /* best effort */
    }
  }

  /** an fs call that cannot hang the caller */
  private async timed<T>(call: () => Promise<T>, what: string): Promise<T> {
    if (this.stuck.has(what)) throw new Error(`${what}: still no answer`);
    const p = call();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([p, new Promise<never>((_, rej) => (timer = setTimeout(() => {
        this.stuck.add(what);
        const back = () => void this.stuck.delete(what);
        p.then(back, back);
        rej(new Error(`${what}: timed out`));
      }, this.o.timeoutMs ?? 8000)))]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async run(): Promise<MountCheck> {
    const fail = (reason: string): MountCheck => {
      this.o.log?.('mount guard: mount is not healthy', { reason });
      return { ok: false, reason };
    };
    for (const root of this.o.roots) {
      let names: string[];
      try {
        names = await this.timed(() => this.fs.readdir(root), `list ${root}`);
      } catch (e) {
        return fail(`${root} not listable: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
      }
      if ((this.o.requireNonEmpty ?? true) && names.length === 0) return fail(`${root} is empty (not mounted?)`);
    }
    const t = this.now();
    this.good = this.good.filter((g) => t - g.at < (this.o.goodMaxAgeMs ?? 6 * 3_600_000));
    if (this.good.length) {
      const alive: { path: string; at: number }[] = [];
      let lastErr = '';
      for (const g of this.good) {
        try {
          await this.timed(() => this.fs.stat(g.path), `stat ${g.path}`);
          alive.push(g);
        } catch (e) {
          lastErr = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
        }
      }
      if (!alive.length) return fail(`none of the ${this.good.length} last known good file(s) can be read (${lastErr})`);
      // some answer, some do not: the ones that do not were deleted or replaced, not a dead mount
      if (alive.length !== this.good.length) this.good = alive;
    }
    return { ok: true };
  }

  async check(): Promise<MountCheck> {
    const t = this.now();
    if (this.last && t - this.last.at < (this.last.res.ok ? (this.o.okTtlMs ?? 15_000) : (this.o.failTtlMs ?? 5_000))) return this.last.res;
    if (this.inflight) return this.inflight;
    this.inflight = this.run()
      .catch((e): MountCheck => ({ ok: false, reason: String(e) }))
      .then((res) => {
        this.last = { at: this.now(), res };
        return res;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}
