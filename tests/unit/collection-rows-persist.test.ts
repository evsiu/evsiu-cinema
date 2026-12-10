// Collection row snapshot: persisted rows survive a restart, are loaded stale (a refresh still runs), are bounded,
// and a version/day change invalidates them. Fakes only: an in-memory StateDb and a stub Seerr client.
import { describe, expect, it } from 'vitest';
import { CollectionsService, ROW_SNAPSHOT_NS, type RowStore } from '../../server/src/catalog/collections';
import { StateDb } from '../../server/src/state';
import { dayKey, localDay } from '../../shared/catalog/collections';
import type { SeerrClient } from '../../server/src/upstream/seerr';

const T0 = new Date('2026-06-10T18:00:00Z');
const stub = {} as SeerrClient;
const mk = (now: () => Date) => new CollectionsService(stub, null, 'US', now);
const storeOf = (st: StateDb, ns = ROW_SNAPSHOT_NS): RowStore => ({ load: () => st.kvAll(ns), save: (k, v, at) => st.kvPut(ns, k, v, at), prune: (b) => st.kvPrune(ns, b), stamps: () => st.kvStamps(ns), remove: (k) => st.kvDelete(ns, k) });
const keyFor = (d: Date, id: string, limit = 20) => `row:${id}|all|all|${dayKey(localDay(d))}|${limit}`;
const rowOf = (id: string) => ({ id, title: id, items: [{ id: `${id}-1` }] }) as never;
const seed = (svc: CollectionsService, key: string, v: unknown, at: number) => (svc as unknown as { rows: { seed(k: string, v: unknown, at: number): void } }).rows.seed(key, v, at);
const rowsOf = (svc: CollectionsService) => (svc as unknown as { rows: { get<T>(k: string, ttl: number, l: () => Promise<T>): Promise<T>; size: number } }).rows;

describe('collection row snapshot', () => {
  it('round-trips across a restart and is loaded stale so a refresh still runs', async () => {
    const st = new StateDb(':memory:');
    const a = mk(() => T0);
    seed(a, keyFor(T0, 'mcu'), rowOf('mcu'), T0.getTime() - 1000); // fresh in the old process
    expect(a.persistRows(storeOf(st))).toBe(1);
    const b = mk(() => T0);
    expect(b.restoreRows(storeOf(st))).toBe(1);
    let loads = 0;
    const got = await rowsOf(b).get(keyFor(T0, 'mcu'), 30 * 60_000, async () => (loads++, rowOf('fresh')));
    expect((got as unknown as { id: string }).id).toBe('mcu'); // served at once from the snapshot
    await new Promise((r) => setTimeout(r, 5));
    expect(loads).toBe(1); // …and refreshed in the background
  });
  it('a different version namespace or another day is not read', () => {
    const st = new StateDb(':memory:');
    const a = mk(() => T0);
    seed(a, keyFor(T0, 'mcu'), rowOf('mcu'), T0.getTime());
    a.persistRows(storeOf(st, 'colrows:v0'));
    expect(mk(() => T0).restoreRows(storeOf(st))).toBe(0); // current namespace is empty
    a.persistRows(storeOf(st));
    const tomorrow = new Date(T0.getTime() + 86_400_000);
    expect(mk(() => tomorrow).restoreRows(storeOf(st))).toBe(0);
  });
  it('is bounded by row count and skips corrupt or empty records', () => {
    const st = new StateDb(':memory:');
    const a = mk(() => T0);
    for (let i = 0; i < 350; i++) seed(a, keyFor(T0, `c${i}`), rowOf(`c${i}`), T0.getTime() - i);
    expect(a.persistRows(storeOf(st))).toBe(300);
    expect(st.kvAll(ROW_SNAPSHOT_NS).length).toBe(300);
    st.kvPut(ROW_SNAPSHOT_NS, keyFor(T0, 'bad'), '{not json', T0.getTime());
    st.kvPut(ROW_SNAPSHOT_NS, keyFor(T0, 'nul'), 'null', T0.getTime());
    const b = mk(() => T0);
    expect(b.restoreRows(storeOf(st))).toBe(300);
  });
  it('drops snapshots older than two days', () => {
    const st = new StateDb(':memory:');
    st.kvPut(ROW_SNAPSHOT_NS, keyFor(T0, 'old'), JSON.stringify(rowOf('old')), T0.getTime() - 3 * 86_400_000);
    expect(mk(() => T0).restoreRows(storeOf(st))).toBe(0);
  });
  it('rewrites only changed rows and keeps one snapshot, not every day of them', () => {
    const st = new StateDb(':memory:');
    const a = mk(() => T0);
    seed(a, keyFor(T0, 'mcu'), rowOf('mcu'), T0.getTime() - 1000);
    seed(a, keyFor(T0, 'pixar'), rowOf('pixar'), T0.getTime() - 2000);
    expect(a.persistRows(storeOf(st))).toBe(2);
    expect(a.persistRows(storeOf(st))).toBe(0); // nothing changed: nothing written
    seed(a, keyFor(T0, 'mcu'), rowOf('mcu2'), T0.getTime());
    expect(a.persistRows(storeOf(st))).toBe(1); // only the refreshed row
    // the next day: yesterday's rows leave the store as soon as today's snapshot is saved
    const t1 = new Date(T0.getTime() + 86_400_000);
    const b = mk(() => t1);
    seed(b, keyFor(t1, 'mcu'), rowOf('mcu'), t1.getTime());
    expect(b.persistRows(storeOf(st))).toBe(1);
    expect(st.kvAll(ROW_SNAPSHOT_NS).map((r) => r.key)).toEqual([keyFor(t1, 'mcu')]);
  });
});
