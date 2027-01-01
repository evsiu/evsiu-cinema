// What is about to be pressed is got ready before the press (web/src/nav/intent.ts, nav/pointerIntent.ts, data/prefetch.ts), and nothing else is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CinemaSource, TitleDetail, TitleKind } from '../../shared/types';
import { Allowance, mayRead, Rhythm, type Now } from '../../web/src/nav/intent';
import { aimOf, tapSpots, type Spot } from '../../web/src/nav/pointerIntent';

/** a hand's own way to a spot (minimum jerk), as a mouse reports it: a move every 16 ms */
function reach(from: { x: number; y: number }, to: { x: number; y: number }, ms: number, step = 16): Spot[] {
  const out: Spot[] = [];
  for (let t = 0; t <= ms; t += step) {
    const k = t / ms;
    const s = k * k * k * (10 - 15 * k + 6 * k * k);
    out.push({ x: from.x + (to.x - from.x) * s, y: from.y + (to.y - from.y) * s, t: 1000 + t });
  }
  return out;
}

describe('a mouse on its way', () => {
  // cards are about 220 x 330 px: the end of the path must be known to well within one
  for (const [ms, dx, dy] of [[420, 700, 330], [550, 1100, -400], [330, 260, 40], [700, 1500, 200]] as const)
    it(`${Math.round(Math.hypot(dx, dy))} px in ${ms} ms: known early, and right`, () => {
      const way = reach({ x: 100, y: 500 }, { x: 100 + dx, y: 500 + dy }, ms);
      const looks = way.map((_, i) => ({ left: ms - i * 16, aim: aimOf(way.slice(0, i + 1)) }));
      const known = looks.filter((l) => l.aim);
      expect(known.length).toBeGreaterThan(3);
      // at least two looks (the second confirms the first) while there is still 0.05 s to go
      expect(known[1]!.left).toBeGreaterThanOrEqual(50);
      for (const l of known) expect(Math.hypot(l.aim!.x - (100 + dx), l.aim!.y - (500 + dy))).toBeLessThan(80);
    });

  it('says nothing while the hand speeds up, moves on evenly, or sweeps across', () => {
    const way = reach({ x: 0, y: 0 }, { x: 1200, y: 0 }, 500);
    for (let i = 1; i <= way.length / 2; i++) expect(aimOf(way.slice(0, i))).toBeNull();
    const even = Array.from({ length: 12 }, (_, i) => ({ x: i * 24, y: 300, t: i * 16 }));
    expect(aimOf(even)).toBeNull();
    // even, with the unsteady timing real events have
    expect(aimOf(even.map((s, i) => ({ ...s, x: s.x + (i % 2 ? 2 : -2) })))).toBeNull();
  });

  it('needs a path: one or two moves (a test robot, a mouse that jumps) are no aim', () => {
    expect(aimOf([])).toBeNull();
    expect(aimOf([{ x: 5, y: 5, t: 1 }, { x: 900, y: 5, t: 2 }])).toBeNull();
  });
});

describe('the rhythm of a remote', () => {
  const walk = (gap: number, n = 8) => {
    const r = new Rhythm();
    for (let i = 0; i < n; i++) r.press(1000 + i * gap);
    return r.wait;
  };
  it('waits longer than this person rests between two steps, so a walk reads nothing on its way', () => {
    for (const gap of [110, 140, 180, 220]) expect(walk(gap)).toBeGreaterThan(gap * 1.15);
  });
  it('is sooner than 0.3 s for most, never later, never under 0.13 s', () => {
    expect(walk(140)).toBeLessThan(215);
    expect(walk(70)).toBe(130);
    expect(walk(500)).toBe(300);
    expect(new Rhythm().wait).toBeLessThan(300);
  });
  it('a pause between two walks is not a step', () => {
    const r = new Rhythm();
    for (const t of [0, 150, 300, 450, 600, 9000, 9150, 9300]) r.press(t);
    expect(r.wait).toBeLessThan(220);
  });
});

describe('when nothing is read ahead', () => {
  const calm: Now = { hidden: false, saving: false, busy: false, loading: false };
  it('Save-Data, a hidden tab, a page being flung past or with pictures still waiting', () => {
    for (const s of ['aim', 'rest', 'stop', 'guess'] as const) {
      expect(mayRead(s, calm)).toBe(true);
      for (const k of ['hidden', 'saving', 'busy'] as const) expect(mayRead(s, { ...calm, [k]: true })).toBe(false);
    }
    // a guess also waits for every picture; a mouse on its way to a card does not
    expect(mayRead('guess', { ...calm, loading: true })).toBe(false);
    expect(mayRead('aim', { ...calm, loading: true })).toBe(true);
  });
  it('at most so many a minute', () => {
    const a = new Allowance(3);
    expect([0, 1, 2, 3].map((t) => a.take(t))).toEqual([true, true, true, false]);
    expect(a.take(59_000)).toBe(false);
    expect(a.take(60_001)).toBe(true);
  });
});

describe('where a tap is likely', () => {
  it('the row a finger has just moved comes first, then the middle of the page', () => {
    expect(tapSpots(400, 800)[0]).toEqual([200, 368]);
    expect(tapSpots(400, 800, 640)[0]).toEqual([200, 640]);
    expect(tapSpots(400, 800, -90)[0]).toEqual([200, 368]); // that row is off the screen
    expect(tapSpots(400, 800, 640).every(([x, y]) => x > 0 && x < 400 && y > 0 && y < 800)).toBe(true);
  });
});

describe('the remote, a title at a time', () => {
  let reads: { id: string; at: number; guess?: boolean }[];
  let hints: number;
  let source: CinemaSource;
  let t0: number;
  const keys: Record<string, ((e: unknown) => void)[]> = {};
  const press = (repeat = false) => keys.keydown!.forEach((f) => f({ key: 'ArrowRight', keyCode: 39, repeat, timeStamp: performance.now() }));
  const up = () => keys.keyup!.forEach((f) => f({ key: 'ArrowRight', keyCode: 39 }));
  const holding = { on: false };

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    for (const k of Object.keys(keys)) delete keys[k];
    holding.on = false;
    const add = (k: string, f: (e: unknown) => void) => void (keys[k] ??= []).push(f);
    vi.stubGlobal('window', { addEventListener: add, innerWidth: 960, innerHeight: 540 });
    vi.stubGlobal('document', { visibilityState: 'visible', documentElement: { className: '', classList: { contains: (c: string) => c === 'nav-hold' && holding.on } }, addEventListener: () => {} });
    reads = [];
    hints = 0;
    t0 = Date.now();
    source = {
      getTitle: (kind: TitleKind, id: string, guess?: boolean) => (reads.push({ id, at: Date.now() - t0, guess }), Promise.resolve({ kind, id } as TitleDetail)),
      hintPlay: () => void hints++,
    } as unknown as CinemaSource;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const setUp = async () => {
    const { installIntent } = await import('../../web/src/nav/intent');
    const { dwellPrefetch, pressPrefetch } = await import('../../web/src/data/prefetch');
    installIntent();
    return { dwellPrefetch, pressPrefetch };
  };

  it('a steady walk reads nothing on its way; the card it stops on is read before 0.3 s, the film itself is not touched sooner than that', async () => {
    const { dwellPrefetch } = await setUp();
    for (let i = 0; i < 6; i++) {
      press();
      dwellPrefetch(source, 'movie', `m${i}`);
      vi.advanceTimersByTime(60);
      up();
      vi.advanceTimersByTime(80);
    }
    const stopped = 5 * 140;
    expect(reads.map((r) => r.id)).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(reads.map((r) => r.id)).toEqual(['m5']);
    expect(reads[0]!.at - stopped).toBeLessThan(240);
    expect(hints).toBe(0);
    vi.advanceTimersByTime(200);
    expect(reads.length).toBe(1);
    expect(hints).toBe(1);
  });

  it('a held key reads nothing', async () => {
    const { dwellPrefetch } = await setUp();
    press();
    dwellPrefetch(source, 'movie', 'first');
    vi.advanceTimersByTime(280);
    holding.on = true;
    for (let i = 0; i < 12; i++) {
      press(true);
      dwellPrefetch(source, 'movie', `h${i}`);
      vi.advanceTimersByTime(160);
    }
    expect(reads).toEqual([]);
  });

  it('a title that is only expected costs its details and nothing else; the press then opens on what is in hand', async () => {
    const { pressPrefetch } = await setUp();
    const { noteOpens, ready } = await import('../../web/src/nav/intent');
    const card = {} as Element;
    noteOpens(card, { current: { onPress: () => pressPrefetch(source, 'movie', 'm') } });
    ready(card, 'guess');
    ready(card, 'guess');
    expect(reads).toMatchObject([{ id: 'm', guess: true }]);
    pressPrefetch(source, 'movie', 'm');
    expect(reads.length).toBe(1);
    expect(hints).toBe(0);
    // and not without end: a minute has its allowance
    for (let i = 0; i < 60; i++) {
      noteOpens(card, { current: { onPress: () => pressPrefetch(source, 'movie', `g${i}`) } });
      ready(card, 'guess');
    }
    expect(reads.length).toBeLessThanOrEqual(12);
  });

  it('its logo comes along, since the page waits for it; its big picture does not, and neither does anything once the page is busy again', async () => {
    const asked: string[] = [];
    vi.stubGlobal('Image', class { set src(u: string) { asked.push(u); } });
    const { pressPrefetch } = await setUp();
    const { noteOpens, ready } = await import('../../web/src/nav/intent');
    const { logoWidth } = await import('../../web/src/art/reveal');
    const { imageQueue } = await import('../../web/src/art/loader');
    logoWidth.title = 400; // (a title page was open before)
    const img = (id: string, kind: string) => ({ kind: 'url', url: `/api/img?src=${kind}-${id}&w=640` });
    source.getTitle = ((kind: TitleKind, id: string) => Promise.resolve({ kind, id, logo: img(id, 'logo'), backdrop: img(id, 'big') })) as unknown as CinemaSource['getTitle'];
    const guess = async (id: string, meanwhile?: () => void) => {
      const card = {} as Element;
      noteOpens(card, { current: { onPress: () => pressPrefetch(source, 'movie', id) } });
      ready(card, 'guess');
      meanwhile?.();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    await guess('a');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/logo-a.*w=400/);
    await guess('b', () => imageQueue.hold(true)); // flung on while its details were under way
    expect(asked).toHaveLength(1);
  });

  it('a ring moved by anything but a press (a pointer, a page placing its focus) waits the 0.3 s it always did', async () => {
    const { dwellPrefetch } = await setUp();
    vi.advanceTimersByTime(5000);
    t0 = Date.now();
    dwellPrefetch(source, 'movie', 'a');
    vi.advanceTimersByTime(290);
    expect(reads).toEqual([]);
    vi.advanceTimersByTime(20);
    expect(reads.map((r) => r.id)).toEqual(['a']);
  });
});

describe('titles read ahead and the pages in hand', () => {
  it('never push Home out of the page cache', async () => {
    vi.resetModules();
    const { peekPage, rememberPage, setPageScope } = await import('../../web/src/data/pages');
    setPageScope('p', 1);
    rememberPage('home', { rows: [] });
    rememberPage('kind:movie', { rows: [] });
    for (let i = 0; i < 90; i++) rememberPage(`title:movie:t${i}`, { id: i });
    expect(peekPage('home')).toBeTruthy();
    expect(peekPage('kind:movie')).toBeTruthy();
    expect(peekPage('title:movie:t89')).toBeTruthy();
    expect(peekPage('title:movie:t0')).toBeUndefined();
  });
});
