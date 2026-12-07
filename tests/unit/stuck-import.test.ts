import { describe, expect, it } from 'vitest';
import { StuckImportWatchdog, stuckConfigFromEnv, type QueueRecord } from '../../server/src/pipeline/stuck-import';
import { MemoryHealNotes, blocklistRetryConfigFromEnv, classifyEntry, classifyHealReason } from '../../server/src/pipeline/blocklist-audit';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const cfg = { enabled: true, everySec: 20, stuckSec: 240, workers: 2, maxPerTick: 2 };
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const rec = (id: number, ageSec: number, o: Partial<QueueRecord> = {}): QueueRecord => ({ id, title: `Rel.${id}`, protocol: 'usenet', status: 'downloading', trackedDownloadState: 'downloading', size: 1000, sizeleft: 1000, added: ago(ageSec), ...o });

function fake(queue: QueueRecord[], opts: { health?: { source: string }[]; imported?: string[] } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}`);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u.pathname === '/api/v3/queue' && (init?.method ?? 'GET') === 'GET') return json({ records: queue });
    if (u.pathname === '/api/v3/health') return json(opts.health ?? []);
    if (u.pathname === '/api/v3/history/since') return json((opts.imported ?? []).map((t) => ({ eventType: 'downloadFolderImported', sourceTitle: t })));
    if (init?.method === 'DELETE') return new Response('', { status: 200 });
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  const audit: Record<string, unknown>[] = [];
  const notes = new MemoryHealNotes();
  const w = new StuckImportWatchdog(cfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://x', apiKey: 'k' } }], fetchImpl, audit: { add: (r) => void audit.push(r) }, notes, now: () => NOW });
  return { w, calls, audit, notes, deletes: () => calls.filter((c) => c.startsWith('DELETE')) };
}

describe('stuck import watchdog', () => {
  it('removes a stuck item with blocklist + removeFromClient, audits and notes it', async () => {
    const f = fake([rec(7, 300)]);
    expect(await f.w.tick()).toEqual(['Rel.7']);
    expect(f.deletes()).toEqual(['DELETE /api/v3/queue/7?removeFromClient=true&blocklist=true&skipRedownload=false']);
    expect(f.audit[0]).toMatchObject({ action: 'stuck-import.remove', target: 'Rel.7', ok: true, detail: { reason: 'stuck-import' } });
    expect(f.notes.get('Rel.7')?.kind).toBe('timeout');
    expect(f.w.counters.removed).toBe(1);
  });
  it('leaves a young item', async () => {
    const f = fake([rec(1, 100)]);
    expect(await f.w.tick()).toEqual([]);
    expect(f.deletes()).toHaveLength(0);
  });
  it('leaves a progressing item, a paused one and a non-usenet one', async () => {
    const f = fake([rec(1, 600, { sizeleft: 900 }), rec(2, 600, { status: 'paused' }), rec(3, 600, { protocol: 'torrent' })]);
    expect(await f.w.tick()).toEqual([]);
  });
  it('does not kill an item that is only waiting for a worker', async () => {
    const f = fake([rec(1, 900, { sizeleft: 10 }), rec(2, 800, { sizeleft: 10 }), rec(3, 500)]);
    expect(await f.w.tick()).toEqual([]);
    const g = fake([rec(1, 900, { sizeleft: 10 }), rec(3, 500)]); // one older item: still within the 2 workers
    expect(await g.w.tick()).toEqual(['Rel.3']);
  });
  it('removes at most 2 per tick', async () => {
    const calls: string[] = [];
    const w = new StuckImportWatchdog({ ...cfg, workers: 10 }, { instances: [{ name: 's', kind: 'sonarr', e: { url: 'http://x', apiKey: 'k' } }], fetchImpl: fakeFetch(calls, [rec(1, 900), rec(2, 800), rec(3, 700)]) as unknown as typeof fetch, now: () => NOW });
    expect(await w.tick()).toHaveLength(2);
    expect(w.counters.capped).toBe(1);
  });
  it('STUCK_IMPORT=off does nothing', async () => {
    expect(stuckConfigFromEnv({ STUCK_IMPORT: 'off' } as NodeJS.ProcessEnv).enabled).toBe(false);
    expect(stuckConfigFromEnv({} as NodeJS.ProcessEnv)).toMatchObject({ stuckSec: 240, workers: 2 });
    const calls: string[] = [];
    const w = new StuckImportWatchdog({ ...cfg, enabled: false }, { instances: [{ name: 's', kind: 'sonarr', e: { url: 'http://x', apiKey: 'k' } }], fetchImpl: (async (u: string) => (calls.push(u), new Response('{}'))) as unknown as typeof fetch, now: () => NOW });
    expect(await w.tick()).toEqual([]);
    expect(calls).toHaveLength(0);
  });
  it('skips when the download client is unavailable', async () => {
    const f = fake([rec(7, 300)], { health: [{ source: 'DownloadClientStatusCheck' }] });
    expect(await f.w.tick()).toEqual([]);
    expect(f.deletes()).toHaveLength(0);
    expect(f.w.counters.skippedClientDown).toBe(1);
  });
  it('skips a title imported in the last 10 minutes', async () => {
    const f = fake([rec(7, 300)], { imported: ['rel.7'] });
    expect(await f.w.tick()).toEqual([]);
    expect(f.w.counters.skippedImported).toBe(1);
  });
});

function fakeFetch(calls: string[], queue: QueueRecord[]) {
  return async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
    if (u.pathname === '/api/v3/queue' && (init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ records: queue }));
    if (u.pathname === '/api/v3/health' || u.pathname === '/api/v3/history/since') return new Response('[]');
    return new Response('', { status: 200 });
  };
}

describe('blocklist-audit: stuck-import is soft', () => {
  it('classifyHealReason treats it as re-verifiable', () => {
    expect(classifyHealReason('stuck-import: no progress for 300s')).toBe('timeout');
  });
  it('classifyEntry verifies a stuck-import row instead of treating it as a hard fact', () => {
    const c = blocklistRetryConfigFromEnv({} as NodeJS.ProcessEnv);
    expect(classifyEntry({ message: 'stuck-import: no progress for 300s', sourceTitle: 'X' }, c).verify).toBe(true);
    const notes = new MemoryHealNotes();
    notes.put('X', { reason: 'stuck-import: no progress', kind: 'timeout', at: 1 });
    expect(classifyEntry({ message: 'Manually marked as failed', sourceTitle: 'X' }, c, notes).verify).toBe(true);
  });
});
