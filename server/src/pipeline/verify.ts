// Post-import verification gate. AltMount imports what the NZB describes; nothing checks that the result is a playable video:
// a degraded import (63 of 13 427 segments zero-filled) plays corrupt, and AltMount has no malware scan and no executable
// blocklist (docs/altmount-pipeline-research.md §3). This module checks every NEW library file, cheapest check first:
//   (a) extension whitelist (video only). Anything else — and anything executable / script / archive dressed as video — is
//       `verify.malware-suspect`: deleted from the library, blocklisted (the healer's recovery), audited.
//   (b) container signature of the first bytes (Matroska EBML 1A45DFA3, MP4 'ftyp', AVI 'RIFF…AVI ', MPEG-TS sync…). A PE / ELF /
//       zip / rar / script / plain text head under a video name is malware-suspect; a zero-filled or unknown head is a hard fail.
//   (c) ffprobe: a video stream with a known codec, sane resolution, duration not far under the arr's runtime (TMDB-derived; longer cuts pass),
//       size sanity against bitrate × duration and a floor on bits per second (a 2-minute "episode" is a sample or a stub).
//   (d) sampled decode windows with `ffmpeg -v error -xerror` (start ≈ 10 s, middle, near the end; 6 s each, hard timeout) that catch
//       zero-filled holes. A hole in an unsampled stretch is NOT caught (probabilistic); the AltMount degraded detector still covers it.
//       A window that fails is run again before the verdict (the same cold mount that caused fast-fail false negatives must not
//       cause a false blocklisting); a window that only TIMES OUT is inconclusive, not a failure.
// Results are cached by path + mtime + size (state DB). One or two files at a time, under `nice`, newest import first.
// The sweep never touches playback: it only reads the file like any other client, and a verdict only ever acts through the healer.
//
// VERIFY_MODE=off|dry|on (default dry): dry records and audits what it WOULD do (audit `verify.*.dry`) and gates nothing; on heals
// failed files and hides them from the UI (availability truth below).
//
// Availability truth (the "gate", server-side): a title is reported available only when its file exists AND (the verdict is pass,
// OR it is not verified yet and the file is younger than VERIFY_GRACE_MIN) AND it is not flagged. Files imported before the first
// sweep (the baseline) were never gated and stay allowed while unverified: the healer already watches them. Only in VERIFY_MODE=on.
import { mountFs } from '../playback/mountio';
import { spawn } from 'node:child_process';
import { basename, extname } from 'node:path';
import type { LibFile } from './healer';
import { envMode, envNumber, envPathMap } from '../envparse';
import type { AuditSink } from '../state';

const { open, stat: fsStat } = mountFs('background');

export type VerifyMode = 'off' | 'dry' | 'on';

export interface VerifyConfig {
  mode: VerifyMode;
  intervalMin: number;
  /** only imports newer than this are ever verified */
  recentDays: number;
  /** a file younger than this is left alone (the import may still be settling) */
  minAgeSec: number;
  /** an unverified file younger than this still counts as available */
  graceMin: number;
  maxPerSweep: number;
  maxHealsPerSweep: number;
  concurrency: number;
  windows: number;
  windowSec: number;
  windowTimeoutMs: number;
  probeTimeoutMs: number;
  /** movies: how much shorter than the arr's runtime a file may be, as a share. Longer never fails (extended cuts); a shorter cut passes down to
   *  45 %, the label check's own limit (label-check.ts) */
  runtimeTolerance: number;
  /** episodes: Sonarr's runtime is nominal (credits, ads); a long finale passes too */
  tvTolerance: number;
  /** below this average bitrate the file is a stub / sample, not an episode */
  minKbps: number;
  /** a sweep where this share (of at least 5) fails looks like an outage, not corruption: nobody is healed */
  outageShare: number;
  /** decode timeouts allowed before an otherwise clean file is passed with a warning */
  inconclusiveLimit: number;
  nice: boolean;
  ffprobe: string;
  ffmpeg: string;
  pathMap: [string, string][];
}

export function verifyConfigFromEnv(env: NodeJS.ProcessEnv = process.env): VerifyConfig {
  return {
    mode: envMode(env.VERIFY_MODE, 'dry'),
    intervalMin: envNumber(env.VERIFY_INTERVAL_MIN, 5),
    recentDays: envNumber(env.VERIFY_RECENT_DAYS, 7),
    minAgeSec: envNumber(env.VERIFY_MIN_AGE_SEC, 30),
    graceMin: envNumber(env.VERIFY_GRACE_MIN, 15),
    maxPerSweep: envNumber(env.VERIFY_MAX_PER_SWEEP, 4),
    maxHealsPerSweep: envNumber(env.VERIFY_MAX_HEALS_PER_SWEEP, 3),
    concurrency: Math.max(1, Math.min(2, envNumber(env.VERIFY_CONCURRENCY, 1))),
    windows: Math.max(1, Math.min(6, envNumber(env.VERIFY_WINDOWS, 3))),
    windowSec: envNumber(env.VERIFY_WINDOW_SEC, 6),
    windowTimeoutMs: envNumber(env.VERIFY_WINDOW_TIMEOUT_SEC, 60) * 1000,
    probeTimeoutMs: envNumber(env.VERIFY_PROBE_TIMEOUT_SEC, 30) * 1000,
    runtimeTolerance: envNumber(env.VERIFY_RUNTIME_TOLERANCE, 0.55),
    tvTolerance: envNumber(env.VERIFY_TV_TOLERANCE, 0.35),
    minKbps: envNumber(env.VERIFY_MIN_KBPS, 150),
    outageShare: 0.85,
    inconclusiveLimit: envNumber(env.VERIFY_INCONCLUSIVE_LIMIT, 3),
    nice: (env.VERIFY_NICE ?? 'on') !== 'off',
    ffprobe: env.FFPROBE && env.FFPROBE !== 'off' ? env.FFPROBE : 'ffprobe',
    ffmpeg: env.FFMPEG || 'ffmpeg',
    pathMap: envPathMap(env.WARM_PATH_MAP),
  };
}

// ---------------------------------------------------------------- (a) + (b): names and signatures

export const VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.m4v', '.mov', '.webm', '.avi', '.ts', '.m2ts']);
/** executables, scripts, shortcuts, installers, archives: never a video, whatever the rest of the name says */
export const DANGEROUS_EXTENSIONS = new Set(['.exe', '.scr', '.bat', '.cmd', '.lnk', '.com', '.js', '.vbs', '.ps1', '.msi', '.jar', '.iso', '.rar', '.zip', '.7z', '.arj', '.dll', '.sh', '.apk', '.pif', '.hta', '.wsf', '.reg', '.cpl', '.url']);

export type NameVerdict = { ok: true } | { ok: false; reason: string };

export function checkName(path: string): NameVerdict {
  const base = basename(path).toLowerCase();
  const ext = extname(base);
  if (!VIDEO_EXTENSIONS.has(ext)) return { ok: false, reason: DANGEROUS_EXTENSIONS.has(ext) ? `executable-or-archive extension ${ext}` : `not a video extension (${ext || 'none'})` };
  // "movie.exe.mkv" / "movie.scr.mkv": a dangerous extension hiding in front of the video one
  const parts = base.slice(0, base.length - ext.length).split('.').slice(1).map((p) => `.${p}`);
  const hidden = parts.find((p) => DANGEROUS_EXTENSIONS.has(p));
  if (hidden) return { ok: false, reason: `double extension ${hidden}${ext}` };
  return { ok: true };
}

export type SniffKind = 'matroska' | 'mp4' | 'avi' | 'mpegts' | 'm2ts' | 'asf' | 'mpegps' | 'flv' | 'ogg' | 'zero' | 'unknown' | 'pe' | 'elf' | 'macho' | 'script' | 'archive' | 'ole' | 'lnk' | 'text';
export interface Sniff {
  kind: SniffKind;
  /** not a video and not harmless: PE / ELF / script / archive / shortcut / text */
  suspect: boolean;
}

const MALICIOUS_KINDS = new Set<SniffKind>(['pe', 'elf', 'macho', 'script', 'archive', 'ole', 'lnk', 'text']);

export function sniffContainer(b: Buffer): Sniff {
  const r = (kind: SniffKind): Sniff => ({ kind, suspect: MALICIOUS_KINDS.has(kind) });
  const at = (o: number, ...bytes: number[]) => bytes.every((v, i) => b[o + i] === v);
  const asc = (o: number, s: string) => b.length >= o + s.length && b.toString('latin1', o, o + s.length) === s;
  if (b.length < 8) return r('unknown');
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return r('matroska');
  if (asc(4, 'ftyp') || asc(4, 'moov') || asc(4, 'mdat') || asc(4, 'free') || asc(4, 'wide') || asc(4, 'skip') || asc(4, 'pnot')) return r('mp4');
  if (asc(0, 'RIFF') && asc(8, 'AVI ')) return r('avi');
  if (at(0, 0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) return r('asf');
  if (at(0, 0x00, 0x00, 0x01, 0xba) || at(0, 0x00, 0x00, 0x01, 0xb3)) return r('mpegps');
  if (asc(0, 'FLV')) return r('flv');
  if (asc(0, 'OggS')) return r('ogg');
  // MPEG-TS: 0x47 every 188 bytes; M2TS: a 4-byte timestamp first, then 0x47 every 192
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47) && (b.length < 377 || b[376] === 0x47)) return r('mpegts');
  if (b[4] === 0x47 && (b.length < 197 || b[196] === 0x47) && (b.length < 389 || b[388] === 0x47)) return r('m2ts');
  // things that must never sit under a video name
  if (at(0, 0x4d, 0x5a)) return r('pe'); // MZ
  if (at(0, 0x7f, 0x45, 0x4c, 0x46)) return r('elf');
  if (at(0, 0xfe, 0xed, 0xfa, 0xce) || at(0, 0xfe, 0xed, 0xfa, 0xcf) || at(0, 0xce, 0xfa, 0xed, 0xfe) || at(0, 0xcf, 0xfa, 0xed, 0xfe) || at(0, 0xca, 0xfe, 0xba, 0xbe)) return r('macho');
  if (at(0, 0x23, 0x21)) return r('script'); // #!
  if (asc(0, 'PK\x03\x04') || asc(0, 'PK\x05\x06') || asc(0, 'Rar!') || at(0, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c) || at(0, 0x1f, 0x8b) || asc(0, 'BZh') || at(0, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)) return r('archive');
  if (at(0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return r('ole'); // msi, doc
  if (at(0, 0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00)) return r('lnk');
  if (b.every((v) => v === 0)) return r('zero');
  const head = b.subarray(0, Math.min(b.length, 512));
  const printable = head.every((v) => v === 9 || v === 10 || v === 13 || (v >= 32 && v < 127));
  if (printable && head.length >= 16) return r('text'); // a script, an html page, a "how to play" note
  return r('unknown');
}

// ---------------------------------------------------------------- (c): ffprobe

export const KNOWN_VIDEO_CODECS = new Set(['h264', 'hevc', 'av1', 'vp9', 'vp8', 'mpeg4', 'mpeg2video', 'mpeg1video', 'vc1', 'wmv3', 'wmv2', 'wmv1', 'msmpeg4v3', 'msmpeg4v2', 'prores', 'theora', 'h263', 'dvvideo', 'mjpeg', 'vvc']);

export interface ProbeInfo {
  formatName: string;
  durationSec: number;
  /** bits per second as ffprobe reports it (format level) */
  bitRate?: number;
  video?: { codec: string; width: number; height: number };
  videoStreams: number;
  audioStreams: number;
}

export type ProbeOutcome = { ok: true; info: ProbeInfo } | { ok: false; reason: string; timeout?: boolean };

/** `ffprobe -show_format -show_streams -of json` → ProbeInfo (null: nothing usable) */
export function parseFfprobe(json: string): ProbeInfo | null {
  let j: { format?: { format_name?: string; duration?: string; bit_rate?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; disposition?: { attached_pic?: number } }[] };
  try {
    j = JSON.parse(json);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  const streams = j.streams ?? [];
  const vids = streams.filter((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const v = vids[0];
  const dur = Number(j.format?.duration);
  const br = Number(j.format?.bit_rate);
  return {
    formatName: j.format?.format_name ?? '',
    durationSec: Number.isFinite(dur) ? dur : 0,
    ...(Number.isFinite(br) && br > 0 ? { bitRate: br } : {}),
    ...(v ? { video: { codec: v.codec_name ?? '', width: Number(v.width) || 0, height: Number(v.height) || 0 } } : {}),
    videoStreams: vids.length,
    audioStreams: streams.filter((s) => s.codec_type === 'audio').length,
  };
}

export interface RuntimeRule {
  expectedMin?: number;
  tolerance: number;
}

export type InfoVerdict = { ok: true; warnings: string[] } | { ok: false; reason: string };

export function checkInfo(info: ProbeInfo, sizeBytes: number, rule: RuntimeRule, cfg: Pick<VerifyConfig, 'minKbps'>): InfoVerdict {
  const warnings: string[] = [];
  if (!info.video) return { ok: false, reason: 'no video stream' };
  if (!KNOWN_VIDEO_CODECS.has(info.video.codec)) return { ok: false, reason: `unknown video codec "${info.video.codec || '?'}"` };
  const { width, height } = info.video;
  if (width < 160 || height < 90 || width > 8192 || height > 8192) return { ok: false, reason: `implausible resolution ${width}x${height}` };
  if (!(info.durationSec > 0)) return { ok: false, reason: 'no duration' };
  // size sanity: the container's own bitrate × duration must roughly explain the bytes on disk (a truncated copy is much smaller)
  if (info.bitRate) {
    const expected = (info.bitRate * info.durationSec) / 8;
    if (expected > 0 && sizeBytes < expected * 0.8) return { ok: false, reason: `truncated: ${Math.round(sizeBytes / 1e6)} MB on disk for ${Math.round(expected / 1e6)} MB of stream` };
  }
  const kbps = (sizeBytes * 8) / info.durationSec / 1000;
  if (kbps < cfg.minKbps) return { ok: false, reason: `only ${Math.round(kbps)} kbit/s average (stub or sample)` };
  if (rule.expectedMin && rule.expectedMin > 0) {
    const exp = rule.expectedMin * 60;
    const off = (exp - info.durationSec) / exp;
    if (off > rule.tolerance) return { ok: false, reason: `runtime ${Math.round(info.durationSec / 60)} min vs expected ${Math.round(rule.expectedMin)} min (${Math.round(off * 100)}% too short)` };
  } else warnings.push('no expected runtime');
  return { ok: true, warnings };
}

/** where the sampled windows start: ~10 s in, the middle, ~near the end */
export function windowStarts(durationSec: number, n: number, windowSec: number): number[] {
  if (durationSec <= windowSec * 2) return [0];
  const last = Math.max(0, durationSec - windowSec - 15);
  const all = [Math.min(10, durationSec * 0.05), durationSec / 2 - windowSec / 2, last];
  if (n > 3) for (let i = 1; i <= n - 3; i++) all.push((durationSec * i) / (n - 2 + 1));
  const out: number[] = [];
  for (const t of all.slice(0, Math.max(1, n)).map((x) => Math.max(0, Math.round(x * 10) / 10))) if (!out.some((o) => Math.abs(o - t) < windowSec)) out.push(t);
  return out.length ? out : [0];
}

// ---------------------------------------------------------------- runners

export interface MediaRunner {
  stat(path: string): Promise<{ size: number; mtimeMs: number }>;
  head(path: string, n: number): Promise<Buffer>;
  ffprobe(path: string, timeoutMs: number): Promise<ProbeOutcome>;
  /** decode `durSec` of video (+ first audio) from `startSec`; errors are fatal (-xerror) */
  decode(path: string, startSec: number, durSec: number, timeoutMs: number): Promise<{ ok: boolean; timeout?: boolean; reason?: string }>;
}

function run(cmd: string, args: string[], timeoutMs: number, nice: boolean, maxOut = 4 * 1024 * 1024): Promise<{ code: number | null; stdout: string; stderr: string; timeout: boolean; spawnError?: string }> {
  return new Promise((resolve) => {
    const [bin, argv] = nice ? ['nice', ['-n', '19', cmd, ...args]] : [cmd, args];
    let out = '';
    let err = '';
    let timeout = false;
    let done = false;
    const p = spawn(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    const fin = (code: number | null, spawnError?: string) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve({ code, stdout: out, stderr: err, timeout, spawnError });
    };
    const t = setTimeout(() => {
      timeout = true;
      p.kill('SIGKILL');
    }, timeoutMs);
    t.unref?.();
    p.stdout.on('data', (d: Buffer) => {
      if (out.length < maxOut) out += d.toString('utf8');
    });
    p.stderr.on('data', (d: Buffer) => {
      if (err.length < 64 * 1024) err += d.toString('utf8');
    });
    p.on('error', (e) => fin(null, e.message));
    p.on('close', (code) => fin(code));
  });
}

export function mapLocalPath(path: string, map: [string, string][]): string {
  for (const [from, to] of map) if (path.startsWith(from)) return to + path.slice(from.length);
  return path;
}

export function defaultRunner(cfg: Pick<VerifyConfig, 'ffprobe' | 'ffmpeg' | 'nice' | 'pathMap'>): MediaRunner {
  const local = (p: string) => mapLocalPath(p, cfg.pathMap);
  return {
    async stat(path) {
      const s = await fsStat(local(path)); // follows the library symlink to the file on the remote mount
      return { size: s.size, mtimeMs: s.mtimeMs };
    },
    async head(path, n) {
      const fh = await open(local(path), 'r');
      try {
        const buf = Buffer.alloc(n);
        const { bytesRead } = await fh.read(buf, 0, n, 0);
        return buf.subarray(0, bytesRead);
      } finally {
        await fh.close().catch(() => undefined);
      }
    },
    async ffprobe(path, timeoutMs) {
      const r = await run(cfg.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', local(path)], timeoutMs, cfg.nice);
      if (r.spawnError) return { ok: false, reason: `ffprobe unavailable: ${r.spawnError}`, timeout: true };
      if (r.timeout) return { ok: false, reason: 'ffprobe timed out', timeout: true };
      const info = r.code === 0 ? parseFfprobe(r.stdout) : null;
      if (!info) return { ok: false, reason: `ffprobe: ${firstLine(r.stderr) || `exit ${r.code}`}` };
      return { ok: true, info };
    },
    async decode(path, startSec, durSec, timeoutMs) {
      const r = await run(cfg.ffmpeg, ['-v', 'error', '-xerror', '-nostdin', '-ss', String(startSec), '-t', String(durSec), '-i', local(path), '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'], timeoutMs, cfg.nice);
      if (r.spawnError) return { ok: false, timeout: true, reason: `ffmpeg unavailable: ${r.spawnError}` };
      if (r.timeout) return { ok: false, timeout: true, reason: 'decode timed out' };
      // ffmpeg 7 exits 0 on some -xerror aborts, so stderr is read as well; but only corruption-shaped lines condemn a file
      // (a benign "non monotonically increasing dts" on a healthy release must not blocklist it)
      // the mount itself failing is no verdict on the file (the healer's read probes own that)
      if (INFRA.test(r.stderr) && !CORRUPTION.test(r.stderr)) return { ok: false, timeout: true, reason: firstLine(r.stderr) };
      if (r.code !== 0 || CORRUPTION.test(r.stderr)) return { ok: false, reason: (r.stderr.split('\n').find((l) => CORRUPTION.test(l)) ?? firstLine(r.stderr)).trim().slice(0, 200) || `exit ${r.code}` };
      return { ok: true };
    },
  };
}

/** what ffmpeg says when the bytes are damaged (zero-filled holes show as EBML errors, corrupt macroblocks, missing references) */
export const CORRUPTION = /invalid data|corrupt|error while decoding|\bEBML\b|missing reference|invalid nal|decoder thread returned error|error processing packet|overread|concealing|damaged|truncat|partial file|premature|end of file|invalid (?:index|size|level)|cabac|unknown (?:nal|start code)|no start code/i;

export const INFRA = /input\/output error|no such file|transport endpoint|stale file|permission denied|connection (?:reset|refused|timed)|timed out|temporarily unavailable|resource busy|too many open/i;

const firstLine = (s: string): string => (s.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 200);

// ---------------------------------------------------------------- the verifier

export type VerifyStatus = 'pass' | 'fail' | 'malware' | 'inconclusive';

export interface VerifyRecord {
  path: string;
  size: number;
  mtimeMs: number;
  status: VerifyStatus;
  reason?: string;
  warnings?: string[];
  checkedAt: number;
  /** how many times the decode windows only timed out */
  inconclusive?: number;
  durationSec?: number;
  label: string;
  /** "movie:123" / "tv:456" */
  tmdbKey?: string;
  /** "1:11" season:episode pairs */
  episodes?: string[];
  importedAt: number;
  /** what the mode did with it */
  action?: 'healed' | 'dry' | 'none' | 'error';
}

export interface VerifyStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}

export class MemoryVerifyStore implements VerifyStore {
  readonly m = new Map<string, { value: string; at: number }>();
  load() {
    return [...this.m].map(([key, v]) => ({ key, value: v.value, at: v.at }));
  }
  save(key: string, value: string, at: number) {
    this.m.set(key, { value, at });
  }
}

export interface VerifyDeps {
  /** true while a person waits on a Preparing screen (prepare-gate.ts): AltMount imports serially, so this job yields and runs on its next tick */
  busy?: () => boolean;
  /** every file the arrs have on disk (Healer.files) */
  listFiles: () => Promise<LibFile[]>;
  /** the arrs' own recovery (Healer.heal): blocklist the release, delete the file, search again */
  heal: (f: LibFile, reason: string) => Promise<void>;
  runner?: MediaRunner;
  store?: VerifyStore;
  /** a different runtime (minutes) than the arr's, e.g. from the catalog's TMDB details */
  runtimeMin?: (f: LibFile) => Promise<number | undefined> | number | undefined;
  /** the verdicts changed what is available: re-read the library index for these keys ("movie:1", "tv:2") */
  onChange?: (keys: string[]) => void;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  /** every verdict of the sweep, in any mode (proven sources: a pass is proof, a fail ends it) */
  onResult?: (f: LibFile, r: VerifyRecord) => void;
  /** the mount sentinel (mount-guard.ts): while it says the mount is unhealthy no verdict is acted on or recorded (a dead mount is no evidence about a file) */
  mountOk?: () => Promise<boolean>;
  /** a file that played fault-free for minutes (proven source): not verified again, and never hidden by the gate */
  isProven?: (f: Pick<LibFile, 'path' | 'fileId' | 'importedAt'>) => boolean;
}

export interface VerifySweep {
  at: number;
  considered: number;
  checked: number;
  pass: number;
  fail: number;
  malware: number;
  inconclusive: number;
  healed: number;
  outage: boolean;
  skipped?: string;
}

/** the last two path segments: the Jellyfin path (/media/tv/Show/S01/e.mkv) and the arr's path agree on these even when the roots differ */
const RETRY_INCONCLUSIVE_MS = 3 * 60_000;

export const pathTail = (p: string): string => p.split('/').filter(Boolean).slice(-3).join('/').toLowerCase();

interface Known {
  importedAt: number;
  fileId?: number;
  tmdbKey?: string;
  episodes: string[];
  label: string;
}

export class Verifier {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private recs = new Map<string, VerifyRecord>();
  /** what the last listing said about each file (for the gate) */
  private known = new Map<string, Known>();
  private baseline: number;
  private runner: MediaRunner;
  private now: () => number;
  private store: VerifyStore;
  last: VerifySweep | null = null;
  counters = { sweeps: 0, pass: 0, fail: 0, malware: 0, inconclusive: 0, healed: 0, dry: 0 };

  constructor(readonly cfg: VerifyConfig, private d: VerifyDeps) {
    this.now = d.now ?? Date.now;
    this.runner = d.runner ?? defaultRunner(cfg);
    this.store = d.store ?? new MemoryVerifyStore();
    this.baseline = this.now();
    let base: number | null = null;
    for (const r of this.store.load()) {
      if (r.key === '__baseline') base = Number(r.value) || null;
      else
        try {
          this.recs.set(r.key, JSON.parse(r.value) as VerifyRecord);
        } catch {
          /* damaged row: the file is simply checked again */
        }
    }
    if (base) this.baseline = base;
    else this.store.save('__baseline', String(this.baseline), this.baseline);
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off';
  }

  start(): void {
    if (!this.enabled) return;
    const tick = () => {
      void this.sweep().catch((e) => this.d.log?.('verify sweep failed', { error: String(e) }));
      this.timer = setTimeout(tick, this.cfg.intervalMin * 60_000);
      this.timer.unref?.();
    };
    this.timer = setTimeout(tick, 2 * 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---------- results ----------
  record(path: string): VerifyRecord | undefined {
    return this.recs.get(path);
  }
  records(): VerifyRecord[] {
    return [...this.recs.values()];
  }

  private put(r: VerifyRecord): void {
    this.recs.set(r.path, r);
    this.store.save(r.path, JSON.stringify(r), r.checkedAt);
  }

  // ---------- availability truth ----------
  /**
   * May this library file be shown as available? Always true unless VERIFY_MODE=on. Unknown files (never listed) pass: the gate
   * only ever hides what it has seen and judged.
   */
  allows(path: string): boolean {
    if (this.cfg.mode !== 'on') return true;
    const k = this.known.get(path);
    let rec = this.recs.get(path);
    if (rec && k && rec.importedAt !== k.importedAt) rec = undefined; // a verdict about an earlier file under this name
    if (rec && (rec.status === 'fail' || rec.status === 'malware')) return false;
    if (rec?.status === 'pass') return true;
    if (!k) return true;
    if (this.d.isProven?.({ path, fileId: k.fileId ?? -1, importedAt: k.importedAt })) return true;
    // not verified (yet): young files count as available; so do files that predate the gate (the healer watches those)
    if (k.importedAt < this.baseline) return true;
    return this.now() - k.importedAt < this.cfg.graceMin * 60_000;
  }

  /** library paths (last segments) that must not be shown, for the TMDB index filter */
  blockedTails(): Set<string> {
    const out = new Set<string>();
    if (this.cfg.mode !== 'on') return out;
    for (const p of this.known.keys()) if (!this.allows(p)) out.add(pathTail(p));
    return out;
  }

  /** "season:episode" pairs of a show that must not be shown as available */
  blockedEpisodes(tmdbId: number): Set<string> {
    const out = new Set<string>();
    if (this.cfg.mode !== 'on') return out;
    for (const [p, k] of this.known) if (k.tmdbKey === `tv:${tmdbId}` && !this.allows(p)) for (const e of k.episodes) out.add(e);
    return out;
  }

  // ---------- one file ----------
  private rule(f: LibFile, runtime: number | undefined): RuntimeRule {
    return { expectedMin: runtime ?? f.runtimeMin, tolerance: f.kind === 'radarr' ? this.cfg.runtimeTolerance : this.cfg.tvTolerance };
  }

  /** the verdict for one file (no side effects except the cache write) */
  async verifyFile(f: LibFile): Promise<VerifyRecord> {
    const t = this.now();
    const base: VerifyRecord = {
      path: f.path, size: 0, mtimeMs: 0, status: 'pass', checkedAt: t, label: f.label, importedAt: f.importedAt,
      ...(f.tmdbId ? { tmdbKey: `${f.kind === 'radarr' ? 'movie' : 'tv'}:${f.tmdbId}` } : {}),
      ...(f.episodes?.length ? { episodes: f.episodes.map((e) => `${e.season}:${e.episode}`) } : {}),
    };
    const done = (status: VerifyStatus, reason?: string, extra: Partial<VerifyRecord> = {}): VerifyRecord => ({ ...base, ...extra, status, ...(reason ? { reason } : {}), checkedAt: this.now() });

    // (a) the name
    const nm = checkName(f.path);
    if (!nm.ok) return done('malware', nm.reason);

    let st: { size: number; mtimeMs: number };
    try {
      st = await this.runner.stat(f.path);
    } catch (e) {
      // not readable now: the healer's probe owns "file is gone"; this is no verdict
      return this.inconclusive(base, `stat: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
    Object.assign(base, { size: st.size, mtimeMs: st.mtimeMs });
    if (st.size < 1024) return done('fail', 'empty file');

    // (b) the signature
    let head: Buffer;
    try {
      head = await this.runner.head(f.path, 1024);
    } catch (e) {
      return this.inconclusive(base, `read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
    const sn = sniffContainer(head);
    if (sn.suspect) return done('malware', `${sn.kind} content under a video name`);
    if (sn.kind === 'zero') return done('fail', 'zero-filled head');
    if (sn.kind === 'unknown') return done('fail', 'unrecognised container signature');

    // (c) ffprobe
    const pr = await this.runner.ffprobe(f.path, this.cfg.probeTimeoutMs);
    if (!pr.ok) return pr.timeout ? this.inconclusive(base, pr.reason) : done('fail', pr.reason);
    const runtime = await Promise.resolve(this.d.runtimeMin?.(f)).catch(() => undefined);
    const iv = checkInfo(pr.info, st.size, this.rule(f, runtime), this.cfg);
    if (!iv.ok) return done('fail', iv.reason, { durationSec: pr.info.durationSec });
    const warnings = [...iv.warnings];

    // (d) sampled decode windows; a failing window is looked at once more before it condemns the file
    let timeouts = 0;
    for (const start of windowStarts(pr.info.durationSec, this.cfg.windows, this.cfg.windowSec)) {
      let w = await this.runner.decode(f.path, start, this.cfg.windowSec, this.cfg.windowTimeoutMs);
      if (!w.ok && !w.timeout) w = await this.runner.decode(f.path, start, this.cfg.windowSec, this.cfg.windowTimeoutMs);
      if (w.ok) continue;
      if (w.timeout) {
        timeouts++;
        continue;
      }
      return done('fail', `decode error at ${Math.round(start)}s: ${w.reason ?? 'unknown'}`, { durationSec: pr.info.durationSec });
    }
    if (timeouts) {
      const prev = this.recs.get(f.path);
      const n = (prev?.importedAt === f.importedAt ? prev.inconclusive ?? 0 : 0) + 1;
      // a cold mount can be slow for days; the healer's read probe is the safety net. After a few tries, pass with a warning.
      if (n < this.cfg.inconclusiveLimit) return done('inconclusive', `${timeouts} decode window(s) timed out`, { inconclusive: n, durationSec: pr.info.durationSec });
      base.inconclusive = n;
      warnings.push(`${timeouts} decode window(s) timed out (${n} tries)`);
    }
    return done('pass', undefined, { warnings: warnings.length ? warnings : undefined, durationSec: pr.info.durationSec });
  }

  private inconclusive(base: VerifyRecord, reason: string): VerifyRecord {
    const prev = this.recs.get(base.path);
    const n = (prev?.importedAt === base.importedAt ? prev.inconclusive ?? 0 : 0) + 1;
    // fail open after a few tries (ffprobe missing, a mount too slow to read): the healer's read probes still watch the file
    if (n >= this.cfg.inconclusiveLimit) return { ...base, status: 'pass', warnings: [`unverified after ${n} tries: ${reason}`], inconclusive: n, checkedAt: this.now() };
    return { ...base, status: 'inconclusive', reason, inconclusive: n, checkedAt: this.now() };
  }

  // ---------- the sweep ----------
  async sweep(): Promise<VerifySweep> {
    if (this.running) return this.last ?? { at: this.now(), considered: 0, checked: 0, pass: 0, fail: 0, malware: 0, inconclusive: 0, healed: 0, outage: false, skipped: 'busy' };
    this.running = true;
    const res: VerifySweep = { at: this.now(), considered: 0, checked: 0, pass: 0, fail: 0, malware: 0, inconclusive: 0, healed: 0, outage: false };
    try {
      if (!this.enabled) return (this.last = { ...res, skipped: 'off' });
      if (this.d.busy?.()) return (this.last = { ...res, skipped: 'user-prepare-active' });
      this.counters.sweeps++;
      const all = await this.d.listFiles();
      this.known = new Map(all.map((f) => [f.path, { importedAt: f.importedAt, fileId: f.fileId, tmdbKey: f.tmdbId ? `${f.kind === 'radarr' ? 'movie' : 'tv'}:${f.tmdbId}` : undefined, episodes: (f.episodes ?? []).map((e) => `${e.season}:${e.episode}`), label: f.label }]));
      // a re-imported file (new mtime / size) is a new file: its old verdict does not apply
      const t = this.now();
      const todo = all
        .filter((f) => t - f.importedAt < this.cfg.recentDays * 86_400_000 && t - f.importedAt >= this.cfg.minAgeSec * 1000)
        .filter((f) => !this.d.isProven?.(f)) // watched fault-free for minutes: confirmed already
        .sort((a, b) => b.importedAt - a.importedAt); // newest first: the one somebody is about to play
      res.considered = todo.length;
      const pending: LibFile[] = [];
      for (const f of todo) {
        const r = this.recs.get(f.path);
        if (!r) {
          pending.push(f);
          continue;
        }
        if (r.status === 'inconclusive') {
          if (t - r.checkedAt >= RETRY_INCONCLUSIVE_MS) pending.push(f);
          continue;
        }
        if (r.importedAt !== f.importedAt) pending.push(f); // replaced by a newer import under the same path
        else if (this.cfg.mode === 'on' && (r.status === 'fail' || r.status === 'malware') && r.action !== 'healed') pending.push(f); // dry verdict, over-budget or failed heal: act now
      }
      const batch = pending.slice(0, this.cfg.maxPerSweep);
      const results: { f: LibFile; r: VerifyRecord }[] = [];
      let next = 0;
      const worker = async () => {
        for (;;) {
          const i = next++;
          if (i >= batch.length) return;
          const f = batch[i];
          let r: VerifyRecord;
          try {
            r = await this.verifyFile(f);
            // a mtime / size change since the cached verdict means a different file: verifyFile already judged the new one
          } catch (e) {
            r = { path: f.path, size: 0, mtimeMs: 0, status: 'inconclusive', reason: `verify error: ${String(e)}`, checkedAt: this.now(), label: f.label, importedAt: f.importedAt };
          }
          results.push({ f, r });
        }
      };
      await Promise.all(Array.from({ length: Math.min(this.cfg.concurrency, batch.length) }, worker));
      res.checked = results.length;
      for (const { r } of results) {
        if (r.status === 'pass') res.pass++;
        else if (r.status === 'fail') res.fail++;
        else if (r.status === 'malware') res.malware++;
        else res.inconclusive++;
      }
      // many hard failures at once is the mount / provider / ffmpeg, not many corrupt files — except malware, which is about the file's own bytes
      const hard = results.filter((x) => x.r.status === 'fail').length;
      if (results.length >= 5 && hard / results.length >= this.cfg.outageShare) {
        res.outage = true;
        this.d.log?.('verify: looks like an outage, not corruption — leaving everything alone', { checked: results.length, failed: hard });
      }
      // a stale / unmounted remote makes reads fail like corrupt files: before any demotion ask the sentinel; if it fails, record nothing
      // (no strike, no heal) and look again next sweep
      let mountDown = false;
      if (this.d.mountOk && results.some((x) => x.r.status === 'fail' || x.r.status === 'malware') && !(await this.d.mountOk().catch(() => false))) {
        mountDown = true;
        res.outage = true;
        this.d.log?.('verify: the mount is not healthy — failures not acted on or recorded, will retry', { checked: results.length });
      }
      const changed: string[] = [];
      let heals = 0;
      for (const { f, r } of results) {
        if ((res.outage && r.status === 'fail') || (mountDown && r.status === 'malware')) {
          // not recorded: it will be looked at again
          continue;
        }
        const hardStatus = r.status === 'fail' || r.status === 'malware';
        const prev = this.recs.get(f.path);
        if (hardStatus) {
          const why = `verify:${r.reason ?? r.status}`;
          const action = r.status === 'malware' ? 'verify.malware-suspect' : 'verify.fail';
          if (this.cfg.mode === 'dry') {
            r.action = 'dry';
            this.counters.dry++;
            this.d.audit?.add({ actor: 'verify', actorName: 'Verify', action: `${action}.dry`, target: f.label, ok: true, detail: { path: f.path, reason: r.reason, dry: true } });
          } else if (heals < this.cfg.maxHealsPerSweep) {
            heals++;
            try {
              await this.d.heal(f, why);
              r.action = 'healed';
              res.healed++;
              this.counters.healed++;
              this.d.audit?.add({ actor: 'verify', actorName: 'Verify', action, target: f.label, ok: true, detail: { path: f.path, reason: r.reason, size: r.size } });
            } catch (e) {
              r.action = 'error';
              this.d.audit?.add({ actor: 'verify', actorName: 'Verify', action, target: f.label, ok: false, detail: { path: f.path, reason: r.reason, error: String(e) } });
            }
          } else r.action = 'none'; // over the per-sweep heal budget: stays flagged (hidden), healed next sweep
        }
        if (r.status === 'pass') this.counters.pass++;
        else if (r.status === 'fail') this.counters.fail++;
        else if (r.status === 'malware') this.counters.malware++;
        else this.counters.inconclusive++;
        this.put(r);
        try {
          this.d.onResult?.(f, r);
        } catch (e) {
          this.d.log?.('verify: onResult failed', { error: String(e) });
        }
        if ((r.status !== prev?.status) && r.tmdbKey) changed.push(r.tmdbKey);
        this.d.log?.('verify', { file: f.label, status: r.status, reason: r.reason, action: r.action });
      }
      if (changed.length) this.d.onChange?.([...new Set(changed)]);
      return (this.last = res);
    } finally {
      this.running = false;
    }
  }

  /** counts for the admin endpoint */
  summary(): { mode: VerifyMode; records: number; pass: number; fail: number; malware: number; inconclusive: number; dry: number; counters: Verifier['counters']; last: VerifySweep | null; recentFailures: { label: string; status: VerifyStatus; reason?: string; at: string; action?: string }[] } {
    const rs = this.records();
    const n = (s: VerifyStatus) => rs.filter((r) => r.status === s).length;
    return {
      mode: this.cfg.mode,
      records: rs.length,
      pass: n('pass'),
      fail: n('fail'),
      malware: n('malware'),
      inconclusive: n('inconclusive'),
      dry: rs.filter((r) => r.action === 'dry').length,
      counters: this.counters,
      last: this.last,
      recentFailures: rs.filter((r) => r.status === 'fail' || r.status === 'malware').sort((a, b) => b.checkedAt - a.checkedAt).slice(0, 20).map((r) => ({ label: r.label, status: r.status, reason: r.reason, at: new Date(r.checkedAt).toISOString(), action: r.action })),
    };
  }
}
