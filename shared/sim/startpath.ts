// Discrete-event simulation of the start path of a play, from "Play" to the first frame and on through the film:
//
//   UI → BFF (/api/play) → Jellyfin PlaybackInfo (or the BFF's cached copy)
//      → player GET bytes=0- (MKV header) → GET tail (Cues — at the END of most remuxes) → GET first cluster (the
//        start buffer: 2.5 s of video) → decoder init → first frame
//   each byte read is served by one tier:
//      head store, page-cache-warm — the BFF's head (≈45 s of peak bitrate) + tail (32 MB) files on NVMe, in RAM
//                                    (round 8: page cache, elastic; the pinned tmpfs tier reads the same)
//      head store, evicted     — the same files after the kernel reclaimed their pages: one NVMe read, no FUSE
//      NVMe rclone VFS cache   — anything read before (vfs-cache-mode full)
//      Usenet via NzbDav       — ~700 KB articles, N connections, RTT + server time + transfer, sharing the line
//   after the first frame, playback consumes a VBR bitrate trace while the BFF's warmer reads ahead from Usenet at
//   whatever the line gives (fluid model, 1 s steps); a stall is the play position catching the cached frontier.
//
// Everything is deterministic for a seed (tests rely on it). Pure TypeScript, no Node/DOM APIs.

export interface ContentClass {
  id: 'webdl1080' | 'webdl4k' | 'remux4k' | 'imax4k' | 'webdl8k' | 'remux8k';
  label: string;
  avgMbps: number;
  /** busiest sustained scenes */
  peakMbps: number;
  durationSec: number;
  /** relative spread of scene bitrates around the average */
  spread: number;
  /** MKV with Cues at the end → a second ranged read before playback can start */
  cuesAtEnd: boolean;
  /** decoder init → first frame (ms) */
  decodeMs: number;
  /** audio output init (ms): TrueHD passthrough handshake is slower than E-AC-3 */
  audioMs: number;
  audio: string;
}

export const CLASSES: ContentClass[] = [
  { id: 'webdl1080', label: '1080p WEB-DL', avgMbps: 8, peakMbps: 20, durationSec: 7200, spread: 0.45, cuesAtEnd: true, decodeMs: 60, audioMs: 40, audio: 'E-AC-3 5.1' },
  { id: 'webdl4k', label: '4K WEB-DL', avgMbps: 18, peakMbps: 45, durationSec: 7200, spread: 0.5, cuesAtEnd: true, decodeMs: 140, audioMs: 60, audio: 'E-AC-3 Atmos' },
  { id: 'remux4k', label: '4K remux', avgMbps: 55, peakMbps: 85, durationSec: 7200, spread: 0.25, cuesAtEnd: true, decodeMs: 150, audioMs: 150, audio: 'TrueHD Atmos' },
  // ~90 GB over 2 h 50 min = 70.6 Mbps average; 80–100 Mbps in the IMAX-ratio sequences
  { id: 'imax4k', label: '4K IMAX remux', avgMbps: (90e9 * 8) / 10_200 / 1e6, peakMbps: 100, durationSec: 10_200, spread: 0.16, cuesAtEnd: true, decodeMs: 160, audioMs: 150, audio: 'TrueHD 7.1 Atmos' },
];

/**
 * Round 6: 8K classes. No 8K tier exists in Radarr/Sonarr (top is 2160p), so these are custom-format targets:
 * 8K HEVC WEB releases ~60–80 Mbps, 8K remuxes ~120–150 Mbps. Only an 8K panel can decode them (Samsung UHD models
 * stop at 4096×2160).
 */
export const CLASSES_8K: ContentClass[] = [
  { id: 'webdl8k', label: '8K HEVC WEB', avgMbps: 62, peakMbps: 80, durationSec: 7200, spread: 0.35, cuesAtEnd: true, decodeMs: 220, audioMs: 60, audio: 'E-AC-3 Atmos' },
  { id: 'remux8k', label: '8K remux', avgMbps: 128, peakMbps: 150, durationSec: 7800, spread: 0.18, cuesAtEnd: true, decodeMs: 240, audioMs: 150, audio: 'TrueHD 7.1 Atmos' },
];

/** the client's link to the NAS: goodput, Mbps */
export const CLIENT_LINKS = [
  { id: 'lan', label: 'Gigabit LAN (Shield, PC)', mbps: 940 },
  { id: 'wifi6', label: 'Wi-Fi 6 (TV, 2×2, good signal — assumed)', mbps: 350 },
  { id: 'tv-eth', label: 'TV 100 Mb Ethernet', mbps: 94 },
] as const;

export interface LineProfile {
  id: 'median' | 'evening';
  label: string;
  mbps: number;
  /** log-normal sigma of the per-second capacity (AR(1), φ = 0.9) */
  sigma: number;
}

export const LINES: LineProfile[] = [
  { id: 'median', label: 'Median 223 Mbps', mbps: 223, sigma: 0.15 },
  { id: 'evening', label: 'Evening p10 22 Mbps', mbps: 22, sigma: 0.3 },
];

/**
 * cold: nothing local. nvme: head/tail in rclone's VFS cache (FUSE). evicted (round 8): the head store's files exist on
 * the NVMe cache volume but the kernel dropped their pages under memory pressure. ram: the head store's files are in
 * the page cache (or the pinned tmpfs tier) — "RAM-warm".
 */
export type CacheState = 'cold' | 'nvme' | 'evicted' | 'ram';
export const CACHE_STATES: { id: CacheState; label: string }[] = [
  { id: 'cold', label: 'Cold (Usenet)' },
  { id: 'nvme', label: 'NVMe-warm (rclone)' },
  { id: 'evicted', label: 'Head store, evicted' },
  { id: 'ram', label: 'RAM-warm (page cache)' },
];

/** storage tiers; calibrated by scripts/headbench.ts (RAM = tmpfs read in this container) */
export interface Calibration {
  ramGBps: number;
  ramFirstByteMs: number;
  nvmeGBps: number;
  nvmeFirstByteMs: number;
  /** rclone FUSE + VFS lookup per request (on top of the NVMe read) */
  fuseMs: number;
  source: string;
}

export const DEFAULT_CALIBRATION: Calibration = { ramGBps: 4, ramFirstByteMs: 0.05, nvmeGBps: 1.6, nvmeFirstByteMs: 0.25, fuseMs: 0.35, source: 'defaults (no microbenchmark)' };

export interface UsenetParams {
  conns: number;
  /** round trip to the Usenet provider over the home line (T-Mobile ≈ 46 ms) */
  rttMs: number;
  /** server time to start sending an article: log-normal median, sigma; plus a rare slow tail */
  serverMedMs: number;
  serverSigma: number;
  slowP: number;
  slowMs: number;
  /** decoded article payload */
  articleBytes: number;
  /** one TCP connection's ceiling (provider per-connection shaping, TLS) */
  perConnMbps: number;
  /**
   * until the first frame, keep only as many articles in flight as the line can carry (startConns) so the ones the
   * player is waiting for are not slowed by a wide read-ahead sharing a thin line; the full pool afterwards
   */
  adaptiveStart: boolean;
  /** articles in flight per reader (a per-stream connection cap in the mount/NzbDav); unset = no cap */
  perStream?: number;
}

export const DEFAULT_USENET: UsenetParams = { conns: 20, rttMs: 46, serverMedMs: 25, serverSigma: 0.8, slowP: 0.01, slowMs: 600, articleBytes: 716_800, perConnMbps: 60, adaptiveStart: true };

export interface PlayerParams {
  /** the player's first read before it knows the layout (EBML header, SeekHead, Tracks) */
  headerBytes: number;
  /** the tail it reads for MKV Cues (+ Tags) */
  tailReadBytes: number;
  /** content it buffers before the first frame */
  startBufferSec: number;
  /** after a stall, content it waits for before resuming */
  rebufferSec: number;
  /** the client's link to the NAS (gigabit LAN ≈ 940; Samsung TV Ethernet ≈ 94) */
  clientMbps: number;
}

export const DEFAULT_PLAYER: PlayerParams = { headerBytes: 1_048_576, tailReadBytes: 2_097_152, startBufferSec: 2.5, rebufferSec: 2, clientMbps: 940 };

export interface ControlParams {
  lanRttMs: number;
  /** BFF work for /api/play besides PlaybackInfo (item lookups, token, warm start) */
  bffMs: number;
  /** Jellyfin PlaybackInfo: log-normal median / sigma (media already probed at import) */
  playbackInfoMedMs: number;
  playbackInfoSigma: number;
  /** PlaybackInfo from the BFF's RAM cache */
  playbackInfoCachedMs: number;
  /** stream proxy overhead per request */
  proxyMs: number;
}

export const DEFAULT_CONTROL: ControlParams = { lanRttMs: 1, bffMs: 18, playbackInfoMedMs: 160, playbackInfoSigma: 0.45, playbackInfoCachedMs: 1.5, proxyMs: 1 };

/** the RAM head store's sizes (server/src/playback/headstore.ts uses the same rule) */
export const HEAD_SEC = 45;
export const TAIL_BYTES = 32 * 1024 * 1024;
export const headBytesFor = (peakMbps: number, headSec = HEAD_SEC) => Math.ceil((headSec * peakMbps * 1e6) / 8);

// ---------- randomness ----------
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 0x9e3779b9;
  }
  next(): number {
    // xorshift32
    let x = this.s;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296;
  }
  normal(): number {
    const u = Math.max(1e-12, this.next());
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  logNormal(median: number, sigma: number): number {
    return median * Math.exp(sigma * this.normal());
  }
}

/** Film-like VBR trace (Mbps per second): scenes 4–60 s, exact average, clipped at the class peak. */
export function contentTrace(c: ContentClass, rng: Rng, seconds = c.durationSec): Float64Array {
  const out = new Float64Array(seconds);
  let i = 0;
  while (i < seconds) {
    const len = 4 + Math.floor(rng.next() * 56);
    const u = rng.next();
    // a few heavy scenes, many average, some quiet
    const z = u < 0.12 ? 1.6 + rng.next() * 1.2 : u < 0.55 ? rng.normal() * 0.5 : -(0.6 + rng.next() * 0.8);
    const mult = Math.max(0.3, 1 + c.spread * z);
    for (let k = 0; k < len && i < seconds; k++, i++) out[i] = mult * (0.94 + rng.next() * 0.12);
  }
  // normalise to the average, clip at the peak, renormalise (twice converges closely)
  for (let pass = 0; pass < 3; pass++) {
    let sum = 0;
    for (let k = 0; k < seconds; k++) sum += out[k];
    const scale = (c.avgMbps * seconds) / sum;
    for (let k = 0; k < seconds; k++) out[k] = Math.min(c.peakMbps, out[k] * scale);
  }
  return out;
}

/** per-second line capacity (Mbps), log-normal AR(1) around the profile */
function lineTrace(line: LineProfile, rng: Rng, seconds: number): Float64Array {
  const out = new Float64Array(seconds);
  let z = 0;
  for (let k = 0; k < seconds; k++) {
    z = 0.9 * z + Math.sqrt(1 - 0.81) * rng.normal();
    out[k] = line.mbps * Math.exp(line.sigma * z - (line.sigma * line.sigma) / 2);
  }
  return out;
}

/**
 * Steady-state Usenet ingest (Mbps) for N connections: each connection cycles RTT + server time + transfer of one
 * article; N of them in parallel, capped by the line. Used as the smart-start planner's prior before the first
 * measurement (server/src/playback/warm.ts).
 */
export function usenetIngestMbps(lineMbps: number, u: Partial<UsenetParams> = {}): number {
  const p = { ...DEFAULT_USENET, ...u };
  const bits = p.articleBytes * 8;
  const meanServer = p.serverMedMs * Math.exp((p.serverSigma * p.serverSigma) / 2) * (1 - p.slowP) + p.slowMs * p.slowP;
  const perConn = Math.min(p.perConnMbps, lineMbps / Math.max(1, p.conns));
  const cycleSec = (p.rttMs + meanServer) / 1000 + bits / (perConn * 1e6);
  return Math.min(lineMbps, (p.conns * bits) / cycleSec / 1e6);
}

/** articles in flight that keep `lineMbps` busy: line ÷ one connection's effective rate (latency-bound), + 1 */
export function startConns(lineMbps: number, u: Partial<UsenetParams> = {}): number {
  const p = { ...DEFAULT_USENET, ...u };
  const bits = p.articleBytes * 8;
  const per = bits / ((p.rttMs + p.serverMedMs) / 1000 + bits / (Math.min(p.perConnMbps, lineMbps) * 1e6)) / 1e6;
  return Math.max(2, Math.min(p.conns, Math.ceil(lineMbps / per) + 1));
}

// ---------- Usenet article pipeline (discrete events, processor-sharing line) ----------
interface Stream {
  /** first and last article index */
  next: number;
  last: number;
  /** completion time per article index (sparse) */
  done: Map<number, number>;
  priority: number;
}

interface Transfer {
  stream: Stream;
  article: number;
  /** request sent → first byte after RTT + server time */
  readyAt: number;
  bitsLeft: number;
}

/**
 * A pool of `conns` connections serving several sequential streams (the player's head read, the Cues read at the
 * end, the read-ahead). The line's capacity is shared equally by the transfers in flight (each ≤ perConnMbps).
 */
class UsenetPipe {
  t: number;
  /** articles in flight (≤ conns) */
  maxInFlight: number;
  private xfers: Transfer[] = [];
  private streams: Stream[] = [];
  /** `offset`: line index of t = 0 (the line trace may start before Play) */
  constructor(private u: UsenetParams, private line: Float64Array, private rng: Rng, start: number, private offset = 0) {
    this.t = start;
    this.maxInFlight = u.conns;
  }

  open(firstByte: number, lastByte: number, priority = 0): Stream {
    const s: Stream = { next: Math.floor(firstByte / this.u.articleBytes), last: Math.floor(Math.max(firstByte, lastByte - 1) / this.u.articleBytes), done: new Map(), priority };
    this.streams.push(s);
    this.fill();
    return s;
  }

  close(s: Stream): void {
    this.streams = this.streams.filter((x) => x !== s);
  }

  private inFlight(s: Stream): number {
    let n = 0;
    for (const x of this.xfers) if (x.stream === s) n++;
    return n;
  }

  private serverDelay(): number {
    const base = this.rng.logNormal(this.u.serverMedMs, this.u.serverSigma);
    return (this.u.rttMs + base + (this.rng.next() < this.u.slowP ? this.u.slowMs : 0)) / 1000;
  }

  private fill(): void {
    while (this.xfers.length < Math.min(this.u.conns, this.maxInFlight)) {
      const cap = this.u.perStream ?? Infinity;
      const open = this.streams.filter((x) => x.next <= x.last && (cap === Infinity || this.inFlight(x) < cap));
      if (!open.length) return;
      const top = Math.max(...open.map((x) => x.priority));
      // equal priority: the stream with the fewest articles in flight (round robin), else the first opened
      const tied = open.filter((x) => x.priority === top);
      const s = tied.length === 1 ? tied[0] : tied.reduce((a, b) => (this.inFlight(b) < this.inFlight(a) ? b : a));
      this.xfers.push({ stream: s, article: s.next++, readyAt: this.t + this.serverDelay(), bitsLeft: this.u.articleBytes * 8 });
    }
  }

  private capAt(t: number): number {
    return this.line[Math.min(this.line.length - 1, Math.max(0, Math.floor(t) + this.offset))] * 1e6;
  }

  /** advance until `pred` holds (checked after every event) or `limit` seconds pass */
  runUntil(pred: () => boolean, limit = 3600): number {
    const end = this.t + limit;
    while (!pred() && this.t < end) {
      const active = this.xfers.filter((x) => x.readyAt <= this.t + 1e-12);
      const cap = this.capAt(this.t);
      const share = active.length ? Math.min(this.u.perConnMbps * 1e6, cap / active.length) : 0;
      let dt = Math.floor(this.t) + 1 - this.t; // capacity changes each second
      for (const x of this.xfers) dt = Math.min(dt, x.readyAt > this.t ? x.readyAt - this.t : x.bitsLeft / share);
      if (!this.xfers.length) {
        // nothing in flight: time just passes
        this.t = end;
        return this.t;
      }
      dt = Math.max(dt, 1e-9);
      this.t += dt;
      for (const x of active) x.bitsLeft -= share * dt;
      const finished = this.xfers.filter((x) => x.readyAt <= this.t && x.bitsLeft <= 1e-6);
      if (finished.length) {
        this.xfers = this.xfers.filter((x) => !finished.includes(x));
        for (const x of finished) x.stream.done.set(x.article, this.t);
        this.fill();
      }
    }
    return this.t;
  }

  /** time when articles [a..b] of a stream are all complete (runs the pipe as needed) */
  availableBy(s: Stream, firstByte: number, lastByte: number): number {
    const a = Math.floor(firstByte / this.u.articleBytes);
    const b = Math.floor(Math.max(firstByte, lastByte - 1) / this.u.articleBytes);
    const ok = () => {
      for (let i = a; i <= b; i++) if (!s.done.has(i)) return false;
      return true;
    };
    this.runUntil(ok);
    let m = 0;
    for (let i = a; i <= b; i++) m = Math.max(m, s.done.get(i) ?? Infinity);
    return m;
  }
}

// ---------- one play ----------
export interface RunInput {
  cls: ContentClass;
  state: CacheState;
  line: LineProfile;
  usenet?: Partial<UsenetParams>;
  player?: Partial<PlayerParams>;
  control?: Partial<ControlParams>;
  cal?: Calibration;
  seed: number;
  /** the BFF's warmer started this many seconds before Play (pre-warm on title open / Up Next focus) */
  leadSec?: number;
  /** simulate the whole film for stalls (false = TTFF only) */
  full?: boolean;
  /** with the RAM head store, the BFF also has PlaybackInfo cached; NVMe-warm doesn't */
  playbackInfoCached?: boolean;
  /**
   * round 8: a cold play reads the Cues (tail) in parallel with the header from /api/play on (default true). false =
   * the round-7 path: the tail read starts only when the player asks for it, after the header arrived.
   */
  tailWarm?: boolean;
}

export interface RunResult {
  ttffMs: number;
  /** the parts, ms */
  parts: { control: number; header: number; tail: number; startBuffer: number; decode: number };
  stalls: number;
  stallSec: number;
}

const tierRead = (bytes: number, gbps: number, firstMs: number, clientMbps: number, extraMs = 0) => firstMs + extraMs + Math.max((bytes * 8) / (gbps * 8e9), (bytes * 8) / (clientMbps * 1e6)) * 1000;

export function simulatePlay(i: RunInput): RunResult {
  const u: UsenetParams = { ...DEFAULT_USENET, ...i.usenet };
  const pl: PlayerParams = { ...DEFAULT_PLAYER, ...i.player };
  const cp: ControlParams = { ...DEFAULT_CONTROL, ...i.control };
  const cal = i.cal ?? DEFAULT_CALIBRATION;
  const rng = new Rng(i.seed * 7919 + i.cls.durationSec + i.line.mbps);
  const trace = contentTrace(i.cls, new Rng(i.seed * 104729 + 17), i.full ? i.cls.durationSec : Math.min(i.cls.durationSec, 120));
  const lead = Math.max(0, i.leadSec ?? 0);
  const L = Math.ceil(lead);
  const horizon = Math.ceil(i.full ? i.cls.durationSec * 3 : 600);
  // line capacity from -L s (pre-warm) to the horizon; index = second + L
  const line = lineTrace(i.line, new Rng(i.seed * 15485863 + 3), L + horizon + 5);
  const lineAt = (t: number) => line[Math.min(line.length - 1, Math.max(0, Math.floor(t) + L))];
  const size = (i.cls.avgMbps * 1e6 * i.cls.durationSec) / 8;
  const headBytes = i.state === 'cold' ? 0 : Math.min(size, headBytesFor(i.cls.peakMbps));
  const nvme = { gbps: cal.nvmeGBps, first: cal.nvmeFirstByteMs, extra: cal.fuseMs + cp.proxyMs };
  // evicted head-store files: a plain NVMe read by the BFF (no FUSE)
  const tier = i.state === 'ram' ? { gbps: cal.ramGBps, first: cal.ramFirstByteMs, extra: cp.proxyMs } : i.state === 'evicted' ? { gbps: cal.nvmeGBps, first: cal.nvmeFirstByteMs, extra: cp.proxyMs } : nvme;
  const piCached = i.playbackInfoCached ?? (i.state === 'ram' || i.state === 'evicted');
  const tailWarm = i.tailWarm ?? true;

  // 0. a pre-warm `lead` seconds before Play (title opened, Up Next focused): the BFF reads the tail (32 MB) and then
  //    sequentially from the end of the local head, at the Usenet rate the line gives (fluid; lands on the NVMe cache)
  let preWarmed = 0;
  for (let k = -L; k < 0; k++) preWarmed += (usenetIngestMbps(lineAt(k), u) * 1e6) / 8;
  const tailLocal = i.state !== 'cold' || preWarmed >= TAIL_BYTES;
  const local = Math.min(size, headBytes + Math.max(0, preWarmed - (lead > 0 ? TAIL_BYTES : 0)));
  const readLocal = (from: number, bytes: number) => tierRead(bytes, from + bytes <= headBytes ? tier.gbps : nvme.gbps, from + bytes <= headBytes ? tier.first : nvme.first, pl.clientMbps, from + bytes <= headBytes ? tier.extra : nvme.extra);

  // 1. control path: UI → BFF → PlaybackInfo → response
  const control = cp.lanRttMs * 2 + cp.bffMs + (piCached ? cp.playbackInfoCachedMs : rng.logNormal(cp.playbackInfoMedMs, cp.playbackInfoSigma));
  let tMs = control;
  const startBufBytes = (() => {
    let b = 0;
    for (let k = 0; k < Math.ceil(pl.startBufferSec); k++) b += ((trace[k] ?? i.cls.avgMbps) * 1e6) / 8;
    return b * (pl.startBufferSec / Math.ceil(pl.startBufferSec));
  })();
  const needEnd = pl.headerBytes + startBufBytes;
  let header: number;
  let tail = 0;
  let startBuffer: number;
  // 2. the Usenet pipe (seconds; t = 0 at Play) for whatever isn't local; the warmer's sequential read starts when
  //    /api/play is handled, at the first byte not local
  const pipe = new UsenetPipe(u, line, rng, control / 1000, L);
  if (u.adaptiveStart) pipe.maxInFlight = startConns(i.line.mbps, u);
  let seqStream: Stream | null = null;
  // round 8: the tail is requested by the BFF together with the start (header first, then Cues, then read-ahead)
  const parallelTail = tailWarm && i.cls.cuesAtEnd && !tailLocal;
  let hdrStream: Stream | null = null;
  let tailStream: Stream | null = null;
  // the read-ahead continues at the article after the header's last one (no article fetched twice)
  const seqStart = (Math.floor((pl.headerBytes - 1) / u.articleBytes) + 1) * u.articleBytes;
  if (parallelTail && local < pl.headerBytes) {
    hdrStream = pipe.open(local, pl.headerBytes, 3);
    tailStream = pipe.open(size - pl.tailReadBytes, size, 2);
    seqStream = pipe.open(seqStart, size, 1);
  } else {
    if (parallelTail) tailStream = pipe.open(size - pl.tailReadBytes, size, 2);
    if (local < size) seqStream = pipe.open(local, size, 1);
  }
  if (local >= pl.headerBytes) header = readLocal(0, pl.headerBytes);
  else {
    const at = hdrStream ? pipe.availableBy(hdrStream, local, pl.headerBytes) : pipe.availableBy(seqStream!, 0, pl.headerBytes);
    header = Math.max(at * 1000 - tMs, (pl.headerBytes * 8) / (pl.clientMbps * 1e3)) + cp.proxyMs;
  }
  tMs += header;
  if (i.cls.cuesAtEnd) {
    if (tailLocal) tail = tierRead(pl.tailReadBytes, tier.gbps, tier.first, pl.clientMbps, tier.extra);
    else if (tailStream) {
      // the player's Cues request finds them on the NVMe cache, or waits for the rest of the BFF's read
      const at = pipe.availableBy(tailStream, size - pl.tailReadBytes, size);
      pipe.close(tailStream);
      tail = Math.max(0, at * 1000 - tMs) + tierRead(pl.tailReadBytes, nvme.gbps, nvme.first, pl.clientMbps, nvme.extra) + cp.lanRttMs;
    } else {
      pipe.runUntil(() => false, Math.max(0, tMs / 1000 - pipe.t));
      const ts = pipe.open(size - pl.tailReadBytes, size, 2);
      const at = pipe.availableBy(ts, size - pl.tailReadBytes, size);
      pipe.close(ts);
      tail = Math.max(0, at * 1000 - tMs) + cp.proxyMs + cp.lanRttMs;
    }
    tMs += tail;
  }
  if (local >= needEnd) startBuffer = readLocal(pl.headerBytes, startBufBytes);
  else {
    pipe.runUntil(() => false, Math.max(0, tMs / 1000 - pipe.t));
    const at = pipe.availableBy(seqStream!, Math.max(local, hdrStream ? seqStart : pl.headerBytes), needEnd);
    startBuffer = Math.max(at * 1000 - tMs, (startBufBytes * 8) / (pl.clientMbps * 1e3)) + cp.proxyMs;
  }
  tMs += startBuffer;
  const decode = i.cls.decodeMs + i.cls.audioMs;
  tMs += decode;
  const res: RunResult = { ttffMs: tMs, parts: { control, header, tail, startBuffer, decode }, stalls: 0, stallSec: 0 };
  if (!i.full) return res;

  // 3. playback (fluid, 1 s steps): the frontier = what is local + what the warmer has read so far; it keeps reading
  //    at the steady-state Usenet rate the line allows
  const t0 = tMs / 1000;
  let frontier = local;
  if (seqStream) {
    let k = Math.floor((hdrStream ? Math.max(local, seqStart) : local) / u.articleBytes);
    if (pipe.t < t0) pipe.runUntil(() => false, t0 - pipe.t);
    while (seqStream.done.has(k)) k++;
    frontier = Math.max(local, k * u.articleBytes);
  }
  frontier = Math.min(size, Math.max(frontier, needEnd));
  // what has crossed the client's link into the player (the start buffer already has); a link slower than the
  // film's bitrate stalls even with the whole file on the NAS
  let delivered = Math.min(frontier, needEnd);
  const clientBytesPerSec = (pl.clientMbps * 1e6) / 8;
  let consumed = 0;
  let pos = 0; // content second
  let t = t0;
  let stalled = false;
  let resumeAt = 0;
  const durSec = i.cls.durationSec;
  while (pos < durSec && t < horizon) {
    frontier = Math.min(size, frontier + (usenetIngestMbps(lineAt(t), u) * 1e6) / 8);
    // the player's buffer is bounded (~60 s of video ahead); the link fills it up to what the NAS has
    const bufferCap = consumed + ((i.cls.peakMbps * 1e6) / 8) * 60;
    delivered = Math.min(frontier, bufferCap, delivered + clientBytesPerSec);
    if (stalled) {
      res.stallSec += 1;
      if (delivered >= resumeAt || delivered >= size) stalled = false;
    } else {
      const need = ((trace[pos] ?? i.cls.avgMbps) * 1e6) / 8;
      if (consumed + need > delivered + 1) {
        stalled = true;
        res.stalls++;
        let ahead = 0;
        for (let k = 0; k < pl.rebufferSec; k++) ahead += ((trace[pos + k] ?? i.cls.avgMbps) * 1e6) / 8;
        resumeAt = consumed + ahead;
        res.stallSec += 1;
      } else {
        consumed += need;
        pos++;
      }
    }
    t += 1;
  }
  return res;
}

// ---------- the grid ----------
export interface CellStats {
  cls: ContentClass['id'];
  state: CacheState;
  line: LineProfile['id'];
  conns: number;
  runs: number;
  ttffP50: number;
  ttffP95: number;
  stallPct: number;
  meanStallSec: number;
  parts: RunResult['parts'];
}

export function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function runCell(o: { cls: ContentClass; state: CacheState; line: LineProfile; conns: number; runs: number; full: boolean; cal?: Calibration; leadSec?: number; seed0?: number; player?: Partial<PlayerParams>; usenet?: Partial<UsenetParams>; tailWarm?: boolean }): CellStats {
  const tt: number[] = [];
  let stalled = 0;
  let stallSec = 0;
  const parts = { control: 0, header: 0, tail: 0, startBuffer: 0, decode: 0 };
  for (let r = 0; r < o.runs; r++) {
    const x = simulatePlay({ cls: o.cls, state: o.state, line: o.line, usenet: { ...o.usenet, conns: o.conns }, cal: o.cal, seed: (o.seed0 ?? 1) + r, full: o.full, leadSec: o.leadSec, player: o.player, tailWarm: o.tailWarm });
    tt.push(x.ttffMs);
    if (x.stalls > 0) stalled++;
    stallSec += x.stallSec;
    for (const k of Object.keys(parts) as (keyof typeof parts)[]) parts[k] += x.parts[k] / o.runs;
  }
  return { cls: o.cls.id, state: o.state, line: o.line.id, conns: o.conns, runs: o.runs, ttffP50: quantile(tt, 0.5), ttffP95: quantile(tt, 0.95), stallPct: (stalled / o.runs) * 100, meanStallSec: stallSec / o.runs, parts };
}

/** smallest pre-warm lead (s) with ≤ `targetPct` % of plays stalling (bisection; Infinity if even `maxSec` isn't enough) */
export function leadForNoStalls(o: { cls: ContentClass; state: CacheState; line: LineProfile; conns: number; runs: number; cal?: Calibration; targetPct?: number; maxSec?: number; player?: Partial<PlayerParams> }): number {
  const target = o.targetPct ?? 1;
  const ok = (lead: number) => runCell({ ...o, full: true, leadSec: lead, seed0: 5000 }).stallPct <= target;
  if (ok(0)) return 0;
  let hi = o.maxSec ?? 12 * 3600;
  if (!ok(hi)) return Infinity;
  let lo = 0;
  while (hi - lo > Math.max(5, hi * 0.02)) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return Math.ceil(hi);
}

// ---------- head store fill (dwell → ready) ----------
/**
 * Time to fill one head-store entry (head = 45 s × peak, tail = 32 MB) from Usenet through the mount, with the
 * round-7 order (tail, then head) or round 8's parallel fill. Returns seconds until both parts are complete and until
 * the tail alone is (the part a Play right after the dwell needs second).
 */
export function fillTime(o: { cls: ContentClass; line: LineProfile; parallel: boolean; seed: number; usenet?: Partial<UsenetParams>; tailBytes?: number }): { readySec: number; tailSec: number; headSec: number } {
  const u: UsenetParams = { ...DEFAULT_USENET, ...o.usenet, adaptiveStart: false };
  const size = (o.cls.avgMbps * 1e6 * o.cls.durationSec) / 8;
  const head = Math.min(size, headBytesFor(o.cls.peakMbps));
  const tailB = o.tailBytes ?? TAIL_BYTES;
  const rng = new Rng(o.seed * 31337 + 11);
  const line = lineTrace(o.line, new Rng(o.seed * 7727 + 5), 4 * 3600);
  const pipe = new UsenetPipe(u, line, rng, 0);
  if (o.parallel) {
    // two sequential readers sharing the pool: tail and head interleave article by article
    const ts = pipe.open(size - tailB, size, 1);
    const hs = pipe.open(0, head, 1);
    const tailSec = pipe.availableBy(ts, size - tailB, size);
    const headSec = pipe.availableBy(hs, 0, head);
    return { readySec: Math.max(tailSec, headSec), tailSec, headSec };
  }
  const ts = pipe.open(size - tailB, size, 2);
  const tailSec = pipe.availableBy(ts, size - tailB, size);
  pipe.close(ts);
  const hs = pipe.open(0, head, 1);
  const headSec = pipe.availableBy(hs, 0, head);
  return { readySec: Math.max(tailSec, headSec), tailSec, headSec };
}
