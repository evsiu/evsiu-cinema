// Keeps the timings the devices take of themselves (shared/feel.ts): one JSON line each, a file per day, KEEP_DAYS, at most MAX_BYTES a
// day. Read back with GET /api/feel (admin), or straight from <CACHE_DIR>/feel/ on the server.
import { appendFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanEnv, cleanRow, deviceOf, summarise, type FeelEnv, type FeelLine, type FeelRecord, type FeelRow } from '../../shared/feel';

export const FEEL_MAX_BODY = 48 * 1024;
const MAX_ROWS = 80; // per post
const MAX_BYTES = 8 * 1024 * 1024;
const KEEP_DAYS = 14;
const DAY = 86_400_000;
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

export class FeelStore {
  private pruned = '';

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  /** @returns how many rows were kept */
  async add(raw: unknown, from: { ua: string; net: string }): Promise<number> {
    const b = (raw ?? {}) as { env?: unknown; rows?: unknown };
    const env = cleanEnv(b.env);
    const rows = (Array.isArray(b.rows) ? b.rows.slice(0, MAX_ROWS) : []).map(cleanRow).filter((r): r is FeelRow => r !== null);
    return this.keep(rows, env, from);
  }

  async keep(rows: FeelRow[], env: FeelEnv, from: { ua: string; net: string }): Promise<number> {
    if (!rows.length) return 0;
    const at = this.now();
    const device = deviceOf(from.ua, env.form);
    try {
      await this.prune(dayOf(at));
      const f = join(this.dir, `${dayOf(at)}.jsonl`);
      if ((await stat(f).then((s) => s.size).catch(() => 0)) > MAX_BYTES) return 0;
      await appendFile(f, rows.map((r) => JSON.stringify({ at, device, net: from.net, env, ...r } satisfies FeelRecord) + '\n').join(''));
      return rows.length;
    } catch {
      return 0; // a full disk never fails a page
    }
  }

  async read(q: { days?: number; device?: string; net?: string; kind?: string } = {}): Promise<FeelRecord[]> {
    const since = this.now() - Math.min(KEEP_DAYS, Math.max(1, q.days || KEEP_DAYS)) * DAY;
    const out: FeelRecord[] = [];
    for (const f of (await readdir(this.dir).catch(() => [] as string[])).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) >= dayOf(since)).sort()) {
      for (const line of (await readFile(join(this.dir, f), 'utf8').catch(() => '')).split('\n')) {
        if (!line) continue;
        try {
          const r = JSON.parse(line) as FeelRecord;
          if (r.at >= since && (!q.device || r.device.toLowerCase().includes(q.device.toLowerCase())) && (!q.net || r.net === q.net) && (!q.kind || r.k === q.kind)) out.push(r);
        } catch {
          /* a line cut off by a restart */
        }
      }
    }
    return out;
  }

  async summary(q: Parameters<FeelStore['read']>[0] = {}): Promise<{ rows: number; lines: FeelLine[] }> {
    const rows = await this.read(q);
    return { rows: rows.length, lines: summarise(rows) };
  }

  /** once a day: makes the folder, drops what is older than KEEP_DAYS */
  private async prune(today: string): Promise<void> {
    if (this.pruned === today) return;
    await mkdir(this.dir, { recursive: true });
    this.pruned = today;
    const cut = dayOf(this.now() - KEEP_DAYS * DAY);
    for (const f of await readdir(this.dir)) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cut) await rm(join(this.dir, f)).catch(() => undefined);
  }
}
