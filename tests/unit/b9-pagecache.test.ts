// Batch 9 · the last good Home / Movies / Shows answer survives an app restart (data/pages.ts): rendered at once, never "fresh",
// scoped per profile, never a partial answer, gone on sign-out.
import { beforeEach, describe, expect, it, vi } from 'vitest';

class Store {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

async function fresh() {
  vi.resetModules();
  const ls = (globalThis as unknown as { localStorage?: Store }).localStorage ?? new Store();
  (globalThis as unknown as { localStorage: Store }).localStorage = ls;
  return { ls, pages: await import('../../web/src/data/pages') };
}

describe('persisted page cache', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: Store }).localStorage = new Store();
    vi.useFakeTimers();
  });

  it('a Home answer is stored after a short idle delay and read back by the next launch as stale (revalidated at once)', async () => {
    let { pages } = await fresh();
    pages.setPageScope('p1', 1);
    await pages.loadPage('home', async () => ({ hero: [], rows: [{ id: 'r' }] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect([...(globalThis as unknown as { localStorage: Store }).localStorage.m.keys()].some((k) => k.startsWith('evsiu.cinema.pg.p1|home'))).toBe(true);
    // "next launch": new module state, same storage
    ({ pages } = await (async () => {
      const ls = (globalThis as unknown as { localStorage: Store }).localStorage;
      vi.resetModules();
      (globalThis as unknown as { localStorage: Store }).localStorage = ls;
      return { pages: await import('../../web/src/data/pages') };
    })());
    pages.setPageScope('p1', 1);
    const hit = pages.peekPage<{ rows: { id: string }[] }>('home');
    expect(hit?.data.rows[0]!.id).toBe('r');
    expect(hit?.fresh).toBe(false);
  });

  it('is scoped per profile and ignores other keys, partial answers and sign-out', async () => {
    const { pages, ls } = await fresh();
    pages.setPageScope('kid', 1);
    await pages.loadPage('home', async () => ({ rows: ['kid'] }));
    await pages.loadPage('title:movie:1', async () => ({ id: 1 }));
    await pages.loadPage('kind:show', async () => ({ [pages.PARTIAL]: true, rows: [] }));
    await vi.advanceTimersByTimeAsync(2000);
    const keys = [...ls.m.keys()];
    expect(keys.some((k) => k.includes('kid|home'))).toBe(true);
    expect(keys.some((k) => k.includes('title:'))).toBe(false);
    expect(keys.some((k) => k.includes('kind:show'))).toBe(false);
    ls.setItem('evsiu.cinema.hero.kid', '/api/img?src=x&w=1920');
    pages.setPageScope('adult', 1);
    expect(pages.peekPage('home')).toBeUndefined();
    pages.clearPersistedPages();
    expect([...ls.m.keys()].filter((k) => /\.(pg|hero)\./.test(k))).toEqual([]);
  });
});
