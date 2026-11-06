// A position report is never lost: every report is written here first (the newest per item), and removed once the server has it.
// If the app is killed (Fire TV: Home button, memory pressure), the network blips, or the server is restarting, the entry is still
// here on the next launch and is delivered then WITH ITS OWN TIME, so a late delivery cannot overwrite a newer position
// (the server keeps the later timestamp and ignores a 0).
export interface QueuedReport {
  itemId: string;
  mediaSourceId: string;
  playSessionId: string;
  positionSec: number;
  durationSec?: number;
  creditsAtSec?: number;
  event: 'start' | 'progress' | 'pause' | 'stop';
  /** device clock, ms epoch, when the position was read */
  at: number;
}
export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const KEY = 'evsiu-pos-queue';
const MAX_ITEMS = 20;
const MAX_AGE_MS = 7 * 86_400_000;

function read(kv: KV): Record<string, QueuedReport> {
  try { const v = JSON.parse(kv.getItem(KEY) ?? '{}') as Record<string, QueuedReport>; return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function write(kv: KV, q: Record<string, QueuedReport>): void {
  try {
    const ids = Object.keys(q);
    if (ids.length > MAX_ITEMS) for (const id of ids.sort((a, b) => q[a].at - q[b].at).slice(0, ids.length - MAX_ITEMS)) delete q[id];
    if (ids.length === 0) kv.removeItem(KEY); else kv.setItem(KEY, JSON.stringify(q));
  } catch { /* storage full / blocked: the live report still goes out */ }
}

/** remember a report (keeps only the newest per item; a 0 never replaces a real position of the same session) */
export function queueReport(kv: KV, r: QueuedReport): void {
  const q = read(kv);
  const prev = q[r.itemId];
  if (prev && prev.at > r.at) return;
  if (prev && r.positionSec < 1 && prev.positionSec >= 1 && prev.playSessionId === r.playSessionId) return;
  q[r.itemId] = r;
  write(kv, q);
}
/** the server has it: forget it unless a newer one was queued meanwhile */
export function ackReport(kv: KV, itemId: string, at: number): void {
  const q = read(kv);
  if (q[itemId] && q[itemId].at <= at) { delete q[itemId]; write(kv, q); }
}
/** everything still waiting, oldest first, minus anything older than a week */
export function pending(kv: KV, now = Date.now()): QueuedReport[] {
  return Object.values(read(kv)).filter((r) => now - r.at < MAX_AGE_MS).sort((a, b) => a.at - b.at);
}
/** the freshest position the device holds for an item (used with the server's by timestamp) */
export function localPosition(kv: KV, itemId: string): { positionSec: number; at: number } | undefined {
  const r = read(kv)[itemId];
  return r ? { positionSec: r.positionSec, at: r.at } : undefined;
}
/** server and device each hold a position with a time: the later one wins (never "the bigger one": a rewatch from 0 is newer) */
export function newest<T extends { at: number }>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.at > a.at ? b : a;
}

// ---- diagnostics (Settings > About): the last position this device sent, whatever the server did with it ----
const DIAG_KEY = 'evsiu-resume-diag';
export interface LastReport { itemId: string; title?: string; positionSec: number; event: string; at: number }
export function noteReport(kv: KV | undefined, r: LastReport): void {
  if (!kv) return;
  try {
    // a progress tick is the common case: keep one small record; a 0 before the playhead got going is not interesting
    if (r.positionSec < 1 && r.event !== 'stop') return;
    kv.setItem(DIAG_KEY, JSON.stringify(r));
  } catch { /* storage blocked */ }
}
export function lastReport(kv: KV | undefined): LastReport | undefined {
  try { const v = JSON.parse(kv?.getItem(DIAG_KEY) ?? 'null') as LastReport | null; return v && typeof v.itemId === 'string' ? v : undefined; } catch { return undefined; }
}
