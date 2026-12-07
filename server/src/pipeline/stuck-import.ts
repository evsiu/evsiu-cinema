// Stuck-import watchdog. AltMount v0.3.2 analyses a RAR release under a hard 10-minute context deadline ("failed to iterate RAR
// archive ... context deadline exceeded"); an obfuscated multi-part RAR NZB sits in the Sonarr / Radarr queue as 'downloading' with no
// progress for the whole 10 minutes before it fails and the arr tries the next release. Good releases import in ~5-15 s and bad ones
// fast-fail in ~3 s, so one bad release costs a viewer 10 minutes. This watchdog removes such an item early:
//   DELETE /api/v3/queue/{id}?removeFromClient=true&blocklist=true&skipRedownload=false  (the arr blocklists it and searches the next best)
// An item is stuck when: usenet, trackedDownloadState 'downloading', status 'downloading', sizeleft == size (no progress), older than
// STUCK_IMPORT_SEC (240), and FEWER than STUCK_IMPORT_WORKERS (2) other items are older (otherwise it is merely waiting for a worker).
// Safety: at most 2 removals per tick; an instance whose health reports the download client unavailable is skipped; a title imported in
// the last 10 minutes is left alone; STUCK_IMPORT=off disables everything.
// The arr blocklists the release itself, so the heal note recorded here is kind 'timeout' (re-verifiable by the NNTP prober, not a hard fact).
import { arrCall } from '../arr/arrhttp';
import { envNumber } from '../envparse';
import { type BlocklistArr, type HealNoteStore } from './blocklist-audit';

export interface StuckConfig {
  enabled: boolean;
  everySec: number;
  stuckSec: number;
  workers: number;
  maxPerTick: number;
}
export const stuckConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): StuckConfig => ({
  enabled: (env.STUCK_IMPORT ?? 'on').toLowerCase() !== 'off',
  everySec: 20,
  stuckSec: envNumber(env.STUCK_IMPORT_SEC, 240),
  workers: Math.max(1, envNumber(env.STUCK_IMPORT_WORKERS, 2)),
  maxPerTick: 2,
});

export interface StuckDeps {
  instances: BlocklistArr[];
  fetchImpl: typeof fetch;
  audit?: { add(r: { actor?: string; actorName?: string; action: string; target?: string; ok?: boolean; detail?: Record<string, unknown> }): unknown };
  notes?: HealNoteStore;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}

export interface QueueRecord {
  id: number;
  title?: string;
  protocol?: string;
  status?: string;
  trackedDownloadState?: string;
  size?: number;
  sizeleft?: number;
  added?: string;
}
interface Health { source?: string; type?: string; message?: string }
interface HistoryRec { eventType?: string; sourceTitle?: string; date?: string }

export interface StuckCounters { ticks: number; seen: number; removed: number; failed: number; skippedClientDown: number; skippedImported: number; capped: number; lastAt: number | null; lastTitle: string | null }

const CLIENT_DOWN = /^DownloadClient(Status)?Check$/;
const titleKey = (t: string) => t.trim().toLowerCase();

export class StuckImportWatchdog {
  private timer?: NodeJS.Timeout;
  private running?: Promise<string[]>;
  private now: () => number;
  readonly counters: StuckCounters = { ticks: 0, seen: 0, removed: 0, failed: 0, skippedClientDown: 0, skippedImported: 0, capped: 0, lastAt: null, lastTitle: null };

  constructor(private cfg: StuckConfig, private deps: StuckDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (!this.cfg.enabled || this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => undefined), this.cfg.everySec * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** one pass over every instance; returns the titles removed */
  tick(): Promise<string[]> {
    if (!this.cfg.enabled) return Promise.resolve([]);
    if (this.running) return this.running;
    this.running = this.pass()
      .catch((e) => {
        this.deps.log?.('stuck import: pass failed', { error: String(e) });
        return [] as string[];
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private isStuckShape(r: QueueRecord): boolean {
    return (r.protocol ?? '').toLowerCase() === 'usenet' && r.trackedDownloadState === 'downloading' && r.status === 'downloading';
  }

  private async pass(): Promise<string[]> {
    this.counters.ticks++;
    const now = this.now();
    const usenet: { inst: BlocklistArr; r: QueueRecord; at: number }[] = [];
    const down = new Set<string>();
    for (const inst of this.deps.instances) {
      let recs: QueueRecord[] = [];
      try {
        const q = await arrCall<{ records?: QueueRecord[] }>(this.deps.fetchImpl, inst.e, 'GET', '/api/v3/queue', { page: 1, pageSize: 100 }, undefined, 20_000);
        recs = q?.records ?? [];
      } catch (e) {
        this.deps.log?.('stuck import: queue read failed', { app: inst.name, error: String(e) });
        continue;
      }
      for (const r of recs) {
        if (this.isStuckShape(r)) {
          const at = Date.parse(r.added ?? '');
          if (Number.isFinite(at)) usenet.push({ inst, r, at });
        }
      }
    }
    if (!usenet.length) return [];
    this.counters.seen += usenet.length;
    // candidates: no progress, old enough, and not merely waiting for one of the AltMount workers (fewer than `workers` items older)
    const cands = usenet
      .filter(({ r, at }) => (r.size ?? 0) > 0 && r.sizeleft === r.size && now - at > this.cfg.stuckSec * 1000)
      .filter(({ at }) => usenet.filter((o) => o.at < at).length < this.cfg.workers)
      .sort((a, b) => a.at - b.at);
    if (!cands.length) return [];
    const importedCache = new Map<string, Set<string>>();
    const removed: string[] = [];
    for (const c of cands) {
      const name = c.inst.name;
      if (!down.has(name) && !importedCache.has(name)) {
        let clientDown = false;
        try {
          const h = await arrCall<Health[]>(this.deps.fetchImpl, c.inst.e, 'GET', '/api/v3/health', {}, undefined, 20_000);
          clientDown = (h ?? []).some((x) => CLIENT_DOWN.test(x.source ?? ''));
        } catch {
          clientDown = true; // cannot tell: do nothing
        }
        if (clientDown) down.add(name);
        else {
          const set = new Set<string>();
          try {
            const since = new Date(now - 10 * 60_000).toISOString();
            const h = await arrCall<HistoryRec[] | { records?: HistoryRec[] }>(this.deps.fetchImpl, c.inst.e, 'GET', '/api/v3/history/since', { date: since, eventType: 'downloadFolderImported' }, undefined, 20_000);
            for (const e of Array.isArray(h) ? h : h?.records ?? []) if (e.eventType === 'downloadFolderImported' && e.sourceTitle) set.add(titleKey(e.sourceTitle));
          } catch {
            /* an unreadable history means no veto from it */
          }
          importedCache.set(name, set);
        }
      }
      if (down.has(name)) {
        this.counters.skippedClientDown++;
        continue;
      }
      if (c.r.title && importedCache.get(name)?.has(titleKey(c.r.title))) {
        this.counters.skippedImported++;
        continue;
      }
      if (removed.length >= this.cfg.maxPerTick) {
        this.counters.capped++;
        continue;
      }
      const title = c.r.title ?? `queue ${c.r.id}`;
      const ageSec = Math.round((now - c.at) / 1000);
      try {
        await arrCall(this.deps.fetchImpl, c.inst.e, 'DELETE', `/api/v3/queue/${c.r.id}`, { removeFromClient: true, blocklist: true, skipRedownload: false }, undefined, 30_000);
        removed.push(title);
        this.counters.removed++;
        this.counters.lastAt = now;
        this.counters.lastTitle = title;
        this.deps.notes?.put(title, { reason: `stuck-import: no progress for ${ageSec}s`, kind: 'timeout', at: now });
        this.deps.audit?.add({ actor: 'stuck-import', actorName: 'Stuck import watchdog', action: 'stuck-import.remove', target: title, ok: true, detail: { app: name, queueId: c.r.id, reason: 'stuck-import', ageSec, size: c.r.size } });
        this.deps.log?.('stuck import: removed and blocklisted', { app: name, title, ageSec });
      } catch (e) {
        this.counters.failed++;
        this.deps.audit?.add({ actor: 'stuck-import', actorName: 'Stuck import watchdog', action: 'stuck-import.remove', target: title, ok: false, detail: { app: name, queueId: c.r.id, reason: 'stuck-import', error: String(e) } });
      }
    }
    return removed;
  }
}
