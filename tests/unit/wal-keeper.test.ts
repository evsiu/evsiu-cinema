import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { StateDb } from '../../server/src/state';
import { keepWal, SAFETY_PAGES, type Checkpoint } from '../../server/src/wal-keeper';

const limit = (s: StateDb) => Object.values(s.db.prepare('PRAGMA wal_autocheckpoint').get() as Record<string, number>)[0];

describe('database checkpoints on a worker', () => {
  it('copies the log back while the main thread keeps writing, bounds the log, and loses nothing', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'wal-')), 's.db');
    const s = new StateDb(file);
    expect(limit(s)).toBe(1000);
    const done: Checkpoint[] = [];
    const stop = keepWal(s.db, file, { everyMs: 20, minBytes: 1024 * 1024, onCheckpoint: (c) => done.push(c) });
    await vi.waitFor(() => expect(limit(s)).toBe(SAFETY_PAGES), 5000);
    const ins = s.db.prepare("INSERT OR REPLACE INTO kv_cache (ns, key, value, at) VALUES ('t', ?, ?, 0)");
    const body = 'x'.repeat(20_000);
    for (let i = 0; i < 1500; i++) {
      ins.run(String(i), body); // 30 MB in all; never SQLITE_BUSY beside the worker
      if (i % 50 === 0) await new Promise((r) => setTimeout(r, 10));
    }
    await vi.waitFor(() => expect(done.some((c) => (c.pages ?? 0) > 0)).toBe(true), 5000);
    expect(done.filter((c) => c.error)).toEqual([]);
    expect(statSync(`${file}-wal`).size).toBeLessThan(SAFETY_PAGES * 4096);
    await stop();
    s.close();
    const again = new StateDb(file);
    expect((again.db.prepare("SELECT count(*) AS n FROM kv_cache WHERE ns = 't'").get() as { n: number }).n).toBe(1500);
    again.close();
  });
  it('an in-memory database needs none', async () => {
    const s = new StateDb(':memory:');
    await keepWal(s.db, ':memory:')();
    expect(limit(s)).toBe(1000);
  });
});
