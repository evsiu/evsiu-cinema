// The catalog audit reads collections in parallel (six at a time), re-reads only the thin / partial ones, reports progress, and stays correct.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditProgress, runCatalogAudit } from '../../server/src/catalog/catalog-audit';
import { COLLECTIONS } from '../../shared/catalog/collections';

const stub = (onRow: (id: string, call: number) => { n: number; partial: boolean }) => {
  const calls = new Map<string, number>();
  let inflight = 0;
  let peak = 0;
  const catalog = {
    pageWithMeta: async () => ({ value: { rows: [], hero: [] } }),
    collectionRow: async (_s: unknown, id: string) => {
      inflight++;
      peak = Math.max(peak, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight--;
      const c = (calls.get(id) ?? 0) + 1;
      calls.set(id, c);
      const { n, partial } = onRow(id, c);
      return { row: n ? { id, title: id, layout: 'poster', items: Array.from({ length: n }, (_, i) => ({ title: { id: `${id}-${i}`, title: `T${i}`, year: 2000 } })) } : null, partial };
    },
  };
  return { catalog: catalog as never, calls, peak: () => peak };
};

describe('runCatalogAudit', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('reads in parallel, reads a thin collection again (and only that one), and reports progress', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const thinId = COLLECTIONS.find((c) => !c.window)!.id;
    const t = stub((id, call) => (id === thinId && call < 2 ? { n: 1, partial: true } : { n: 30, partial: false }));
    const run = runCatalogAudit(t.catalog, { profile: { isAdmin: true } } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(auditProgress()?.total).toBeGreaterThan(200);
    await vi.advanceTimersByTimeAsync(60_000);
    const r = await run;
    expect(t.peak()).toBeGreaterThan(1);
    expect(t.peak()).toBeLessThanOrEqual(6);
    expect(t.calls.get(thinId)).toBe(2); // read again once, then settled
    const others = [...t.calls].filter(([id]) => id !== thinId);
    expect(others.every(([, n]) => n === 1)).toBe(true); // nobody else was re-read
    expect(r.collections.find((c) => c.id === thinId)!.titles).toBe(30);
    expect(r.thinCollections).toEqual([]);
    expect(r.seasonal.length).toBe(COLLECTIONS.filter((c) => c.window).length);
    expect(auditProgress()).toBeNull();
  });

  it('a collection that stays empty is reported thin after the shared re-reads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const emptyId = COLLECTIONS.filter((c) => !c.window)[1]!.id;
    const t = stub((id) => (id === emptyId ? { n: 0, partial: false } : { n: 30, partial: false }));
    const run = runCatalogAudit(t.catalog, { profile: { isAdmin: true } } as never);
    await vi.advanceTimersByTimeAsync(60_000);
    const r = await run;
    expect(t.calls.get(emptyId)).toBe(3); // first read + two re-reads
    expect(r.thinCollections).toContain(`${emptyId} (0)`);
  });
});
