// Counters for /api/admin/pipeline: how healthy is request -> grab -> import -> verified, over the last 24 h.
//   · imports ok / failed and the fast-fail rate come from each arr's own history (/api/v3/history/since: downloadFolderImported,
//     downloadFailed + its message). AltMount reports its failure to the arr as the download client, so the arr's history IS
//     the record of what AltMount did.
//   · grab -> ready: grabbed and downloadFolderImported events share a downloadId; ready = the import event.
//   · blocklist retries and verify outcomes come from the audit rows (`blocklist.retry`, `verify.*`) plus the verifier's own counters.
import { arrCall } from '../arr/arrhttp';
import type { ArrEndpoint } from '../arr/arrstatus';
import type { BlocklistAuditor } from './blocklist-audit';
import type { Verifier } from './verify';
import { sharedIndexerBudget } from './indexer-budget';

export interface HistoryEvent {
  id?: number;
  eventType?: string;
  date?: string;
  downloadId?: string;
  data?: { message?: string } | null;
}

export interface ImportStats {
  windowH: number;
  ok: number;
  failed: number;
  fastFail: number;
  /** fast-fail failures / all import attempts (null: none yet) */
  fastFailRate: number | null;
  grabs: number;
  medianGrabToReadySec: number | null;
  p90GrabToReadySec: number | null;
  samples: number;
}

const FAST_FAIL = /fast[- ]?fail|no regular files/i;

export function importStats(events: HistoryEvent[], windowH: number): ImportStats {
  const seen = new Set<string>();
  const grabbed = new Map<string, number>();
  let ok = 0;
  let failed = 0;
  let fastFail = 0;
  let grabs = 0;
  const deltas: number[] = [];
  const evs = events.filter((e) => {
    const k = `${e.id ?? ''}|${e.eventType}|${e.date}|${e.downloadId ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  for (const e of evs) if (e.eventType === 'grabbed') {
    grabs++;
    if (e.downloadId && e.date) grabbed.set(e.downloadId, Date.parse(e.date));
  }
  for (const e of evs) {
    if (e.eventType === 'downloadFolderImported') {
      ok++;
      const g = e.downloadId ? grabbed.get(e.downloadId) : undefined;
      const t = Date.parse(e.date ?? '');
      if (g && Number.isFinite(t) && t >= g) deltas.push(Math.round((t - g) / 1000));
    } else if (e.eventType === 'downloadFailed') {
      failed++;
      if (FAST_FAIL.test(e.data?.message ?? '')) fastFail++;
    }
  }
  deltas.sort((a, b) => a - b);
  const q = (p: number) => (deltas.length ? deltas[Math.min(deltas.length - 1, Math.floor(p * deltas.length))] : null);
  return { windowH, ok, failed, fastFail, fastFailRate: ok + failed ? Math.round((fastFail / (ok + failed)) * 1000) / 1000 : null, grabs, medianGrabToReadySec: q(0.5), p90GrabToReadySec: q(0.9), samples: deltas.length };
}

export interface PipelineStatsDeps {
  instances: { name: string; e: ArrEndpoint }[];
  fetchImpl?: typeof fetch;
  audit?: { list(o: { limit?: number }): { at: string; action: string; detail?: Record<string, unknown> }[] };
  verifier?: Verifier;
  proven?: { summary(): unknown };
  blocklist?: BlocklistAuditor;
  stuck?: { counters: unknown };
  now?: () => number;
  windowH?: number;
  /** the shared indexer ledger (default: the process-wide one) */
  budget?: { stats(): unknown };
}

export async function pipelineStats(d: PipelineStatsDeps): Promise<Record<string, unknown>> {
  const now = (d.now ?? Date.now)();
  const windowH = d.windowH ?? 24;
  const since = new Date(now - windowH * 3_600_000).toISOString();
  const events: HistoryEvent[] = [];
  const errors: string[] = [];
  for (const i of d.instances) {
    try {
      const r = await arrCall<HistoryEvent[] | { records?: HistoryEvent[] }>(d.fetchImpl ?? fetch, i.e, 'GET', '/api/v3/history/since', { date: since }, undefined, 20_000);
      events.push(...(Array.isArray(r) ? r : r?.records ?? []));
    } catch (e) {
      errors.push(`${i.name}: ${String(e)}`);
    }
  }
  const rows = (d.audit?.list({ limit: 5000 }) ?? []).filter((r) => Date.parse(r.at) >= now - windowH * 3_600_000);
  const count = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).length;
  return {
    imports: importStats(events, windowH),
    blocklist: {
      enabled: d.blocklist?.enabled ?? false,
      mode: d.blocklist?.cfg.mode ?? 'off',
      // retried = one more grab (no prober) or verified alive and un-blocklisted (prober); deadAfterProbe = verified dead (kept)
      retried: count((r) => (r.action === 'blocklist.retry' && r.detail?.outcome === 'retried') || (r.action === 'blocklist.verified-alive' && r.detail?.outcome === 'alive')),
      deadAfterProbe: count((r) => (r.action === 'blocklist.retry' || r.action === 'blocklist.verified-dead') && r.detail?.outcome === 'dead'),
      dry: count((r) => (r.action === 'blocklist.retry' || r.action === 'blocklist.verified-alive') && r.detail?.outcome === 'dry'),
      process: d.blocklist?.counters ?? null,
      last: d.blocklist?.last ?? null,
    },
    verify: d.verifier
      ? { ...d.verifier.summary(), audit: { fail: count((r) => r.action === 'verify.fail'), malwareSuspect: count((r) => r.action === 'verify.malware-suspect'), dry: count((r) => r.action.startsWith('verify.') && r.action.endsWith('.dry')) } }
      : { mode: 'off' },
    // the shared indexer budget: spent / remaining in the rolling 24 h, per consumer, and what was refused
    indexerBudget: (d.budget ?? sharedIndexerBudget()).stats(),
    ...(d.proven ? { proven: d.proven.summary() } : {}),
    stuckImports: { ...(d.stuck ? (d.stuck.counters as object) : {}), audited24h: count((r) => r.action === 'stuck-import.remove' && r.detail?.reason === 'stuck-import') },
    healed: count((r) => r.action === 'heal.file'),
    ...(errors.length ? { errors } : {}),
  };
}
