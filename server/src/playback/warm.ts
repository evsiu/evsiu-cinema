// Server-side pre-buffering ("warming").
//
// Files that live on the rclone/NzbDav mount are streamed from Usenet on first read. A browser or TV can only buffer
// tens of MB, so instead the BFF — which mounts the same /mnt/remote read-only — reads the file sequentially from the
// play position ahead of playback. With rclone `--vfs-cache-mode full` every byte read lands in rclone's disk cache,
// so when Jellyfin (and the client) get there it is a local read. The read rate of these warming reads is the
// ingest rate (Usenet → NzbDav → rclone) that smart start plans against, and the bytes actually warmed drive the
// "Start in m:ss" countdown. While warming, ffprobe reads packet sizes of the part already cached (read_intervals)
// so the plan uses the file's real VBR instead of an invented peak.
//
// Bounded: at most `maxJobs` files are warmed at once (others queue), a job never runs more than `cacheMaxBytes`
// ahead of the play position (it waits for progress reports), and stop/cancel aborts the reads. Under memory pressure
// (the memory controller's prefetch switch is off: PSI some ≥ 5 % or below the floor) read-ahead shrinks to
// `pressureAheadSec` of content — enough to keep playing, nothing more.
//
// Round 8, cold start: when a play starts and the end of the file is not local, the last `tailBytes` (MKV Cues + Tags)
// are read at once, in parallel with the sequential read from the start. The player asks for the Cues right after the
// header; without this the Cues fetch only begins then (one more Usenet round trip in series). See SIMULATION.md.
import { byteAtSec, readCueIndex, type CueIndex } from './mkvcues';
import { execFile } from 'node:child_process';
import { mountFs } from './mountio';
import { binPackets, linkPlan, planStart, ThroughputEstimator, type PlanDecision, type PlanInput } from '../../../shared/quality/smartstart';
import { usenetIngestMbps } from '../../../shared/sim/startpath';
import { envPathMap } from '../envparse';

export interface WarmConfig {
  /** local roots the BFF may read (the read-only mount of the remote media), e.g. /mnt/remote */
  roots: string[];
  /** Jellyfin path prefix → local path prefix, when the containers mount it at different places */
  pathMap: [string, string][];
  maxJobs: number;
  chunkBytes: number;
  /** keep warming at most this far ahead of playback (≈ rclone --vfs-cache-max-size minus headroom) */
  cacheMaxBytes: number;
  /** ffprobe binary, or null to skip VBR probing */
  ffprobe: string | null;
  binSec: number;
  /** cold plays: read this many bytes at the end of the file in parallel with the start (0 = off) */
  tailBytes?: number;
  /** read-ahead limit while the memory controller says "no prefetch", in seconds of content */
  pressureAheadSec?: number;
  /**
   * prior for the Usenet ingest rate before the first measurement (Mbps), from the start-path model
   * (shared/sim/startpath.ts usenetIngestMbps for LINE_MBPS and USENET_CONNECTIONS); used when the head is local
   */
  priorMbps?: number;
  /**
   * Whole-title fill: extra readers that, once the read-ahead is `fillAfterSec` of content ahead of the playhead, read the rest
   * of the file (everything not read yet, nearest the playhead first, ahead before behind) so a jump anywhere lands on bytes
   * that are already in rclone's cache instead of a cold Usenet read. A file larger than `fillMaxBytes` gets a window of that
   * size around the playhead (a quarter behind, three quarters ahead). 0 streams = off.
   */
  fillStreams?: number;
  fillMaxBytes?: number;
  fillAfterSec?: number;
  /** a jump pauses the fill this long, so the new position's own reads have the line to themselves */
  fillPauseMs?: number;
  /** a start or jump whose first piece is still not back after `fillPauseMs` keeps the fills held until it is, at most this long */
  fillHoldMaxMs?: number;
  /** a play with no progress report for this long (an app killed without a stop, a script, a long pause) stops filling; the next report restarts it */
  fillIdleMs?: number;
  /** a play that gave no sign of life for this long while a newer play started (left without a stop) reads no further than `fillAfterSec` ahead */
  leftMs?: number;
}

export function warmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): WarmConfig {
  return {
    roots: (env.WARM_ROOTS ?? '/mnt/remote').split(',').map((s) => s.trim()).filter(Boolean),
    pathMap: envPathMap(env.WARM_PATH_MAP),
    maxJobs: Number(env.WARM_MAX_JOBS ?? 2),
    chunkBytes: Number(env.WARM_CHUNK_MB ?? 8) * 1024 * 1024,
    cacheMaxBytes: Number(env.VFS_CACHE_MAX_GB ?? 200) * 1e9 * 0.8,
    ffprobe: env.FFPROBE === 'off' ? null : env.FFPROBE ?? 'ffprobe',
    binSec: 2,
    tailBytes: Number(env.WARM_TAIL_MB ?? 2) * 1024 * 1024,
    pressureAheadSec: Number(env.WARM_PRESSURE_AHEAD_SEC ?? 120),
    fillStreams: Number(env.WARM_FILL_STREAMS ?? 2),
    fillMaxBytes: fillBudgetBytes(env),
    fillAfterSec: Number(env.WARM_FILL_AFTER_SEC ?? 90),
    fillPauseMs: Number(env.WARM_FILL_PAUSE_SEC ?? 10) * 1000,
    fillHoldMaxMs: Number(env.WARM_FILL_HOLD_MAX_SEC ?? 30) * 1000,
    fillIdleMs: Number(env.WARM_FILL_IDLE_MIN ?? 10) * 60_000,
    leftMs: Number(env.WARM_LEFT_SEC ?? 60) * 1000,
    // the model says ~170 Mbps; the NAS measured 48-67 Mbps for one cold stream and no gain from more (2026-10-31), so the
    // starting estimate (used until the first real measurement) is capped: a too-hopeful prior starts playback early and stalls
    priorMbps: Math.min(usenetIngestMbps(Number(env.LINE_MBPS ?? 223) * 0.8, { conns: Number(env.USENET_CONNECTIONS ?? 20) }), Number(env.WARM_PRIOR_CAP_MBPS ?? 60)),
  };
}

/**
 * The whole-title fill's window: WARM_FILL_MAX_GB, but never more than WARM_FILL_CACHE_SHARE (default a quarter) of rclone's cache
 * (VFS_CACHE_MAX_GB). rclone evicts the least recently used FILE when its cache is full, so a fill bigger than that pushes out
 * whole other titles: 12 Dec, The Odyssey held 35 of the 60 GB and the Lanterns pilot, evicted 90 minutes before Edison pressed
 * Play, started cold in 14.6 s.
 */
export function fillBudgetBytes(env: NodeJS.ProcessEnv = process.env): number {
  const max = Number(env.WARM_FILL_MAX_GB ?? 24) * 1e9;
  const cache = Number(env.VFS_CACHE_MAX_GB ?? 200) * 1e9;
  const share = Number(env.WARM_FILL_CACHE_SHARE ?? 0.25);
  if (!(cache > 0) || !(share > 0)) return max;
  return Math.min(max, Math.floor(cache * Math.min(1, share)));
}

/** the share of the (already capped) ingest prior a "play now" answer may rely on before anything is measured */
export const PROVISIONAL_PRIOR_SHARE = 0.5;

/** a plan made from the prior alone: only a "plays now at full quality" verdict is returned (otherwise null = keep measuring) */
export function provisionalPlay(priorMbps: number | undefined, planFor: (rIngest: number | undefined) => PlanDecision): PlanDecision | null {
  if (!priorMbps || !(priorMbps > 0)) return null;
  const p = planFor(priorMbps * PROVISIONAL_PRIOR_SHARE);
  return p.mode === 'now' ? p : null;
}

/** at most this much content is measured packet by packet for the start plan */
const PROBE_MAX_SEC = 900;

/** no progress report for this long (the players send one every 10 s): the bytes a direct play takes stand in for them */
const REPORTS_GONE_MS = 45_000;

export type WarmState = 'local' | 'queued' | 'warming' | 'done' | 'error' | 'cancelled';

export interface WarmJobInput {
  /** the file path as Jellyfin reports it (MediaSource.Path) */
  path: string;
  sizeBytes: number;
  durationSec: number;
  startSec: number;
  avgMbps: number;
  /** client link (Mbps) and link-layer cap, for the plan */
  rClient?: number;
  capMbps?: number;
  /** a converted play: what is sent at most (Mbps); the link is judged against this, not against the file */
  sentMbps?: number;
  clientBufferBytes?: number;
  /** bytes from the start position that are already local (RAM head store) */
  localBytes?: number;
  /** the end of the file is local (head store tail): no parallel Cues read */
  tailLocal?: boolean;
  /** no whole-title fill (a test play, PlayOptions.probe): only the read-ahead runs */
  noFill?: boolean;
}

export interface WarmStatus {
  id: string;
  state: WarmState;
  sizeBytes: number;
  startByte: number;
  /** contiguous bytes read ahead of the play start */
  warmedBytes: number;
  ingestMbps: number | null;
  bins: number[];
  binSec: number;
  /** null while the ingest rate is still being measured */
  plan: PlanDecision | null;
  /** seconds until the head start is in the cache at the current rate */
  etaSec: number | null;
  ready: boolean;
  error?: string;
  /** the parallel Cues read of a cold play: ms it took, or null while running / not done */
  tailWarmMs?: number | null;
}

interface Job {
  id: string;
  input: WarmJobInput;
  local?: string;
  state: WarmState;
  startByte: number;
  offset: number;
  playedByte: number;
  /** the same playhead in seconds. Kept, not worked back from playedByte: with the keyframe index that byte doesn't follow the average bitrate */
  playedSec: number;
  est: ThroughputEstimator;
  bins: number[];
  probedToSec: number;
  probing: boolean;
  abort: AbortController;
  error?: string;
  startedAt: number;
  tailWarmMs?: number | null;
  /** byte ranges this job has read (or found local), merged and sorted: a seek lands in one of them or outside all of them */
  ranges: [number, number][];
  /** wakes the job out of its "far enough ahead" sleep (a position report / a seek) */
  wake?: () => void;
  /** whole-title fill: running, reads in flight (so two readers never take the same stretch), bytes read, last jump */
  filling?: boolean;
  fillInflight: [number, number][];
  /** the fill reads in flight (each can be cut short when a play needs the line: Warmer.preempt) */
  fillReads: Set<AbortController>;
  /** the read-ahead's read in flight: a jump cuts it short (it is reading the old stretch) */
  aheadRead?: AbortController;
  /** the read at the spot the viewer's finger rests on (aim) */
  aimRead?: AbortController;
  filled: number;
  /** when the last progress report came (0 = none yet: the play's start counts) */
  reportedAt: number;
  /** when the player last asked for a piece (0 = never) */
  askedAt: number;
  /** when the player's own file read (direct play) last took bytes (0 = never) */
  tookAt: number;
  /** the file's keyframe index (MKV Cues): where a moment sits on disk; until it is read (or for other files) the average bitrate places it */
  cues?: CueIndex;
  jumpedAt: number;
  /** when this play last started or jumped and took the line (0 = never): the fills hold until its first piece is back */
  holdAt: number;
  /** when the first picture piece after `holdAt` came back (0 = not yet): its next picture request shows it */
  servedAt: number;
  /** the first picture piece asked for after `holdAt` (-1 = none yet) */
  holdSec: number;
}

const { open } = mountFs('background');
/** what a jump waits for goes first */
const forPlay = mountFs('play');

/** read `length` bytes at `offset` (short at the end of the file) */
async function defaultReadBytes(path: string, offset: number, length: number): Promise<Buffer> {
  const fh = await forPlay.open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

type Reader = (path: string, offset: number, length: number, signal: AbortSignal) => Promise<number>;
type Prober = (path: string, fromSec: number, durSec: number) => Promise<{ t: number; bytes: number }[]>;

/** add [a, b) to a sorted, merged list of ranges (at most 48 kept: the oldest-first ones drop) */
export function addRange(r: [number, number][], a: number, b: number): [number, number][] {
  if (b <= a) return r;
  const out: [number, number][] = [];
  let lo = a;
  let hi = b;
  for (const x of r) {
    if (x[1] < lo || x[0] > hi) out.push(x);
    else {
      lo = Math.min(lo, x[0]);
      hi = Math.max(hi, x[1]);
    }
  }
  out.push([lo, hi]);
  out.sort((p, q) => p[0] - q[0]);
  return out.length > 48 ? out.slice(out.length - 48) : out;
}

/** where reading should continue for a playhead at `played`: the end of the range holding it, else the playhead itself (aligned down) */
export function resumeFrom(r: [number, number][], played: number, align: number): number {
  for (const x of r) if (played >= x[0] && played < x[1]) return x[1];
  return Math.max(0, Math.floor(played / align) * align);
}

/** how far ahead of the playhead a media request may be and still be the player's own buffering (hls.js / Media3 hold up to ~150 s) */
const JUMP_AHEAD_SEC = 180;

/** how much film is read at a spot the viewer aims at, and the most it may be */
const AIM_SEC = 10;
const AIM_MAX_BYTES = 64e6;

export class Warmer {
  private jobs = new Map<string, Job>();
  /** last measured ingest rate (any job), used as the starting estimate for the next play for 10 min */
  private recent: { mbps: number; at: number } | null = null;
  private running = 0;
  private queue: Job[] = [];
  private mem: { readonly prefetch: boolean } | null = null;
  /** every fill (all plays) waits until then: a play is starting or jumping and needs the line to itself */
  private quietUntil = 0;
  /** background reads hold until then: somebody waits for a new title (see hush) */
  private hushUntil = 0;
  /** the play the quiet is for (its own fill follows its own rules: fillAfterSec at the start, fillPauseMs after a jump) */
  private quietFor: Job | null = null;

  constructor(private cfg: WarmConfig, private deps: { read?: Reader; probe?: Prober; now?: () => number; readBytes?: (path: string, offset: number, length: number) => Promise<Buffer> } = {}) {}

  /** resume windows already read (or being read) recently: "path@32MiB-bucket" → ms epoch, so a title that is focused again isn't re-read */
  private windows = new Map<string, number>();
  private windowsRunning = 0;

  /**
   * Resume window: read ~`seconds` of content around the point a profile will resume from, so rclone's cache holds it
   * (NVMe) before Play. The head store only holds the START of a file; a resume at 41:00 otherwise starts cold, and a
   * cold random read on Usenet costs 1.3-3 s to the first byte (measured on the NAS, 2026-10-31). One window at a time,
   * bounded (`maxBytes`), at most once per 32 MiB bucket per 10 minutes, skipped under memory pressure and when the
   * point is in the first minute (the head store has it). Never throws. Returns the bytes read.
   */
  async prefetchWindow(path: string, input: { sizeBytes: number; durationSec: number; resumeSec: number; avgMbps: number }, opts: { seconds?: number; maxBytes?: number; timeoutMs?: number } = {}): Promise<number> {
    try {
      if (input.resumeSec < 60 || input.durationSec <= 0 || input.sizeBytes <= 0) return 0;
      if (this.mem && !this.mem.prefetch) return 0;
      if (this.windowsRunning >= 1) return 0;
      const local = await this.localPath(path);
      if (!local) return 0;
      const bytesPerSec = Math.max(1, (input.avgMbps * 1e6) / 8);
      const len = Math.floor(Math.min(opts.maxBytes ?? 96 * 1024 * 1024, Math.max(16 * 1024 * 1024, bytesPerSec * (opts.seconds ?? 30))));
      // a little before the point (a player seeks to the nearest keyframe / segment), proportional to the file
      const start = Math.max(0, Math.floor(input.sizeBytes * (input.resumeSec / input.durationSec) - input.sizeBytes * 0.005));
      const key = `${local}@${Math.floor(start / (32 * 1024 * 1024))}`;
      const now = this.now();
      for (const [k, at] of this.windows) if (now - at > 600_000) this.windows.delete(k);
      if (this.windows.has(key)) return 0;
      this.windows.set(key, now);
      this.windowsRunning++;
      const read: Reader = this.deps.read ?? defaultRead;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 25_000);
      timer.unref?.();
      let done = 0;
      // the window's reads are real Usenet reads too: their rate is the line's rate a Play right after this focus will see
      const est = new ThroughputEstimator(0.35, 256 * 1024);
      try {
        while (done < len && !ac.signal.aborted) {
          const t0 = this.now();
          const n = await read(local, start + done, Math.min(this.cfg.chunkBytes, len - done), ac.signal);
          if (n <= 0) break;
          est.add(n, Math.max(1, this.now() - t0));
          if (est.count >= 2 && est.mbps) this.recent = { mbps: est.mbps, at: this.now() };
          done += n;
        }
      } finally {
        clearTimeout(timer);
        this.windowsRunning--;
      }
      return done;
    } catch {
      return 0;
    }
  }

  /** follow the memory controller's prefetch switch (server/src/playback/memctl.ts) */
  setMemory(mem: { readonly prefetch: boolean } | null): void {
    this.mem = mem;
  }

  /** Map a Jellyfin path to the local mount; null when the file isn't on a remote root (nothing to warm). */
  async localPath(path: string): Promise<string | null> {
    let p = path;
    for (const [from, to] of this.cfg.pathMap) if (p.startsWith(from)) p = to + p.slice(from.length);
    if (p.includes('\0') || p.split('/').includes('..')) return null;
    let real: string;
    try {
      real = await forPlay.realpath(p);
    } catch {
      return null;
    }
    return this.cfg.roots.some((r) => real === r || real.startsWith(r.endsWith('/') ? r : `${r}/`)) ? real : null;
  }

  async start(id: string, input: WarmJobInput): Promise<WarmStatus> {
    this.stop(id);
    const startByte = Math.max(0, Math.floor(input.sizeBytes * (input.startSec / Math.max(1, input.durationSec)) - input.sizeBytes * 0.005));
    // bytes already local (RAM head store) are not read again: warming starts where they end
    const localEnd = startByte + Math.max(0, input.localBytes ?? 0);
    const job: Job = {
      id, input, state: 'queued', startByte, offset: Math.min(input.sizeBytes, localEnd), playedByte: startByte, playedSec: input.startSec, est: new ThroughputEstimator(0.35, 256 * 1024),
      bins: [], probedToSec: input.startSec, probing: false, abort: new AbortController(), startedAt: this.now(), fillInflight: [], fillReads: new Set(), filled: 0, reportedAt: 0, askedAt: 0, tookAt: 0, jumpedAt: 0, holdAt: 0, servedAt: 0, holdSec: -1,
      ranges: localEnd > startByte ? [[startByte, Math.min(input.sizeBytes, localEnd)]] : [],
    };
    this.jobs.set(id, job);
    // a play starting: its first pieces are cold Usenet reads, so every other play's whole-title fill gets out of the way
    this.preempt(job);
    const local = await this.localPath(input.path);
    if (!local) job.state = 'local';
    else {
      job.local = local;
      // the Cues: not subject to the job queue — the player blocks on them right after the header
      const tail = Math.min(this.cfg.tailBytes ?? 0, Math.max(0, input.sizeBytes - localEnd));
      if (tail > 0 && !input.tailLocal) void this.readTail(job, tail);
      if (/\.(mkv|mka|webm)$/i.test(local)) void this.loadCues(job);
      this.queue.push(job);
      this.pump();
    }
    return this.status(id)!;
  }

  private async loadCues(job: Job): Promise<void> {
    const readBytes = this.deps.readBytes ?? defaultReadBytes;
    try {
      const idx = await readCueIndex((off, len) => readBytes(job.local!, off, len), job.input.sizeBytes);
      if (idx && !job.abort.signal.aborted) job.cues = idx;
    } catch {
      /* no index: the average bitrate keeps placing jumps */
    }
  }

  /** the byte playback of `sec` reads first: the keyframe before it (Cues), else the average-bitrate estimate */
  private byteOf(job: Job, sec: number): number {
    if (job.cues) return byteAtSec(job.cues, sec);
    return Math.floor(job.input.sizeBytes * (sec / Math.max(1, job.input.durationSec)));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private pump() {
    while (this.running < this.cfg.maxJobs && this.queue.length) {
      const job = this.queue.shift()!;
      if (job.state !== 'queued') continue;
      this.running++;
      job.state = 'warming';
      void this.run(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private async readTail(job: Job, bytes: number): Promise<void> {
    const read: Reader = this.deps.read ?? defaultRead;
    const t0 = this.now();
    job.tailWarmMs = null;
    try {
      await read(job.local!, job.input.sizeBytes - bytes, bytes, job.abort.signal);
      if (!job.abort.signal.aborted) job.tailWarmMs = this.now() - t0;
    } catch {
      /* the player's own read fetches it */
    }
  }

  /**
   * Chunk size follows the measured rate: a read costs one cold round trip (1.3-3 s from Usenet) plus bytes / rate, so a slow
   * link wants short reads (a seek or a stop is noticed within about a second) and a fast one long reads (the round trip is
   * amortised). About 1.2 s of data per read, between half and four times the configured chunk; the configured size is used until a rate is known.
   */
  private chunkFor(job: Job): number {
    const mbps = job.est.count >= 2 ? job.est.mbps : null;
    if (!mbps) return this.cfg.chunkBytes;
    const want = Math.floor(((mbps * 1e6) / 8) * 1.2);
    // within a factor of the configured size either way: the knob stays the knob, the rate only tunes it
    return Math.max(Math.floor(this.cfg.chunkBytes / 2), Math.min(this.cfg.chunkBytes * 4, want));
  }

  /** how far ahead of playback a job may read right now */
  private aheadLimit(job: Job): number {
    if (this.mem && !this.mem.prefetch) return Math.min(this.cfg.cacheMaxBytes, ((job.input.avgMbps * 1e6) / 8) * (this.cfg.pressureAheadSec ?? 120));
    return this.cfg.cacheMaxBytes;
  }

  /** the read-ahead holds at least `fillAfterSec` of content in front of the playhead */
  private comfortable(job: Job): boolean {
    return (job.offset - job.playedByte) / Math.max(1, (job.input.avgMbps * 1e6) / 8) >= (this.cfg.fillAfterSec ?? 90);
  }

  /** the last sign that somebody is watching this play: its start, a report, a piece asked for, bytes of the file taken */
  private aliveAt(job: Job): number {
    return Math.max(job.startedAt, job.reportedAt, job.askedAt, job.tookAt);
  }

  /**
   * Left without a stop: silent for `leftMs` while a play that started after its last sign of life runs. 22 Dec: The Batman, left for
   * Lanterns on the Fire TV with no stop, went on reading at full line speed beside it, up to the 48 GB the cache may hold ahead.
   * A paused play somebody comes back to reports again and carries on.
   */
  private left(job: Job): boolean {
    const at = this.aliveAt(job);
    if (this.now() - at < (this.cfg.leftMs ?? 60_000)) return false;
    for (const j of this.jobs.values()) if (j !== job && j.startedAt > at) return true;
    return false;
  }

  /** the read-ahead gives way: another play is starting or jumping, or nobody watches this one any more */
  private mustYield(job: Job): boolean {
    if (this.hushUntil > this.now()) return true;
    if (job !== this.quietFor && (this.quietFor ? this.holdLeft(this.quietFor) : this.quietUntil - this.now()) > 0) return true;
    return this.left(job) || this.now() - this.aliveAt(job) > (this.cfg.fillIdleMs ?? 600_000);
  }

  private async run(job: Job): Promise<void> {
    const read: Reader = this.deps.read ?? defaultRead;
    void this.fill(job);
    try {
      while (job.offset < job.input.sizeBytes && !job.abort.signal.aborted) {
        // don't run further ahead of playback than the cache can hold
        if (job.offset - job.playedByte > this.aheadLimit(job)) {
          await pause(job.abort.signal, 1000, (wake) => (job.wake = wake));
          job.wake = undefined;
          continue;
        }
        // far enough ahead for now, and the line is wanted elsewhere (or nobody is watching this one any more)
        if (this.comfortable(job) && this.mustYield(job)) {
          await pause(job.abort.signal, 1000, (wake) => (job.wake = wake));
          job.wake = undefined;
          continue;
        }
        // already read (an earlier stretch, or a seek that landed inside one): jump over it
        const cov = job.ranges.find((x) => job.offset >= x[0] && job.offset < x[1]);
        if (cov) {
          job.offset = cov[1];
          continue;
        }
        const at = job.offset;
        // never a long read past what the cache may hold ahead of the playhead: the room left (at least one configured chunk)
        const room = Math.max(this.cfg.chunkBytes, this.aheadLimit(job) - (at - job.playedByte));
        const len = Math.min(this.chunkFor(job), room, job.input.sizeBytes - at, nextStart(job.ranges, at) - at);
        const t0 = this.now();
        const ac = linked(job.abort.signal);
        job.aheadRead = ac;
        let n: number;
        try {
          n = await read(job.local!, at, len, ac.signal);
        } finally {
          ac.release();
          if (job.aheadRead === ac) job.aheadRead = undefined;
        }
        // a jump cut this read short: keep what arrived, then carry on from the new frontier
        if (ac.signal.aborted && !job.abort.signal.aborted) {
          if (n > 0) job.ranges = addRange(job.ranges, at, at + n);
          continue;
        }
        job.est.add(n, Math.max(1, this.now() - t0));
        if (job.est.count >= 2 && job.est.mbps) this.recent = { mbps: job.est.mbps, at: this.now() };
        if (n <= 0) break;
        job.ranges = addRange(job.ranges, at, at + n);
        // a seek may have moved the frontier while this chunk was in flight: only advance it if it is still where this read started
        if (job.offset === at) job.offset = at + n;
        void this.maybeProbe(job);
      }
      if (job.state === 'warming') job.state = job.abort.signal.aborted ? 'cancelled' : 'done';
    } catch (e) {
      if (job.abort.signal.aborted) job.state = 'cancelled';
      else {
        job.state = 'error';
        job.error = (e as Error).message;
      }
    }
  }

  /** Probe packet sizes for the newly cached stretch (≥ 60 s of content at a time). */
  private async maybeProbe(job: Job): Promise<void> {
    const prober = this.deps.probe ?? (this.cfg.ffprobe ? ffprobePackets(this.cfg.ffprobe) : null);
    // the bins describe the stretch from the start position on, for the start plan: after a jump they serve nothing, and the
    // read-ahead's offset then sits past a gap, which the probe read as cached (10 Dec: ffprobe pulled up to 407 MB of uncached
    // Usenet data around the jump target while the player waited)
    // once the picture runs the plan is made: probing on read every byte of a film twice (22 Dec: 1 GB in 15 s off the disk)
    if (!prober || job.probing || job.jumpedAt || job.reportedAt || job.probedToSec - job.input.startSec >= PROBE_MAX_SEC) return;
    const bytesPerSec = Math.max(1, (job.input.avgMbps * 1e6) / 8);
    const fromByte = job.startByte + Math.max(0, job.probedToSec - job.input.startSec) * bytesPerSec;
    // only the stretch actually held: the range that contains the next byte to probe
    const held = job.ranges.find((x) => fromByte >= x[0] && fromByte < x[1]);
    if (!held) return;
    const cachedToSec = held[1] >= job.input.sizeBytes ? job.input.durationSec : Math.min(job.input.durationSec, job.input.startSec + (held[1] - job.startByte) / bytesPerSec);
    const span = Math.floor((cachedToSec - job.probedToSec) / this.cfg.binSec) * this.cfg.binSec;
    if (span < 60 && cachedToSec < job.input.durationSec) return;
    if (span <= 0) return;
    job.probing = true;
    try {
      const from = job.probedToSec;
      const pk = await prober(job.local!, from, span);
      job.bins.push(...binPackets(pk, from, this.cfg.binSec, from + span));
      job.probedToSec = from + span;
    } catch {
      /* ffprobe missing or failed: the plan keeps using the average */
    } finally {
      job.probing = false;
    }
  }

  /** the stretch the whole-title fill covers: the whole file, or a window of `fillMaxBytes` around the playhead */
  private fillRegion(job: Job): [number, number] {
    const size = job.input.sizeBytes;
    const budget = this.cfg.fillMaxBytes ?? Infinity;
    if (size <= budget) return [0, size];
    const lo = Math.max(0, Math.min(size - budget, job.playedByte - Math.floor(budget / 4)));
    return [lo, lo + budget];
  }

  /** the next stretch for a fill reader: the uncovered byte nearest the playhead (ahead first), never what the read-ahead is about to read */
  nextFill(job: Job): [number, number] | null {
    const [lo, hi] = this.fillRegion(job);
    const chunk = this.cfg.chunkBytes * 4;
    let taken = job.ranges;
    for (const x of job.fillInflight) taken = addRange(taken, x[0], x[1]);
    // the read-ahead's own next stretch
    if (job.state === 'warming' && job.offset < job.input.sizeBytes) taken = addRange(taken, job.offset, Math.min(job.input.sizeBytes, job.offset + chunk * 2));
    const gaps: [number, number][] = [];
    let at = lo;
    for (const x of taken) {
      if (x[1] <= at) continue;
      if (x[0] >= hi) break;
      if (x[0] > at) gaps.push([at, Math.min(x[0], hi)]);
      at = Math.max(at, x[1]);
    }
    if (at < hi) gaps.push([at, hi]);
    if (!gaps.length) return null;
    const p = job.playedByte;
    const ahead = gaps.filter((g) => g[1] > p).sort((a, b) => Math.max(a[0], p) - Math.max(b[0], p));
    if (ahead.length) {
      const g = ahead[0];
      const a = Math.max(g[0], Math.min(p, g[1] - 1));
      return [a, Math.min(g[1], a + chunk)];
    }
    // only behind the playhead is left: the stretch just before it first
    const g = gaps.sort((a, b) => b[1] - a[1])[0];
    return [Math.max(g[0], g[1] - chunk), g[1]];
  }

  /** how long a fill reader waits before its next read; 0 = go, null = the fill is finished */
  private fillWait(job: Job): number | null {
    if (job.abort.signal.aborted) return null;
    // nobody is reporting this play any more (no stop came: Night at the Museum 2 was filled to the last byte 11 min after its
    // script ended, 10 Dec, evicting other titles from the 60 GB cache)
    if (this.now() - this.aliveAt(job) > (this.cfg.fillIdleMs ?? 600_000)) return null;
    if (this.left(job) || this.hushUntil > this.now()) return 1000;
    // memory pressure: no fill at all, the read-ahead alone keeps playback going
    if (this.mem && !this.mem.prefetch) return 2000;
    const pause = job.jumpedAt && job.holdAt === job.jumpedAt ? this.holdLeft(job) : 0;
    if (pause > 0) return pause;
    if (job !== this.quietFor) {
      const quiet = this.quietFor ? this.holdLeft(this.quietFor) : this.quietUntil - this.now();
      if (quiet > 0) return Math.min(quiet, 1000);
    }
    if (job.state === 'warming') {
      const bytesPerSec = Math.max(1, (job.input.avgMbps * 1e6) / 8);
      if ((job.offset - job.playedByte) / bytesPerSec < (this.cfg.fillAfterSec ?? 90)) return 1000;
    }
    return 0;
  }

  /** Whole-title fill (see WarmConfig.fillStreams): `fillStreams` readers until every byte of the region has been read once. */
  private async fill(job: Job): Promise<void> {
    if (job.filling || job.input.noFill || !(this.cfg.fillStreams && this.cfg.fillStreams > 0) || !job.local) return;
    job.filling = true;
    const read: Reader = this.deps.read ?? defaultRead;
    const worker = async () => {
      for (;;) {
        const wait = this.fillWait(job);
        if (wait === null) return;
        if (wait > 0) {
          await pause(job.abort.signal, Math.min(wait, 2000));
          continue;
        }
        const next = this.nextFill(job);
        if (!next) return;
        const claim: [number, number] = next;
        job.fillInflight.push(claim);
        let n = 0;
        const ac = linked(job.abort.signal);
        job.fillReads.add(ac);
        try {
          n = await read(job.local!, claim[0], claim[1] - claim[0], ac.signal);
        } catch {
          n = 0;
        } finally {
          ac.release();
          job.fillReads.delete(ac);
          job.fillInflight = job.fillInflight.filter((x) => x !== claim);
        }
        // cut short for a play that needed the line (Warmer.preempt): keep what arrived and wait for the quiet to end
        if (ac.signal.aborted && !job.abort.signal.aborted) {
          if (n > 0) {
            job.ranges = addRange(job.ranges, claim[0], claim[0] + n);
            job.filled += n;
          }
          continue;
        }
        if (n <= 0) return;
        job.ranges = addRange(job.ranges, claim[0], claim[0] + n);
        job.filled += n;
      }
    };
    try {
      await Promise.all(Array.from({ length: this.cfg.fillStreams }, () => worker()));
    } finally {
      job.filling = false;
    }
  }

  /** where the warmer places the playhead in the file (diagnostics, tests) */
  playheadByte(id: string): number | undefined {
    return this.jobs.get(id)?.playedByte;
  }

  /** bytes the whole-title fill has read for a play (diagnostics, tests) */
  filledBytes(id: string): number {
    return this.jobs.get(id)?.filled ?? 0;
  }

  /**
   * A media request for `sec` reached the stream proxy. The player's own report of a jump comes only after the jump's data
   * has arrived (the web player reports 0.7 s after 'seeked', else on its 10 s tick: 1.2-6.5 s late on 10 Dec), so the
   * read-ahead and fill kept pulling the old stretch while the new one waited. A request far from the playhead is the jump:
   * treat it as the report. Requests just ahead of the playhead are the player's normal buffering and change nothing.
   */
  requestAt(id: string, sec: number, picture = false): void {
    const j = this.jobs.get(id);
    if (!j || !Number.isFinite(sec) || sec < 0) return;
    j.askedAt = this.now();
    const ahead = sec - j.playedSec;
    if (ahead < -5 || ahead > JUMP_AHEAD_SEC) this.position(id, sec);
    // the player asks for the next picture piece once the first one is in: the start or jump is served, the fills may go on
    if (picture && j.holdAt && !j.servedAt) {
      if (j.holdSec < 0) j.holdSec = sec;
      else if (sec > j.holdSec + 0.5) j.servedAt = this.now();
    }
  }

  /**
   * A direct play took the file up to `byte` in one response that has been flowing for a while. It keeps the play alive, and stands in for
   * the position while the player sends no reports: 22 Dec, the page behind the Zidoo's native player was gone, so no report came for whole
   * films, and a read-ahead that trusts reports alone would have stopped `fillAfterSec` past the start while the film ran on.
   */
  took(id: string, byte: number): void {
    const j = this.jobs.get(id);
    if (!j || !Number.isFinite(byte) || byte < 0) return;
    j.tookAt = this.now();
    if (this.now() - Math.max(j.startedAt, j.reportedAt) < REPORTS_GONE_MS) return;
    this.moveTo(j, byte, (byte * 8) / Math.max(1, j.input.avgMbps * 1e6));
  }

  /**
   * Somebody waits for a new title: its availability check and first reads need the line, so every fill, and every read-ahead that is
   * `fillAfterSec` ahead, holds for `ms`. 22 Dec, The Odyssey: the check of its first copy timed out three times (60 s) beside two
   * read-aheads at full line speed. A play with less in hand is never held.
   */
  hush(ms: number): void {
    const fresh = this.hushUntil <= this.now();
    this.hushUntil = Math.max(this.hushUntil, this.now() + ms);
    if (!fresh) return;
    for (const j of this.jobs.values()) {
      for (const ac of j.fillReads) ac.abort();
      if (this.comfortable(j)) j.aheadRead?.abort();
    }
  }

  /**
   * The viewer holds the bar on a spot and has not let go yet: read the film there now, so the seconds a part nobody loaded takes to
   * arrive start before the skip does (24 Dec: 2.5-11 s cold). One spot at a time, a few seconds of film; the play position and the
   * read-ahead stay where they are until the player really jumps. Never throws; the bytes read.
   */
  async aim(id: string, sec: number): Promise<number> {
    const j = this.jobs.get(id);
    if (!j?.local || j.state === 'local' || !Number.isFinite(sec) || sec < 0 || sec >= j.input.durationSec) return 0;
    if (this.mem && !this.mem.prefetch) return 0;
    // the player starts at the piece (3 s) around the spot; without a keyframe index the byte is a guess, so it starts a little earlier
    const from = Math.max(0, this.byteOf(j, Math.max(0, sec - 3)) - (j.cues ? 0 : 4e6));
    const start = j.ranges.some((x) => from >= x[0] && from < x[1]) ? resumeFrom(j.ranges, from, 1) : from;
    const end = Math.min(j.input.sizeBytes, from + Math.min(AIM_MAX_BYTES, Math.max(8e6, ((j.input.avgMbps * 1e6) / 8) * AIM_SEC)));
    j.aimRead?.abort();
    if (start >= end) return 0;
    const ac = linked(j.abort.signal);
    j.aimRead = ac;
    // the whole-title fills are background work: they leave the line to this
    if (this.quietFor && this.holdLeft(this.quietFor) <= 0) this.quietFor = null;
    this.quietUntil = Math.max(this.quietUntil, this.now() + 3000);
    for (const x of this.jobs.values()) for (const r of x.fillReads) r.abort();
    const read: Reader = this.deps.read ?? defaultRead;
    let at = start;
    try {
      while (at < end && !ac.signal.aborted) {
        const n = await read(j.local, at, Math.min(2 * 1024 * 1024, end - at), ac.signal);
        if (n <= 0) break;
        j.ranges = addRange(j.ranges, at, at + n);
        at += n;
      }
    } catch {
      /* a head start only: the skip itself still reads what it needs */
    } finally {
      ac.release();
      if (j.aimRead === ac) j.aimRead = undefined;
    }
    return at - start;
  }

  /** Progress reports move the play position (warming may then run further ahead). */
  position(id: string, positionSec: number): void {
    const j = this.jobs.get(id);
    if (!j) return;
    j.reportedAt = this.now();
    this.moveTo(j, this.byteOf(j, positionSec), positionSec);
  }

  private moveTo(j: Job, played: number, positionSec: number): void {
    // forward progress never moves the playhead behind the start, but a real seek BACK before it must (the read-ahead follows it there)
    const before = j.playedByte;
    j.playedByte = Math.max(0, played);
    j.playedSec = Math.max(0, positionSec);
    j.wake?.();
    const jumped = Math.abs(j.playedByte - before) > Math.max(48 * 1024 * 1024, ((j.input.avgMbps * 1e6) / 8) * 45);
    if (jumped) {
      // the read in flight is the old stretch: stop it, and stop every fill (this play's and the others') so the new spot's
      // cold reads have the line to themselves (12 Dec: a 16 MB cold read took 4-8 s beside two fills, jumps 4-7 s)
      j.aheadRead?.abort();
      this.preempt(j);
      // the same instant as the hold (fillWait matches the two): read apart, a clock tick between them let this play's own
      // fill run straight through its jump (13 Dec, warm-preempt test failing about 1 run in 5)
      j.jumpedAt = j.holdAt;
    }
    // a big file's fill window follows the playhead, and a fill that stopped while nobody reported goes on: start it again (a running one is left alone)
    void this.fill(j);
    if (!jumped && j.playedByte >= j.startByte) return;
    // a jump (either way): keep reading just beyond the playhead's covered stretch instead of where the old position left off
    const next = resumeFrom(j.ranges, j.playedByte, this.cfg.chunkBytes);
    if (next >= j.input.sizeBytes) return;
    j.offset = next;
    if (j.local && (j.state === 'done' || j.state === 'error')) {
      j.state = 'queued';
      this.queue.push(j);
      this.pump();
    }
  }

  /**
   * A play is starting or jumping: its next pieces are cold Usenet reads that the picture waits for. Every whole-title fill (all
   * plays) stops its reads in flight and waits `fillPauseMs`; the fills are background work and pick up where they left off.
   */
  preempt(by?: Job): void {
    this.quietUntil = this.now() + (this.cfg.fillPauseMs ?? 10_000);
    this.quietFor = by ?? null;
    if (by) {
      by.holdAt = this.now();
      by.servedAt = 0;
      by.holdSec = -1;
    }
    for (const j of this.jobs.values()) {
      for (const ac of j.fillReads) ac.abort();
      // another play's read-ahead gives way too once it has enough in hand (it could hold the line up to the whole cache ahead)
      if (by && j !== by && this.comfortable(j)) j.aheadRead?.abort();
    }
  }

  /**
   * How much longer the fills hold for `j`'s start or jump: at least `fillPauseMs`; past that until its first picture piece is back
   * (plus a short grace for the pieces right after it), at most `fillHoldMaxMs`. 12 Dec: a cold jump's first piece took 11-20 s
   * while two fills read beside it, so a fixed 10 s hold let them back in before the picture moved.
   */
  private holdLeft(j: Job): number {
    if (!j.holdAt || j.abort.signal.aborted) return 0;
    const min = j.holdAt + (this.cfg.fillPauseMs ?? 10_000);
    const max = j.holdAt + Math.max(this.cfg.fillHoldMaxMs ?? 30_000, this.cfg.fillPauseMs ?? 10_000);
    const end = j.servedAt ? Math.max(min, j.servedAt + Math.min(3000, this.cfg.fillPauseMs ?? 10_000)) : max;
    return Math.min(end, max) - this.now();
  }

  /** Update the client link estimate (the client measures passively and sends it with status polls). */
  client(id: string, rClient?: number): void {
    const j = this.jobs.get(id);
    if (j && rClient && rClient > 0) j.input.rClient = rClient;
  }

  /** Jellyfin converts the picture of this play: what its link has to carry (known once PlaybackInfo has answered) */
  sends(id: string, sentMbps?: number): void {
    const j = this.jobs.get(id);
    if (j) j.input.sentMbps = sentMbps;
  }

  stop(id: string): void {
    const j = this.jobs.get(id);
    if (!j) return;
    j.abort.abort();
    if (j.state === 'queued' || j.state === 'warming') j.state = 'cancelled';
    this.queue = this.queue.filter((x) => x !== j);
    this.jobs.delete(id);
  }

  /** a job started under a provisional id keeps running under the real one (the Play learns its PlaySessionId after PlaybackInfo) */
  rename(from: string, to: string): boolean {
    const j = this.jobs.get(from);
    if (!j || from === to) return !!j;
    this.stop(to);
    this.jobs.delete(from);
    j.id = to;
    this.jobs.set(to, j);
    return true;
  }

  stopAll(): void {
    for (const id of [...this.jobs.keys()]) this.stop(id);
  }

  /**
   * The line's last measured rate as a start plan's prior: as measured for 30 minutes, then half of it for up to 6 hours (the line rarely
   * changes in an evening; a play that finds it slower just buffers, as it did when no plan came within 3 s). Without one, a heavy film's
   * Play waited for two timed Usenet reads (1.3-3 s cold each), and usually played on the 3 s timeout anyway (10 Dec, a 4K resume).
   */
  private priorMbps(): number | undefined {
    if (!this.recent) return undefined;
    const age = this.now() - this.recent.at;
    if (age < 30 * 60_000) return this.recent.mbps;
    if (age < 6 * 3600_000) return this.recent.mbps * 0.5;
    return undefined;
  }

  status(id: string): WarmStatus | undefined {
    const j = this.jobs.get(id);
    if (!j) return undefined;
    const warmed = Math.max(0, (j.ranges.find((x) => x[0] <= j.startByte && j.startByte < x[1])?.[1] ?? j.startByte) - j.startByte);
    const prior = this.priorMbps();
    // with the head already local there is time to measure while playing: plan at once from the model's prior
    const modelPrior = j.input.localBytes ? this.cfg.priorMbps : undefined;
    const ingest = j.state === 'local' ? undefined : j.est.count >= 2 || j.state === 'done' ? j.est.mbps ?? undefined : prior ?? modelPrior;
    const measuring = j.state !== 'local' && j.state !== 'done' && ingest === undefined;
    const inputFor = (rIngest: number | undefined): PlanInput => ({
        rIngest, rClient: j.input.rClient, capMbps: j.input.capMbps, sentMbps: j.input.sentMbps, bins: j.bins, binSec: this.cfg.binSec, avgMbps: j.input.avgMbps,
        durationSec: j.input.durationSec, startSec: j.input.startSec, serverCacheBytes: this.cfg.cacheMaxBytes, clientBufferBytes: j.input.clientBufferBytes,
        localBytes: j.input.localBytes,
      });
    const planFor = (rIngest: number | undefined) => planStart(inputFor(rIngest));
    // Until the first two reads have been timed (a cold first byte from Usenet is 1.3-3 s) there is no measurement, and the
    // player used to sit on "Checking…" for all of it. A film that plays fine at HALF the capped prior rate (a normal 1080p
    // remux or WEB-DL) needs no head start whatever the real rate turns out to be, so that answer is final now; anything
    // heavier keeps waiting for the real measurement exactly as before.
    // (a converted play whose link can't carry what is sent: that verdict needs no ingest measurement either)
    const link = measuring ? linkPlan(inputFor(undefined)) : null;
    const provisional = measuring ? (link && link.mode !== 'now' ? link : provisionalPlay(this.cfg.priorMbps, planFor)) : null;
    const plan = measuring ? provisional : planFor(j.state === 'done' ? undefined : ingest);
    // the countdown is bytes in the cache vs bytes the plan needs (ingest-limited); a client-limited plan is a time wait
    const needBytes = plan && plan.bottleneck === 'ingest' ? plan.headBytes : 0;
    // what the warmer itself has read beyond the local head is what counts against the plan's head start
    const ingested = Math.max(0, warmed - Math.max(0, j.input.localBytes ?? 0));
    const ready = !!plan && (plan.mode === 'now' || (plan.bottleneck === 'ingest' ? ingested >= needBytes : false));
    const eta = plan && ingest ? Math.max(0, ((needBytes - ingested) * 8) / (ingest * 1e6)) : plan?.bottleneck === 'client' ? plan.waitSec : null;
    return {
      id: j.id, state: j.state, sizeBytes: j.input.sizeBytes, startByte: j.startByte, warmedBytes: warmed, ingestMbps: ingest ?? null, bins: j.bins.slice(0, 900), binSec: this.cfg.binSec,
      plan, etaSec: eta === null ? null : Math.ceil(eta), ready, error: j.error, tailWarmMs: j.tailWarmMs,
    };
  }

}

/** start of the first range beginning after `at` (or Infinity): a read never runs into bytes that were already read */
function nextStart(r: [number, number][], at: number): number {
  for (const x of r) if (x[0] > at) return x[0];
  return Infinity;
}


/** an AbortController that also aborts when `parent` does; `release()` drops the link once the read is over (no listener pile-up on a long play) */
function linked(parent: AbortSignal): AbortController & { release: () => void } {
  const ac = new AbortController() as AbortController & { release: () => void };
  const on = () => ac.abort();
  if (parent.aborted) ac.abort();
  else parent.addEventListener('abort', on, { once: true });
  ac.release = () => parent.removeEventListener('abort', on);
  return ac;
}

/** wait `ms`, or until the job ends or `onWake`'s caller cuts it short (it leaves no listener behind: a long film waits here thousands of times) */
function pause(signal: AbortSignal, ms: number, onWake?: (wake: () => void) => void): Promise<void> {
  return new Promise((res) => {
    const end = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', end);
      res();
    };
    const t = setTimeout(end, ms);
    signal.addEventListener('abort', end, { once: true });
    onWake?.(end);
  });
}

/** Sequential read of one chunk (data discarded: the point is that rclone caches it). */
const defaultRead: Reader = async (path, offset, length, signal) => {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(length, 1024 * 1024));
    let done = 0;
    while (done < length && !signal.aborted) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, length - done), offset + done);
      if (!bytesRead) break;
      done += bytesRead;
    }
    return done;
  } finally {
    await fh.close();
  }
};

/** ffprobe packet sizes (all streams) for [fromSec, fromSec+durSec): `-read_intervals from%+dur`. */
function ffprobePackets(bin: string): Prober {
  return (path, fromSec, durSec) =>
    new Promise((resolve, reject) => {
      execFile(
        bin,
        ['-v', 'error', '-read_intervals', `${fromSec.toFixed(3)}%+${durSec.toFixed(3)}`, '-show_entries', 'packet=pts_time,size', '-of', 'csv=p=0', path],
        { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
        (err, stdout) => {
          if (err) return reject(err);
          resolve(parsePacketCsv(stdout));
        },
      );
    });
}

export function parsePacketCsv(csv: string): { t: number; bytes: number }[] {
  const out: { t: number; bytes: number }[] = [];
  for (const line of csv.split('\n')) {
    const [t, size] = line.split(',');
    const tt = Number(t);
    const b = Number(size);
    if (Number.isFinite(tt) && Number.isFinite(b) && t !== '' && t !== 'N/A') out.push({ t: tt, bytes: b });
  }
  return out;
}
