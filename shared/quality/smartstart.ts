// Smart start: how long to pre-buffer so a big file plays to the end without stalling.
//
// Who buffers. A browser or TV cannot hold minutes of 4K (Chrome's progressive preload stops at tens of MB, MSE quota is
// ~150 MB, Tizen less), so the head start lives on the NAS: the BFF reads the file ahead of playback through the
// rclone VFS cache (`--vfs-cache-mode full`), which turns a slow Usenet/NzbDav ingest into a local file. The client
// only keeps ~30–60 s. So the plan is made against
//   R = min(R_ingest, R_client)
// where R_ingest is the read rate of those warming reads (Usenet → NzbDav → rclone) and R_client the client's link.
// If the client link is the bottleneck, the head start has to fit the client's own buffer instead.
//
// Bitrate. Real files are VBR: a 4K WEB-DL averaging 18 Mbps has short 40+ Mbps scenes and long quiet ones. Instead
// of inventing a peak (1.6 × average was far too conservative), the BFF reads per-packet sizes with ffprobe on the
// part already cached (`-read_intervals`) and bins them (2 s). For the part not probed yet the average is used with a
// modest margin, and the plan is re-evaluated as more becomes known.
//
// Pre-buffer. With content bits per bin b_i (Mbps over `binSec`) and constant R, playback started after S seconds
// never underruns iff for every bin end k:  R·(S + (k+1)·w) ≥ Σ_{i≤k} b_i·w,  i.e.
//   S ≥ max_k ( Σ_{i≤k} b_i·w / R − (k+1)·w )
// (piecewise-linear consumption, so checking bin ends is exact). A safety margin is added only when S > 0.

export interface PlanInput {
  /** measured ingest rate (Mbps) of the server's warming reads; undefined = file is local (no ingest limit) */
  rIngest?: number;
  /** client link (Mbps); undefined = unknown → treated as not limiting */
  rClient?: number;
  /** link-layer cap of the client (TV Fast Ethernet ≈ 94 Mbps); used here only, never as a Jellyfin bitrate limit */
  capMbps?: number;
  /** probed bitrate per bin (Mbps), starting at the play position */
  bins: number[];
  binSec: number;
  /** container average (Mbps) for the part not probed yet */
  avgMbps: number;
  durationSec: number;
  startSec?: number;
  /** margin on the average for unprobed time (default 1.1) */
  unknownMargin?: number;
  safetySec?: number;
  /** longest wait we propose before also offering lower quality (default 5 min) */
  maxWaitSec?: number;
  /** what the server-side cache can hold ahead of playback (bytes) */
  serverCacheBytes?: number;
  /** what the client can hold (bytes); matters when the client link is the bottleneck */
  clientBufferBytes?: number;
  /**
   * bytes from the play position on that are already local and need no ingest (the RAM head store's head, or what a
   * pre-warm already put on the NVMe cache). From the start-path simulation (shared/sim/startpath.ts): with the head
   * local, the head start only has to cover what comes after it.
   */
  localBytes?: number;
  /**
   * the server converts the picture and sends at most this (Mbps): the client's link has to carry THIS, not the file. The file's own
   * bitrate still counts for the ingest, because the server reads all of it. Undefined = the file goes out as it is.
   */
  sentMbps?: number;
}

export type PlanMode = 'now' | 'prebuffer' | 'choice';

export interface PlanDecision {
  mode: PlanMode;
  /** seconds of head start needed at R (0 for 'now') */
  waitSec: number;
  /** bytes that must be ahead of the play position before starting */
  headBytes: number;
  /** planning rate (Mbps) */
  R: number;
  bottleneck: 'ingest' | 'client' | 'none';
  /** share of the remaining time covered by probed bins (0..1) */
  probedShare: number;
  /** the bitrate to ask Jellyfin for if the person picks "Play now at lower quality" */
  fallbackMbps: number;
  label: string;
  /** why the plan is a choice rather than a wait */
  reason?: string;
}

const SAFETY_SEC = 10;
const DEFAULT_CLIENT_BUFFER_BYTES = 120 * 1e6;

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`.replace(/:60$/, ':59');

/** The bitrate series (Mbps per bin) for the remaining time: probed bins first, then the average with a margin. */
export function planSeries(i: Pick<PlanInput, 'bins' | 'binSec' | 'avgMbps' | 'durationSec' | 'startSec' | 'unknownMargin'>): number[] {
  const L = Math.max(0, i.durationSec - (i.startSec ?? 0));
  const n = Math.ceil(L / i.binSec);
  const out: number[] = [];
  const fill = i.avgMbps * (i.unknownMargin ?? 1.1);
  for (let k = 0; k < n; k++) out.push(k < i.bins.length ? i.bins[k] : fill);
  return out;
}

/** Minimum head start (s) for a bitrate series at constant R (no safety); `localMb` megabits are already local. */
export function minHeadStart(R: number, series: number[], binSec: number, localMb = 0): number {
  if (R <= 0) return Infinity;
  let cum = 0;
  let worst = 0;
  for (let k = 0; k < series.length; k++) {
    cum += series[k] * binSec;
    worst = Math.max(worst, (cum - localMb) / R - (k + 1) * binSec);
  }
  return worst;
}

/**
 * Largest deficit (Mb) over any stretch of the film: max over intervals of (bits consumed − R·length). With a buffer
 * that holds at most `cap` Mb ahead, playback can only be stall-free if this is ≤ cap: whenever the buffer was clipped
 * at the cap it still covers every future stretch, and before the first clip the head start covers the prefix.
 */
export function maxDeficitMb(R: number, series: number[], binSec: number): number {
  let best = 0;
  let run = 0;
  for (const b of series) {
    run = Math.max(0, run + (b - R) * binSec);
    best = Math.max(best, run);
  }
  return best;
}

/**
 * What a converted play sends at most (Mbps), from Jellyfin's stream address: the asked video + audio bitrate. With a generous limit
 * Jellyfin stays near the file's own bitrate instead, allowing more for an older codec (EncodingHelper.ScaleBitrate: HEVC/AV1/VP9 to
 * H.264 gets 1/0.6, and nothing extra from 30 Mbps up), so the lower of the two is the answer.
 */
export function convertedMbps(transcodingUrl: string | null | undefined, file: { mbps?: number; codec?: string }): number | undefined {
  const q = new URLSearchParams((transcodingUrl ?? '').split('?')[1] ?? '');
  const num = (...keys: string[]) => {
    for (const [k, v] of q) if (keys.includes(k.toLowerCase()) && Number(v) > 0) return Number(v) / 1e6;
    return 0;
  };
  const video = num('videobitrate');
  if (!video) return undefined;
  const asked = video + num('audiobitrate');
  const modern = /^(hevc|h265|av1|vp9)$/i.test(file.codec ?? '');
  const toOld = /^h264\b/i.test(q.get('VideoCodec') ?? '');
  const like = file.mbps ? file.mbps * (modern && toOld && file.mbps < 30 ? 1 / 0.6 : 1) : Infinity;
  return Math.round(Math.min(asked, like) * 10) / 10;
}

/** the plan of a converted play: the link against what is sent, the ingest against the file; the side that can't keep up decides */
export function linkPlan(i: PlanInput): PlanDecision | null {
  if (i.sentMbps === undefined) return null;
  // the encoder is held to its bitrate: nothing to add for unknown scenes
  return planStart({ ...i, sentMbps: undefined, rIngest: undefined, localBytes: undefined, bins: [], avgMbps: i.sentMbps, unknownMargin: 1 });
}

export function planStart(i: PlanInput): PlanDecision {
  const link = linkPlan(i);
  if (link) return link.mode !== 'now' ? link : planStart({ ...i, sentMbps: undefined, rClient: undefined, capMbps: undefined });
  const client = Math.min(i.rClient ?? Infinity, i.capMbps ?? Infinity);
  const ingest = i.rIngest ?? Infinity;
  const R = Math.min(client, ingest);
  const bottleneck: PlanDecision['bottleneck'] = R === Infinity ? 'none' : ingest <= client ? 'ingest' : 'client';
  const series = planSeries(i);
  const probedShare = series.length ? Math.min(1, i.bins.length / series.length) : 1;
  const fallbackMbps = Math.max(1.5, Math.round((R === Infinity ? i.avgMbps : R) * 0.7 * 10) / 10);
  if (R === Infinity) return { mode: 'now', waitSec: 0, headBytes: 0, R, bottleneck, probedShare, fallbackMbps, label: 'Plays now at full quality' };
  // only ingest-limited plans gain from local bytes (a slow client link still has to carry them)
  const localMb = bottleneck === 'ingest' ? ((i.localBytes ?? 0) * 8) / 1e6 : 0;
  const need = minHeadStart(R, series, i.binSec, localMb);
  const safety = i.safetySec ?? SAFETY_SEC;
  const waitSec = need > 1e-6 ? Math.ceil(need + safety) : 0;
  const headBytes = Math.round((waitSec * R * 1e6) / 8);
  const base = { waitSec, headBytes, R, bottleneck, probedShare, fallbackMbps };
  // the buffer that holds the head start must also absorb the worst stretch later in the film
  const cap = bottleneck === 'client' ? i.clientBufferBytes ?? DEFAULT_CLIENT_BUFFER_BYTES : i.serverCacheBytes ?? Infinity;
  const worstBytes = Math.max(headBytes, (maxDeficitMb(R, series, i.binSec) * 1e6) / 8);
  if (worstBytes * 1.03 > cap) // 3 % headroom: the client buffer also holds container overhead
    return { ...base, mode: 'choice', label: `Full quality needs more buffer than ${bottleneck === 'client' ? 'this device' : 'the server cache'} has`, reason: bottleneck === 'client' ? `This device can only hold about ${Math.round(cap / 1e6)} MB ahead and its connection (${Math.round(R)} Mbps) is slower than the film's busiest scenes.` : `The server cache can only hold ${Math.round(cap / 1e9)} GB ahead of playback.` };
  if (waitSec === 0) return { ...base, mode: 'now', label: 'Plays now at full quality' };
  if (waitSec > (i.maxWaitSec ?? 300)) return { ...base, mode: 'choice', label: `Full quality needs a ${mmss(waitSec)} head start`, reason: `The download from Usenet runs at ${Math.round(R)} Mbps right now.` };
  return { ...base, mode: 'prebuffer', label: `Start in ${mmss(waitSec)} at full quality` };
}

/**
 * Two-stage simulation used by the property tests and the mock: the server cache fills at rIngest[t] (Mbps, per
 * second), the client pulls from it at rClient into a buffer of `clientBufferMb`, playback starts after `wait` seconds
 * and consumes `trace[x]` Mbps. Returns the smallest client-buffer level seen while playing (Mb); negative = stall.
 */
export function simulatePipeline(o: { trace: number[]; wait: number; rIngest: number | ((t: number) => number); rClient?: number; clientBufferMb?: number; dt?: number }): { minBufferMb: number; maxAheadMb: number } {
  const dt = o.dt ?? 0.25;
  const ingestAt = typeof o.rIngest === 'function' ? o.rIngest : () => o.rIngest as number;
  const total = o.trace.reduce((a, b) => a + b, 0);
  const cap = o.clientBufferMb ?? Infinity;
  const rc = o.rClient ?? Infinity;
  let ingested = 0;
  let pulled = 0;
  let consumed = 0;
  let minBuf = Infinity;
  let maxAhead = 0;
  const playEnd = o.wait + o.trace.length;
  for (let t = 0; t < playEnd; t += dt) {
    ingested = Math.min(total, ingested + ingestAt(t) * dt);
    const x = t - o.wait;
    const use = x >= 0 ? o.trace[Math.min(o.trace.length - 1, Math.floor(x))] * dt : 0;
    // playing makes room while the next bytes come in: without `use` a full buffer took nothing for a whole step, and lost rClient · dt of what it holds
    const room = cap - (pulled - consumed) + use;
    pulled += Math.max(0, Math.min(rc * dt, ingested - pulled, room));
    if (x >= 0) {
      consumed += use;
      minBuf = Math.min(minBuf, pulled - consumed);
    }
    maxAhead = Math.max(maxAhead, ingested - consumed);
  }
  return { minBufferMb: minBuf === Infinity ? 0 : minBuf, maxAheadMb: maxAhead };
}

/** Bin a packet list (pts seconds, bytes) into Mbps per `binSec`, starting at `fromSec`. */
export function binPackets(packets: { t: number; bytes: number }[], fromSec: number, binSec: number, toSec?: number): number[] {
  const end = toSec ?? Math.max(fromSec, ...packets.map((p) => p.t));
  const n = Math.max(0, Math.floor((end - fromSec) / binSec));
  const bins = new Array<number>(n).fill(0);
  for (const p of packets) {
    const k = Math.floor((p.t - fromSec) / binSec);
    if (k >= 0 && k < n) bins[k] += (p.bytes * 8) / 1e6 / binSec;
  }
  return bins;
}

/**
 * Film-like VBR trace (Mbps per second) with a given average: scenes of 4–60 s whose rate multiplies the average by
 * 0.35–2.6, normalised to the exact average. Deterministic for a seed. Used by the mock and the tests.
 */
export function syntheticTrace(avgMbps: number, seconds: number, seed = 1, spread = 1): number[] {
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const out: number[] = [];
  while (out.length < seconds) {
    const len = 4 + Math.floor(rnd() * 56);
    const u = rnd();
    const mult = 1 + spread * (u < 0.12 ? 0.9 + rnd() * 0.7 : u < 0.5 ? rnd() * 0.5 : -(0.3 + rnd() * 0.35));
    for (let i = 0; i < len && out.length < seconds; i++) out.push(Math.max(0.2, mult * (0.92 + rnd() * 0.16)));
  }
  const m = out.reduce((a, b) => a + b, 0) / out.length;
  return out.map((x) => (x / m) * avgMbps);
}

/** Mock line profiles (T-Mobile Home Internet, Ookla Q2 2026) and the Samsung Ethernet cap. */
export const LINE_PROFILES = {
  median: { label: 'Typical (223 Mbps)', mbps: 223 },
  evening: { label: 'Evening slow (22 Mbps)', mbps: 22 },
  tvEthernet: { label: 'TV Ethernet port (94 Mbps cap)', mbps: 94 },
  remote: { label: 'Away from home (8 Mbps)', mbps: 8 },
} as const;
export type LineProfile = keyof typeof LINE_PROFILES;

/**
 * Rolling throughput estimator (EWMA over transfers). Partial transfers count too (a seek aborts a range request
 * half-way; those bytes still measure the link). Create one per play so an old file's rate doesn't leak in.
 */
export class ThroughputEstimator {
  private ewma: number | null = null;
  private samples = 0;
  constructor(private alpha = 0.3, private minBytes = 256 * 1024, private minMs = 10) {}
  add(bytes: number, ms: number): void {
    if (bytes < this.minBytes) return;
    // a transfer faster than the clock resolution still proves the link is at least this fast: clamp the
    // duration up (a conservative lower bound) instead of dropping the sample
    const mbps = (bytes * 8) / (Math.max(ms, this.minMs) / 1000) / 1e6;
    this.ewma = this.ewma === null ? mbps : this.alpha * mbps + (1 - this.alpha) * this.ewma;
    this.samples++;
  }
  reset(): void {
    this.ewma = null;
    this.samples = 0;
  }
  /** start over from one measurement that is known to be good (an active probe), however few bytes it took */
  seed(mbps: number): void {
    this.ewma = mbps;
    this.samples = 1;
  }
  get mbps(): number | null {
    return this.ewma === null ? null : Math.round(this.ewma * 10) / 10;
  }
  get count(): number {
    return this.samples;
  }
}
