// Every file call that can land on the mount of the remote media goes through here.
//
// Node runs all its file calls, the look-up of every service's name and the picture resizes on one small pool of threads
// (UV_THREADPOOL_SIZE, server/src/env-first.ts). A read from a mount that has stopped answering keeps its thread for good: nothing in
// Node can call it back. Two plays read with up to six threads at once, so a mount that hung for a moment took the whole pool, and then
// no page, picture or service answered, while /healthz (which needs no thread) still said all was well.
//
// So the mount gets a lane of its own, narrower than the pool: at most `size` calls are ever out, a stuck one keeps its place until it
// really ends, and the threads left over keep the rest of the app going. What a viewer waits for goes ahead of the read-ahead, and the
// last places are for it alone.
import * as fsp from 'node:fs/promises';
import * as fs from 'node:fs';

export type MountPriority = 'play' | 'background';

/** threads of the pool the mount can never take */
const KEEP_FREE = 6;
/** places in the lane only a waiting viewer may take */
const FOR_PLAY = 2;

export class MountLane {
  private out = { play: 0, background: 0 };
  private waiting: Record<MountPriority, (() => void)[]> = { play: [], background: [] };
  constructor(readonly size: number) {}

  get busy(): number {
    return this.out.play + this.out.background;
  }

  /** one call on the mount; it waits for a place first, and holds it until the call has truly ended */
  run<T>(prio: MountPriority, call: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const go = () => {
        this.out[prio]++;
        const free = () => {
          this.out[prio]--;
          this.next();
        };
        call().then(
          (v) => (free(), resolve(v)),
          (e: unknown) => (free(), reject(e as Error)),
        );
      };
      if (this.room(prio)) go();
      else this.waiting[prio].push(go);
    });
  }

  private room(prio: MountPriority): boolean {
    return this.busy < this.size && (prio === 'play' || this.out.background < Math.max(1, this.size - FOR_PLAY));
  }

  private next(): void {
    for (const prio of ['play', 'background'] as const) while (this.waiting[prio].length && this.room(prio)) this.waiting[prio].shift()!();
  }
}

export const laneSize = (env: NodeJS.ProcessEnv = process.env): number => Math.max(2, (Number(env.UV_THREADPOOL_SIZE) || 4) - KEEP_FREE);

const lane = new MountLane(laneSize());

/** the part of a FileHandle the mount's readers use */
export interface MountFile {
  read(buf: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number; buffer: Buffer }>;
  stat(): Promise<fs.Stats>;
  close(): Promise<void>;
}

/** node:fs/promises for paths that can be on the mount */
export function mountFs(prio: MountPriority) {
  return {
    async open(path: string, flags: 'r' = 'r'): Promise<MountFile> {
      const fh = await lane.run(prio, () => fsp.open(path, flags));
      return {
        read: (buf, offset, length, position) => lane.run(prio, () => fh.read(buf, offset, length, position)),
        stat: () => lane.run(prio, () => fh.stat()),
        close: () => lane.run(prio, () => fh.close()),
      };
    },
    stat: (path: string): Promise<fs.Stats> => lane.run(prio, () => fsp.stat(path)),
    lstat: (path: string): Promise<fs.Stats> => lane.run(prio, () => fsp.lstat(path)),
    realpath: (path: string): Promise<string> => lane.run(prio, () => fsp.realpath(path)),
    readdir: (path: string): Promise<string[]> => lane.run(prio, () => fsp.readdir(path)),
    readdirTypes: (path: string): Promise<fs.Dirent[]> => lane.run(prio, () => fsp.readdir(path, { withFileTypes: true })),
    /** a stretch of the file as a stream (both ends included) */
    createReadStream: (path: string, o: { start: number; end: number; highWaterMark?: number }): fs.ReadStream => fs.createReadStream(path, { ...o, fs: streamFs(prio) }),
  };
}

/** the calls a ReadStream makes, each with a place in the lane */
function streamFs(prio: MountPriority) {
  type Done = (err: NodeJS.ErrnoException | null, ...rest: unknown[]) => void;
  const laned = (call: (...a: unknown[]) => void) => (...args: unknown[]) => {
    const done = args.pop() as Done;
    void lane.run(prio, () => new Promise<void>((ended) => call(...args, ((...r: Parameters<Done>) => (ended(), done(...r))) as Done)));
  };
  return {
    open: laned(fs.open as unknown as (...a: unknown[]) => void),
    read: laned(fs.read as unknown as (...a: unknown[]) => void),
    close: laned(fs.close as unknown as (...a: unknown[]) => void),
  } as unknown as typeof fs;
}

/** can this server read the file? A mount that gives no answer in time counts as no, so a viewer never waits on it */
export function readableSoon(path: string, ms = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    const say = (ok: boolean) => (clearTimeout(t), resolve(ok));
    lane.run('play', () => fsp.access(path)).then(() => say(true), () => say(false));
  });
}
