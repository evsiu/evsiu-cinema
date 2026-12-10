// Poster / title-art smoothness: the pure parts of the image loader (priority queue, scroll-velocity gate, size picker,
// placeholder colour, decoded-image LRU, tile priority).
import { describe, expect, it } from 'vitest';
import { LoadQueue } from '../../web/src/art/loadQueue';
import { FAST_VIEWPORTS_PER_S, ScrollGate, SETTLE_MS } from '../../web/src/art/scrollGate';
import { DecodedLru } from '../../web/src/art/lru';
import { blurhashColor } from '../../web/src/art/placeholder';
import { artPriority } from '../../web/src/art/priority';
import { dprFor, requestWidth, TILE_DPR_LOW_END } from '../../web/src/art/sizes';

describe('LoadQueue', () => {
  it('runs at most `max` at once, in priority then distance then arrival order', () => {
    const q = new LoadQueue({ max: 2 });
    const ran: string[] = [];
    const rel: Record<string, () => void> = {};
    q.hold(true);
    for (const [n, p, o] of [['far', 3, 900], ['near-ahead', 2, 100], ['view-b', 1, 40], ['view-a', 1, 10], ['ahead-far', 2, 500]] as const) rel[n] = q.request(() => ran.push(n), p, o);
    expect(ran).toEqual([]);
    q.hold(false);
    expect(ran).toEqual(['view-a', 'view-b']);
    expect(q.running).toBe(2);
    rel['view-a']!();
    expect(ran.slice(2)).toEqual(['near-ahead']);
    rel['view-b']!();
    rel['near-ahead']!();
    expect(ran.slice(3)).toEqual(['ahead-far', 'far']);
  });
  it('a request cancelled before its turn never starts and does not hold a slot; releasing twice is harmless', () => {
    const q = new LoadQueue({ max: 1 });
    const ran: string[] = [];
    const a = q.request(() => ran.push('a'), 1);
    const b = q.request(() => ran.push('b'), 1);
    const c = q.request(() => ran.push('c'), 1);
    b();
    b();
    expect(q.queued).toBe(1);
    a();
    a();
    expect(ran).toEqual(['a', 'c']);
    expect(q.running).toBe(1);
    c();
    expect(q.running).toBe(0);
  });
  it('while held only eager (priority 0) art starts, and it may exceed the cap', () => {
    const q = new LoadQueue({ max: 1 });
    const ran: string[] = [];
    q.hold(true);
    q.request(() => ran.push('tile'), 1);
    q.request(() => ran.push('hero1'), 0);
    q.request(() => ran.push('hero2'), 0);
    expect(ran).toEqual(['hero1', 'hero2']);
    expect(q.queued).toBe(1);
    q.hold(false);
    expect(ran).toEqual(['hero1', 'hero2']); // the tile waits for a free slot
  });
  it('on-screen tiles (priority 1) get urgentExtra slots beyond the cap; look-ahead does not', () => {
    const q = new LoadQueue({ max: 2, urgentExtra: 2 });
    const ran: string[] = [];
    q.request(() => ran.push('a1'), 2);
    q.request(() => ran.push('a2'), 2);
    q.request(() => ran.push('a3'), 2);
    q.request(() => ran.push('v1'), 1);
    q.request(() => ran.push('v2'), 1);
    q.request(() => ran.push('v3'), 1);
    expect(ran).toEqual(['a1', 'a2', 'v1', 'v2']); // priority 1 may use 2 slots beyond the cap of 2; v3 and a3 wait
    expect(q.running).toBe(4);
  });
  it('a fling that cancels everything leaves nothing to start when the gate opens', () => {
    const q = new LoadQueue({ max: 4 });
    let started = 0;
    q.hold(true);
    const rels = Array.from({ length: 50 }, () => q.request(() => started++, 1));
    rels.slice(0, 45).forEach((r) => r());
    q.hold(false);
    expect(started).toBe(4);
    expect(q.queued).toBe(1);
  });
  it('held with heldSlots: only pictures on screen NOW start, at most heldSlots of them; flung-past ones are demoted', () => {
    const q = new LoadQueue({ max: 6, heldSlots: 2 });
    const ran: string[] = [];
    const where: Record<string, { prio: number; order: number } | undefined> = {};
    const ask = (id: string, prio: number) => {
      where[id] = { prio, order: 0 };
      return q.request(() => ran.push(id), prio, 0, () => where[id]);
    };
    q.hold(true);
    const relA = ask('onA', 1);
    ask('onB', 1);
    ask('passed', 1); // asked while on screen, but both held slots are busy
    ask('ahead', 2);
    ask('onC', 1);
    expect(ran).toEqual(['onA', 'onB']);
    where['passed'] = { prio: 3, order: 900 }; // the page is flung past it before its turn
    relA();
    expect(ran).toEqual(['onA', 'onB', 'onC']); // the freed held slot goes to what is on screen now, not to the older request
    q.hold(false);
    expect(ran).toEqual(['onA', 'onB', 'onC', 'ahead', 'passed']); // stopped: re-ranked, ahead (2) before the one behind (3)
  });
  it('releasing the hold re-ranks: what is on screen now beats what asked first as "on screen"', () => {
    const q = new LoadQueue({ max: 1 });
    const ran: string[] = [];
    const where: Record<string, { prio: number; order: number }> = {};
    const ask = (id: string, prio: number) => {
      where[id] = { prio, order: 0 };
      q.request(() => ran.push(id), prio, 0, () => where[id]);
    };
    q.hold(true);
    ask('old', 1);
    ask('new', 2);
    where['old'] = { prio: 3, order: 2000 };
    where['new'] = { prio: 1, order: 0 };
    q.hold(false);
    expect(ran).toEqual(['new']);
  });
  it('held: a picture that asked as "ahead" starts once the page brings it on screen (nudge), within the per-pump check budget', () => {
    const q = new LoadQueue({ max: 6, heldSlots: 2 });
    const ran: string[] = [];
    const where: Record<string, { prio: number; order: number }> = {};
    let reads = 0;
    q.hold(true);
    for (let i = 0; i < 10; i++) {
      const id = 'a' + i;
      where[id] = { prio: 2, order: 400 + i };
      q.request(() => ran.push(id), 2, 400 + i, () => (reads++, where[id]));
    }
    expect(ran).toEqual([]);
    reads = 0;
    where['a7'] = { prio: 1, order: 0 }; // scrolled onto the screen
    q.nudge();
    expect(reads).toBeLessThanOrEqual(4); // nearest first, a7 is not reached in this pump
    q.nudge();
    q.nudge();
    expect(ran).toEqual(['a7']);
  });
  it('a disconnected picture (rank undefined) never takes a held slot', () => {
    const q = new LoadQueue({ max: 4, heldSlots: 2 });
    let started = 0;
    q.hold(true);
    q.request(() => started++, 1, 0, () => undefined);
    expect(started).toBe(0);
  });
});

describe('ScrollGate', () => {
  const vh = 1080;
  it('a D-pad row step (330 px in 300 ms ≈ 1 viewport/s) is never fast', () => {
    const g = new ScrollGate();
    let pos = 0;
    for (let t = 0; t <= 300; t += 16) {
      pos += 330 / (300 / 16);
      g.sample('y', pos, vh, t, 'page');
    }
    expect(g.fast).toBe(false);
  });
  it('a fling (6 viewports/s) is fast, and it opens again once the speed stays down for SETTLE_MS', () => {
    const g = new ScrollGate();
    let t = 0;
    let pos = 0;
    let changed = false;
    for (; t < 400; t += 16) changed = g.sample('y', (pos += 108), vh, t, 'page') || changed;
    expect(g.fast).toBe(true);
    expect(changed).toBe(true);
    expect(g.dirY).toBe(1);
    // slow crawl: the smoothed speed drops under the limit, then SETTLE_MS later the gate opens
    let opened = false;
    for (let i = 0; i < 40 && !opened; i++) {
      t += 16;
      opened = g.sample('y', (pos += 2), vh, t, 'page');
    }
    expect(opened).toBe(true);
    expect(g.fast).toBe(false);
  });
  it('events stopping altogether open the gate via idle()', () => {
    const g = new ScrollGate();
    let pos = 0;
    for (let t = 0; t < 200; t += 16) g.sample('y', (pos += 120), vh, t);
    expect(g.fast).toBe(true);
    expect(g.idle(200 + SETTLE_MS - 20)).toBe(false);
    expect(g.idle(200 + SETTLE_MS + 100)).toBe(true);
    expect(g.fast).toBe(false);
  });
  it('reverses direction, keeps scrollers apart, and ignores the axis that did not move', () => {
    const g = new ScrollGate();
    g.sample('y', 1000, vh, 0, 'page');
    g.sample('y', 960, vh, 200, 'page');
    expect(g.dirY).toBe(-1);
    // a rail's scrollLeft is not the page's scrollTop: a first sample for a new scroller is never a jump
    g.sample('x', 50000, 1920, 210, 'rail1');
    expect(g.fast).toBe(false);
    g.sample('y', 960, vh, 240, 'page'); // no movement on y: no speed change
    expect(g.speed).toBeLessThan(FAST_VIEWPORTS_PER_S);
  });
});

describe('artPriority', () => {
  const vw = 1920;
  const vh = 1080;
  const box = (left: number, top: number, w = 200, h = 300) => ({ left, top, right: left + w, bottom: top + h });
  it('on screen is priority 1, nearest-first order 0', () => expect(artPriority(box(100, 100), vw, vh, 0, 1)).toEqual({ prio: 1, order: 0 }));
  it('below the fold is ahead when scrolling down, behind when scrolling up', () => {
    expect(artPriority(box(100, 1200), vw, vh, 0, 1)).toEqual({ prio: 2, order: 120 });
    expect(artPriority(box(100, 1200), vw, vh, 0, -1).prio).toBe(3);
  });
  it('above the viewport is ahead when scrolling up', () => {
    expect(artPriority(box(100, -500), vw, vh, 0, -1).prio).toBe(2);
    expect(artPriority(box(100, -500), vw, vh, 0, 1).prio).toBe(3);
  });
  it('a rail card right of the screen is ahead when moving right; distance orders them', () => {
    const near = artPriority(box(2000, 100), vw, vh, 1, 0);
    const far = artPriority(box(3500, 100), vw, vh, 1, 0);
    expect(near.prio).toBe(2);
    expect(near.order).toBeLessThan(far.order);
    expect(artPriority(box(2000, 100), vw, vh, -1, 0).prio).toBe(3);
  });
  it('with no known direction both sides count as ahead', () => expect(artPriority(box(100, 1200), vw, vh, 0, 0).prio).toBe(2));
});

describe('blurhashColor (placeholder with no canvas)', () => {
  it('reads the DC term: a flat mid-grey hash gives that grey', () => {
    // "L" size flag, quant 0, DC = 0x808080 → base83 "2sXd"-style 4 chars; build it from the charset
    const B83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
    let v = 0x336699;
    let enc = '';
    for (let i = 0; i < 4; i++) {
      enc = B83[v % 83]! + enc;
      v = Math.floor(v / 83);
    }
    expect(blurhashColor(`L0${enc}abcdefgh`)).toBe('rgb(51,102,153)');
  });
  it('known real hash and malformed ones', () => {
    expect(blurhashColor('LEHV6nWB2yk8pyo0adR*.7kCMdnj')).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
    expect(blurhashColor('')).toBeUndefined();
    expect(blurhashColor(undefined)).toBeUndefined();
    expect(blurhashColor('L0 bad hash')).toBeUndefined();
  });
});

describe('DecodedLru', () => {
  it('evicts the least recently seen beyond max, calling drop, but never the one just touched or one kept', () => {
    const lru = new DecodedLru<{ id: number; near?: boolean }>(3);
    const dropped: number[] = [];
    const items = [1, 2, 3, 4, 5].map((id) => ({ id, near: id === 2 }));
    for (const it of items.slice(0, 3)) lru.touch(it, () => dropped.push(it.id), (k) => !!k.near);
    lru.touch(items[0]!, undefined, (k) => !!k.near); // 1 seen again → order 2,3,1
    const gone = lru.touch(items[3]!, () => dropped.push(4), (k) => !!k.near);
    expect(gone.map((k) => k.id)).toEqual([3]); // 2 is near (kept), 3 is the oldest evictable
    expect(dropped).toEqual([3]);
    expect(lru.size).toBe(3);
    lru.touch(items[4]!, () => dropped.push(5), (k) => !!k.near);
    expect(dropped).toEqual([3, 1]);
  });
  it('an unbounded LRU never evicts', () => {
    const lru = new DecodedLru<number>(Infinity);
    for (let i = 0; i < 1000; i++) expect(lru.touch(i)).toEqual([]);
  });
});

describe('size picker caps', () => {
  it('tiles on low-end devices are capped at 2x DPR; heroes keep the full DPR', () => {
    expect(dprFor(3, true, true)).toBe(TILE_DPR_LOW_END);
    expect(dprFor(3, false, true)).toBe(3);
    expect(dprFor(3, true, false)).toBe(3);
    expect(dprFor(1, true, true)).toBe(1);
  });
  it('a 126 px phone poster at DPR 3 asks for 480 normally and 320 with the low-end cap', () => {
    expect(requestWidth(126, 3, 1.1)).toBe(480);
    expect(requestWidth(126, 3, 1.1, dprFor(3, true, true))).toBe(320);
  });
});
