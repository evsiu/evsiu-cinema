// Next-row poster prefetch: which row, how many pictures, priority 3, scroll gate / TV cap / backlog / dedupe / cancel.
import { describe, expect, it } from 'vitest';
import { LoadQueue } from '../../web/src/art/loadQueue';
import { neighbourRow, registerRow, RowPrefetcher, type PrefetchDeps } from '../../web/src/art/rowPrefetch';

/** just enough of an Element for the module: rows are siblings carrying data-row-id; a card's closest('[data-row-id]') is its row */
class FakeEl {
  prev: FakeEl | null = null;
  next: FakeEl | null = null;
  constructor(public id: string | null, public parent: FakeEl | null = null) {}
  get nextElementSibling() { return this.next; }
  get previousElementSibling() { return this.prev; }
  hasAttribute(n: string) { return n === 'data-row-id' && this.id !== null; }
  getAttribute(n: string) { return n === 'data-row-id' ? this.id : null; }
  closest(sel: string): FakeEl | null {
    if (sel !== '[data-row-id]') return null;
    for (let e: FakeEl | null = this; e; e = e.parent) if (e.id !== null) return e;
    return null;
  }
}
function page(ids: string[]) {
  const rows = ids.map((id) => new FakeEl(id));
  rows.forEach((r, i) => { r.prev = rows[i - 1] ?? null; r.next = rows[i + 1] ?? null; });
  return rows;
}
const U = (n: string, k: number) => Array.from({ length: k }, (_, i) => `/api/img?u=${n}${i}`);

function setup(o: Partial<PrefetchDeps> & { max?: number } = {}) {
  const q = new LoadQueue({ max: o.max ?? 6 });
  const loads: string[] = [];
  const dones: (() => void)[] = [];
  const pf = new RowPrefetcher({
    queue: q, maxUrls: 4, backlog: 6, fast: () => false, size: (u) => u + '&w=240',
    load: (u, done) => { loads.push(u); dones.push(done); }, ...o,
  });
  return { q, pf, loads, dones };
}
const reg = (el: unknown, urls: string[], mounted = false) => registerRow(el as Element, { urls: () => urls, mounted: () => mounted });

describe('neighbourRow', () => {
  it('finds the next / previous row element, skipping non-rows', () => {
    const [a, b, c] = page(['a', 'b', 'c']) as [FakeEl, FakeEl, FakeEl];
    const x = new FakeEl(null);
    b.next = x; x.prev = b; x.next = c; c.prev = x;
    expect(neighbourRow(a as unknown as Element, 1)).toBe(b);
    expect(neighbourRow(b as unknown as Element, 1)).toBe(c);
    expect(neighbourRow(c as unknown as Element, -1)).toBe(b);
    expect(neighbourRow(a as unknown as Element, -1)).toBeNull();
  });
});

describe('RowPrefetcher', () => {
  it('prefetches the first maxUrls pictures of the next row in the move direction, sized, at priority 3', () => {
    const [a, b, c] = page(['a', 'b', 'c']) as [FakeEl, FakeEl, FakeEl];
    reg(b, U('b', 10)); reg(c, U('c', 10));
    const { pf, loads } = setup();
    expect(pf.focusMoved(new FakeEl(null, a) as unknown as Element, 1)).toBe(4);
    expect(loads).toEqual(U('b', 4).map((u) => u + '&w=240'));
    // moving up from c goes to b, not a
    const t = setup();
    reg(a, U('a', 3));
    expect(t.pf.focusMoved(new FakeEl(null, b) as unknown as Element, -1)).toBe(3);
    expect(t.loads[0]).toBe('/api/img?u=a0&w=240');
  });
  it('uses the queue at priority 3: waits behind on-screen art, never exceeds the cap, and does nothing while held', () => {
    const [a, b] = page(['a', 'b']) as [FakeEl, FakeEl];
    reg(b, U('b', 4));
    const t = setup({ max: 2 });
    const screen = [t.q.request(() => undefined, 1), t.q.request(() => undefined, 1)]; // two on-screen pictures hold both slots
    t.pf.focusMoved(a as unknown as Element, 1);
    expect(t.loads).toEqual([]); // priority 3 waits for a free slot
    screen[0]!();
    expect(t.loads).toHaveLength(1);
    expect(t.q.running).toBe(2); // never above the cap
    t.dones[0]!();
    expect(t.loads).toHaveLength(2);
    // held by a fast scroll: pictures queued now do not start
    const h = setup({ max: 6 });
    reg(b, U('h', 4));
    h.q.hold(true);
    h.pf.focusMoved(a as unknown as Element, 1);
    expect(h.loads).toEqual([]);
    h.q.hold(false);
    expect(h.loads).toHaveLength(4);
  });
  it('is off while the scroll gate says fast, for mounted rows, for rows without a registration, and for procedural art', () => {
    const [a, b, c] = page(['a', 'b', 'c']) as [FakeEl, FakeEl, FakeEl];
    reg(b, U('b', 4), true); // mounted: its cards load themselves
    expect(setup().pf.focusMoved(a as unknown as Element, 1)).toBe(0);
    expect(setup().pf.focusMoved(b as unknown as Element, 1)).toBe(0); // c has no registration
    reg(c, U('c', 4));
    expect(setup({ fast: () => true }).pf.focusMoved(b as unknown as Element, 1)).toBe(0);
    registerRow(c as unknown as Element, { urls: () => ['data:image/svg+xml;utf8,<svg/>'], mounted: () => false });
    expect(setup().pf.focusMoved(b as unknown as Element, 1)).toBe(0);
  });
  it('plans a row once, remembers pictures it fetched, and a newer plan cancels the unstarted ones', () => {
    const [a, b, c] = page(['a', 'b', 'c']) as [FakeEl, FakeEl, FakeEl];
    reg(b, U('b', 4)); reg(c, U('c', 4));
    const t = setup({ max: 1 });
    expect(t.pf.focusMoved(a as unknown as Element, 1)).toBe(4);
    expect(t.pf.focusMoved(a as unknown as Element, 1)).toBe(0); // same row, same direction: planned
    expect(t.loads).toHaveLength(1); // cap 1: one in flight, three waiting
    expect(t.q.queued).toBe(3);
    // the user moved on to row b: a's neighbour plan is replaced; b's own next row (c) gets planned, the waiting ones of b are dropped
    expect(t.pf.focusMoved(b as unknown as Element, 1)).toBe(4);
    expect(t.q.queued).toBe(4);
    t.dones[0]!();
    expect(t.loads[1]).toBe('/api/img?u=c0&w=240');
    // fetched pictures are not asked for twice
    const u = setup();
    reg(b, U('b', 4));
    u.pf.focusMoved(a as unknown as Element, 1);
    u.pf.cancel();
    expect(u.pf.focusMoved(a as unknown as Element, 1)).toBe(0);
  });
  it('does not pile up behind a backlog', () => {
    const [a, b] = page(['a', 'b']) as [FakeEl, FakeEl];
    reg(b, U('b', 4));
    const t = setup({ max: 1, backlog: 3 });
    for (let i = 0; i < 5; i++) t.q.request(() => undefined, 2);
    expect(t.pf.focusMoved(a as unknown as Element, 1)).toBe(0);
  });
});
