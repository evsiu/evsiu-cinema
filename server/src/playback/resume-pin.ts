// Resume-window pins (13 Dec 2026). AltMount's segment cache keeps the first 800 MB and last 16 MB of every opened file past its
// size cap (AltMount evsiu.11, segcache/pins.go). The resume point is the other cold read: Spider-Man: Brand New Day came back after
// the 12 h clear-out and its first picture at the 5:41 resume took 14 s, read from Usenet. When a play stops, this asks AltMount to
// pin the segments around where it will resume (POST /api/evsiu/pin), so the next start there reads from disk. Best effort: an
// AltMount without the route (404), a file inside an archive (422) or a failed probe changes nothing.
import { execFile } from 'node:child_process';

export interface ResumePinConfig {
  url: string;
  apiKey: string;
  /** the rclone mount root that mirrors AltMount's tree (RCLONE_MOUNT_ROOT, else the first WARM_ROOTS) */
  root: string;
  /** bytes kept before the keyframe the resume starts from, and after it */
  backBytes: number;
  aheadBytes: number;
  /** ffprobe binary (finds the keyframe's byte offset from the file's index), or null to estimate from the position */
  ffprobe: string | null;
  timeoutMs: number;
}

const MB = 1024 * 1024;

export function resumePinConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ResumePinConfig | null {
  if ((env.RESUME_PIN ?? 'on').toLowerCase() === 'off') return null;
  const url = (env.ALTMOUNT_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = (env.ALTMOUNT_API_KEY ?? '').trim();
  const root = (env.RCLONE_MOUNT_ROOT || (env.WARM_ROOTS ?? '').split(',')[0] || '').trim().replace(/\/+$/, '');
  if (!url || !apiKey || !root) return null;
  const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    url,
    apiKey,
    root,
    backBytes: num(env.RESUME_PIN_BACK_MB, 16) * MB,
    aheadBytes: num(env.RESUME_PIN_AHEAD_MB, 160) * MB,
    ffprobe: env.FFPROBE === 'off' ? null : env.FFPROBE ?? 'ffprobe',
    timeoutMs: num(env.RESUME_PIN_TIMEOUT_SEC, 15) * 1000,
  };
}

export interface ResumePinDeps {
  fetchImpl: typeof fetch;
  /** Jellyfin's path → the real file under the mount root (warm.ts localPath), or null */
  localPath: (path: string) => Promise<string | null>;
  /** byte offset of the video keyframe a play at `sec` starts from, or null */
  keyframePos?: (file: string, sec: number) => Promise<number | null>;
}

export interface ResumePinInput {
  path: string;
  positionSec: number;
  sizeBytes: number;
  durationSec: number;
}

/** the byte window to pin, or null when there is nothing worth pinning (start of the file: the head pin has it; the end: finished) */
export function resumeWindow(cfg: Pick<ResumePinConfig, 'backBytes' | 'aheadBytes'>, input: Omit<ResumePinInput, 'path'>, keyframe: number | null): { from: number; to: number } | null {
  const { positionSec, sizeBytes, durationSec } = input;
  if (!(positionSec >= 60) || !(durationSec > 0) || !(sizeBytes > 0) || positionSec >= durationSec * 0.95) return null;
  // without the file's index: proportional, with the window widened by 0.5 % of the file each way (VBR drift)
  const pos = keyframe ?? Math.floor(sizeBytes * (positionSec / durationSec));
  const slack = keyframe == null ? Math.floor(sizeBytes * 0.005) : 0;
  const from = Math.max(0, pos - cfg.backBytes - slack);
  const to = Math.min(sizeBytes, pos + cfg.aheadBytes + slack);
  return to > from ? { from, to } : null;
}

export class ResumePinner {
  constructor(private readonly cfg: ResumePinConfig, private readonly deps: ResumePinDeps) {}

  async pin(input: ResumePinInput): Promise<{ pinned: number; cached: number } | null> {
    if (!resumeWindow(this.cfg, input, 0)) return null;
    const local = await this.deps.localPath(input.path).catch(() => null);
    if (!local || !local.startsWith(`${this.cfg.root}/`)) return null;
    const probe = this.deps.keyframePos ?? (this.cfg.ffprobe ? ffprobeKeyframePos(this.cfg.ffprobe, this.cfg.timeoutMs) : null);
    const kf = probe ? await probe(local, input.positionSec).catch(() => null) : null;
    const w = resumeWindow(this.cfg, input, kf != null && kf >= 0 && kf < input.sizeBytes ? kf : null);
    if (!w) return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.cfg.timeoutMs);
    try {
      const r = await this.deps.fetchImpl(`${this.cfg.url}/api/evsiu/pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.cfg.apiKey },
        body: JSON.stringify({ path: local.slice(this.cfg.root.length), from: w.from, to: w.to, slot: 'resume' }),
        signal: ctl.signal,
      });
      if (!r.ok) return null;
      const j = (await r.json().catch(() => null)) as { pinned?: number; cached?: number } | null;
      return j && typeof j.pinned === 'number' ? { pinned: j.pinned, cached: j.cached ?? 0 } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** ffprobe seeks to the keyframe at or before `sec` (through the file's index) and prints the first video packet's byte offset */
export function ffprobeKeyframePos(bin: string, timeoutMs: number): (file: string, sec: number) => Promise<number | null> {
  return (file, sec) =>
    new Promise((resolve) => {
      execFile(
        bin,
        ['-v', 'error', '-read_intervals', `${sec.toFixed(3)}%+#1`, '-select_streams', 'v:0', '-show_entries', 'packet=pos', '-of', 'csv=p=0', file],
        { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve(null);
          const n = Number(String(stdout).split('\n').find((l) => /^\d+$/.test(l.trim()))?.trim());
          resolve(Number.isFinite(n) ? n : null);
        },
      );
    });
}
