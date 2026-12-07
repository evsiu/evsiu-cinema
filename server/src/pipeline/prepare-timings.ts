// Persisted stage timings of every "add episode / movie" request, kept 30 days (GET /api/admin/prepare-timings, admin only).
// The cinema container is recreated on every deploy, so docker logs and the in-memory PrepareTracker are gone by the time somebody asks
// "why was that one slow?". One record per preparation: when it started, when each stage was reached, the release decisions the
// pre-filter made, and every release attempt (grab → import / failure) with its duration and Sonarr's reason, read from the arr's history.
import type { PrepareStep } from '../../../shared/types';

export interface TimingAttempt {
  release: string;
  group: string;
  startedAt: number;
  /** ms from the grab to its end (import / failure); undefined while it is still open */
  durMs?: number;
  outcome: 'imported' | 'failed' | 'open';
  reason?: string;
}

export interface TimingDecision {
  /** ms since the request started */
  atMs: number;
  action: string;
  reason: string;
  picked?: { title: string; group: string; indexer: string; sizeMb: number; rank: number };
  droppedGroups?: string[];
  droppedCount?: number;
  considered?: number;
  searchMs?: number;
  grabMs?: number;
}

export type TimingStage = 'request' | 'search' | 'sourceChosen' | 'grab' | 'import' | 'refresh' | 'ready';

export interface TimingRecord {
  key: string;
  titleId: string;
  lane: string;
  episodeId?: string;
  kind: 'movie' | 'episode';
  startedAt: number;
  endedAt?: number;
  outcome: 'open' | 'ready' | 'failed' | 'cancelled';
  totalMs?: number;
  /** ms since the start at which each stage was first seen (status polls are 2-10 s apart: ±that) */
  stages: Partial<Record<TimingStage, number>>;
  /** the tracker's raw steps, same clock */
  steps: Partial<Record<PrepareStep, number>>;
  decisions: TimingDecision[];
  attempts: TimingAttempt[];
  flags: string[];
}

export interface TimingStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  prune?(before: number): void;
  remove?(key: string): void;
}

const RETAIN_MS = 30 * 86_400_000;
const MAX_RECORDS = 1500;
const STEP_STAGE: Partial<Record<PrepareStep, TimingStage>> = { requested: 'request', searching: 'search', mounted: 'import', library: 'refresh', ready: 'ready' };

export class PrepareTimings {
  private open = new Map<string, TimingRecord>();
  private done: TimingRecord[] = [];
  private lastPrune = 0;

  constructor(private store?: TimingStore, private now: () => number = Date.now, private retainMs = RETAIN_MS) {
    try {
      for (const r of store?.load() ?? []) {
        const v = JSON.parse(r.value) as TimingRecord;
        if (!v?.key || this.now() - (v.endedAt ?? v.startedAt) > retainMs) continue;
        // a record that was still open when the process went away: it cannot be followed any more
        if (v.outcome === 'open') this.done.push({ ...v, outcome: 'cancelled', flags: [...v.flags, 'process-restarted'] });
        else this.done.push(v);
      }
      this.done.sort((a, b) => a.startedAt - b.startedAt);
    } catch { /* a damaged row is skipped */ }
  }

  private rowKey = (r: Pick<TimingRecord, 'key' | 'startedAt'>) => `${r.startedAt}|${r.key}`;

  private save(r: TimingRecord): void {
    try { this.store?.save(this.rowKey(r), JSON.stringify(r), r.endedAt ?? r.startedAt); } catch { /* best effort */ }
    this.prune();
  }

  private prune(): void {
    const t = this.now();
    if (t - this.lastPrune < 3_600_000 && this.done.length <= MAX_RECORDS) return;
    this.lastPrune = t;
    const cut = t - this.retainMs;
    const keep = this.done.filter((r) => (r.endedAt ?? r.startedAt) >= cut).slice(-MAX_RECORDS);
    for (const r of this.done) if (!keep.includes(r)) try { this.store?.remove?.(this.rowKey(r)); } catch { /* ignore */ }
    this.done = keep;
    try { this.store?.prune?.(cut); } catch { /* ignore */ }
  }

  /** a request went out (the tracker's start) */
  start(key: string, meta: { titleId: string; lane: string; episodeId?: string; kind: 'movie' | 'episode' }): void {
    const cur = this.open.get(key);
    if (cur && cur.outcome === 'open' && this.now() - cur.startedAt < 45 * 60_000) return;
    const r: TimingRecord = { key, ...meta, startedAt: this.now(), outcome: 'open', stages: { request: 0 }, steps: { requested: 0 }, decisions: [], attempts: [], flags: [] };
    this.open.set(key, r);
    this.save(r);
  }

  private get(key: string): TimingRecord | undefined {
    return this.open.get(key);
  }

  /** the tracker reached a step (ms since its start); only the first sighting of a step is kept */
  step(key: string, step: PrepareStep, ms: number): void {
    const r = this.get(key);
    if (!r || r.steps[step] !== undefined) return;
    r.steps[step] = ms;
    const st = STEP_STAGE[step];
    if (st && r.stages[st] === undefined) r.stages[st] = ms;
    if (step === 'found') {
      // without the pre-filter's own clock the arr reported the grab: that is the best we know for both
      if (r.stages.sourceChosen === undefined) r.stages.sourceChosen = ms;
      if (r.stages.grab === undefined) r.stages.grab = ms;
    }
    this.save(r);
  }

  decision(key: string, d: Omit<TimingDecision, 'atMs'>): void {
    const r = this.get(key);
    if (!r) return;
    const atMs = this.now() - r.startedAt;
    r.decisions.push({ ...d, atMs });
    if (r.decisions.length > 20) r.decisions.shift();
    if (d.action === 'grabbed') {
      r.stages.grab = atMs;
      r.stages.sourceChosen = Math.max(0, atMs - (d.grabMs ?? 0));
    }
    this.save(r);
  }

  flag(key: string, f: string): void {
    const r = this.get(key);
    if (!r || r.flags.includes(f)) return;
    r.flags.push(f);
    this.save(r);
  }

  /** the preparation ended; `attempts` come from the arr's history (grab → import / failure per release) */
  finish(key: string, outcome: 'ready' | 'failed' | 'cancelled', attempts: TimingAttempt[] = []): TimingRecord | undefined {
    const r = this.get(key);
    if (!r) return undefined;
    this.open.delete(key);
    r.outcome = outcome;
    r.endedAt = this.now();
    r.totalMs = r.endedAt - r.startedAt;
    if (outcome === 'ready' && r.stages.ready === undefined) r.stages.ready = r.totalMs;
    r.attempts = attempts.slice(0, 40);
    this.done.push(r);
    this.save(r);
    return r;
  }

  /** attempts can arrive after the finish (the arr's history is read asynchronously) */
  setAttempts(rec: TimingRecord, attempts: TimingAttempt[]): void {
    rec.attempts = attempts.slice(0, 40);
    this.save(rec);
  }

  isOpen(key: string): boolean {
    return this.open.has(key);
  }

  /** newest first */
  list(opts: { days?: number; limit?: number; titleId?: string } = {}): TimingRecord[] {
    const cut = this.now() - (opts.days ?? 30) * 86_400_000;
    const all = [...this.done, ...this.open.values()].filter((r) => r.startedAt >= cut && (!opts.titleId || r.titleId === opts.titleId));
    return all.sort((a, b) => b.startedAt - a.startedAt).slice(0, Math.max(1, Math.min(opts.limit ?? 100, MAX_RECORDS)));
  }

  summary(): { records: number; open: number; readyMedianMs: number | null; readyP90Ms: number | null; retainDays: number } {
    const ok = this.done.filter((r) => r.outcome === 'ready' && r.totalMs !== undefined).map((r) => r.totalMs!).sort((a, b) => a - b);
    const q = (p: number) => (ok.length ? ok[Math.min(ok.length - 1, Math.floor(p * ok.length))]! : null);
    return { records: this.done.length + this.open.size, open: this.open.size, readyMedianMs: q(0.5), readyP90Ms: q(0.9), retainDays: Math.round(this.retainMs / 86_400_000) };
  }
}

/** a Sonarr / Radarr history row (the fields this reads) */
export interface HistoryRow {
  eventType?: string | null;
  date?: string;
  sourceTitle?: string | null;
  data?: Record<string, string | null | undefined> | null;
}

const GROUP_TAIL = /-([A-Za-z0-9_]{2,24})$/;

/**
 * Per-release attempts from an item's history: each `grabbed` opens an attempt, the next `downloadFailed` / import event for the same
 * release title closes it (the reason is the arr's own message). Pure.
 */
export function attemptsFromHistory(rows: HistoryRow[]): TimingAttempt[] {
  const sorted = rows
    .filter((r) => r.date && Number.isFinite(Date.parse(r.date)))
    .sort((a, b) => Date.parse(a.date!) - Date.parse(b.date!));
  const out: TimingAttempt[] = [];
  for (const r of sorted) {
    const type = String(r.eventType ?? '');
    const title = r.sourceTitle ?? '';
    const at = Date.parse(r.date!);
    if (/^grabbed$/i.test(type)) {
      out.push({ release: title, group: GROUP_TAIL.exec(title.trim())?.[1]?.toLowerCase() ?? '', startedAt: at, outcome: 'open' });
      continue;
    }
    const failed = /^downloadFailed$/i.test(type);
    const imported = /^(downloadFolderImported|episodeFileImported|movieFileImported)$/i.test(type);
    if (!failed && !imported) continue;
    const a = [...out].reverse().find((x) => x.outcome === 'open' && (x.release === title || !title));
    if (!a) continue;
    a.outcome = failed ? 'failed' : 'imported';
    a.durMs = Math.max(0, at - a.startedAt);
    if (failed) {
      const m = r.data?.message ?? r.data?.reason;
      if (m) a.reason = String(m).slice(0, 200);
    }
  }
  return out;
}
