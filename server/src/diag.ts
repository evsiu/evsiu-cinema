// Device diagnostics (20 Dec 2026, Edison: "can we ... get all the adb debugging somehow"): the TV apps (evsiu Media, evsiu Home)
// send what ADB would have shown, for our own apps only: their own log lines, crash and freeze reports (Android's exit records,
// main-thread stacks), what each play really used (decoders, HDR, audio passthrough, dropped frames), frame times per screen and the
// device report. Kept on disk as one JSON line per report (a day per file, a week, at most MAX_BYTES a day) plus the newest in
// memory; an admin reads them back with GET /api/diag. Nothing here can reach the device: it only receives (a test mode command
// line's output arrives here as kind "shell", see shared/testmode.ts).
import { appendFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface DiagReport {
  at: number;
  device: string;
  app: string;
  version: string;
  kind: string;
  profile: string;
  body: unknown;
}

const KINDS = new Set(['log', 'crash', 'anr', 'freeze', 'exit', 'play', 'frames', 'device', 'note', 'shell']);
export const DIAG_MAX_BODY = 192 * 1024;
const MAX_BYTES = 40 * 1024 * 1024; // per day file
const KEEP_DAYS = 7;
const MEMORY = 300;

export function parseDiag(raw: unknown, profile: string, now: number): DiagReport | null {
  const b = (raw ?? {}) as Record<string, unknown>;
  const device = String(b.device ?? '');
  const app = String(b.app ?? '');
  const kind = String(b.kind ?? '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(device)) return null;
  if (!/^[a-z][a-z0-9.]{2,63}$/.test(app)) return null;
  if (!KINDS.has(kind)) return null;
  return { at: now, device, app, version: String(b.version ?? '').slice(0, 40), kind, profile, body: b.body ?? null };
}

export class DiagStore {
  private readonly recent: DiagReport[] = [];
  private ready: Promise<void> | null = null;

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  private file(at: number): string {
    return join(this.dir, new Date(at).toISOString().slice(0, 10) + '.jsonl');
  }

  async add(r: DiagReport): Promise<boolean> {
    this.recent.push(r);
    if (this.recent.length > MEMORY) this.recent.splice(0, this.recent.length - MEMORY);
    try {
      this.ready ??= mkdir(this.dir, { recursive: true }).then(() => this.prune());
      await this.ready;
      const f = this.file(r.at);
      const size = await stat(f).then((s) => s.size).catch(() => 0);
      if (size > MAX_BYTES) return false;
      await appendFile(f, JSON.stringify(r) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  /** newest first; filters by device / kind / app and a since time */
  list(q: { device?: string; kind?: string; app?: string; since?: number; limit?: number }): DiagReport[] {
    const limit = Math.min(Math.max(1, q.limit ?? 50), MEMORY);
    const out: DiagReport[] = [];
    for (let i = this.recent.length - 1; i >= 0 && out.length < limit; i--) {
      const r = this.recent[i]!;
      if (q.device && r.device !== q.device) continue;
      if (q.kind && r.kind !== q.kind) continue;
      if (q.app && r.app !== q.app) continue;
      if (q.since && r.at < q.since) continue;
      out.push(r);
    }
    return out;
  }

  /** one line per device: what last reported, when */
  devices(): Array<{ device: string; app: string; version: string; last: number; kinds: Record<string, number> }> {
    const m = new Map<string, { device: string; app: string; version: string; last: number; kinds: Record<string, number> }>();
    for (const r of this.recent) {
      const k = r.device + '/' + r.app;
      const e = m.get(k) ?? { device: r.device, app: r.app, version: r.version, last: 0, kinds: {} };
      e.last = Math.max(e.last, r.at);
      e.version = r.version || e.version;
      e.kinds[r.kind] = (e.kinds[r.kind] ?? 0) + 1;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.last - a.last);
  }

  private async prune(): Promise<void> {
    const cut = new Date(this.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const f of await readdir(this.dir).catch(() => [] as string[])) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cut) await rm(join(this.dir, f)).catch(() => undefined);
    }
  }
}
