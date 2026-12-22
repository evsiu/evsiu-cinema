// Moves the state database's checkpoints off the main thread.
//
// node:sqlite is synchronous. In WAL mode an ordinary write only appends to the log, but every 1,000 pages SQLite copies the log back into
// the database and waits for the disk (fsync), on whichever connection made that write: here the thread that answers every request. On a
// healthy disk that is a few ms; on 21 Dec the server's disk stalled for an hour and every device's app waited with it, up to 18 s at a time.
//
// A worker thread with its own connection checkpoints instead (PASSIVE: it never blocks a reader or a writer). The main connection keeps a
// much higher limit as a safety net, so the log stays bounded if the worker is gone. Durability is unchanged (synchronous = NORMAL).
import { Worker } from 'node:worker_threads';
import type { DatabaseSync } from 'node:sqlite';

/** the main connection checkpoints by itself only past this many pages (4 KB each: 64 MB) */
export const SAFETY_PAGES = 16_384;

// plain JS handed to the worker as text: the server ships as one bundled file, so there is no second file to point a Worker at
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { statSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.file);
db.exec('PRAGMA synchronous = NORMAL');
const tick = () => {
  let size = 0;
  try { size = statSync(workerData.file + '-wal').size; } catch { return; }
  if (size < workerData.minBytes) return;
  const t = Date.now();
  try {
    const r = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
    parentPort.postMessage({ ms: Date.now() - t, pages: Number(r.checkpointed) });
  } catch (e) { parentPort.postMessage({ ms: Date.now() - t, error: String(e && e.message || e) }); }
};
setInterval(tick, workerData.everyMs);
parentPort.postMessage({ ready: true });
`;

export interface Checkpoint { ms: number; pages?: number; error?: string }

/** Starts the worker; the main connection's own checkpoints go to the safety limit once it runs. Returns a stop function. */
export function keepWal(db: DatabaseSync, file: string, o: { everyMs?: number; minBytes?: number; onCheckpoint?: (c: Checkpoint) => void; onError?: (e: Error) => void } = {}): () => Promise<void> {
  if (file === ':memory:') return async () => undefined;
  let stopped = false;
  const own = (pages: number) => { try { db.exec(`PRAGMA wal_autocheckpoint = ${pages}`); } catch { /* the database is closed */ } };
  const w = new Worker(WORKER, { eval: true, workerData: { file, everyMs: o.everyMs ?? 15_000, minBytes: o.minBytes ?? 4 * 1024 * 1024 } });
  w.unref();
  w.on('message', (m: Checkpoint & { ready?: boolean }) => (m.ready ? own(SAFETY_PAGES) : o.onCheckpoint?.(m)));
  w.on('error', (e) => o.onError?.(e as Error));
  // the worker is gone: back to SQLite's default, on this thread
  w.on('exit', () => { if (!stopped) own(1000); });
  return async () => {
    stopped = true;
    await w.terminate();
  };
}
