// Hold-Select: the pure detector (nav/hold.ts), the option lists (components/subtileRegistry.ts) and the placement maths (subtilePlace.ts).
import { describe, expect, it } from 'vitest';
import { createHold, HOLD_WATCHDOG_MS, SHAKE_MS, type HoldClock, type HoldPhase } from '../../web/src/nav/hold';
import { buildSubtiles, filterItems, registeredKinds, type SubtileEnv, type SubtileItem } from '../../web/src/components/subtileRegistry';
import { liftedRect, placeStack } from '../../web/src/components/subtilePlace';
import { T, title } from './fixtures';
import type { Episode, Genre } from '../../shared/types';

/** a fake clock: timers fire when `advance` passes them */
function fakeClock() {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: HoldClock = {
    set(fn, ms) {
      timers.set(++id, { at: now + ms, fn });
      return id;
    },
    clear(h) {
      timers.delete(h as number);
    },
  };
  return {
    clock,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
      }
      now = end;
    },
    pending: () => timers.size,
  };
}

function rig(open: boolean | void = true, ms = 450) {
  const f = fakeClock();
  const log: string[] = [];
  const phases: HoldPhase[] = [];
  const hold = createHold(
    {
      onOpen: () => (log.push('open'), open),
      onSelect: () => void log.push('select'),
      onCancel: () => void log.push('cancel'),
      onPhase: (p) => void phases.push(p),
    },
    { ms, clock: f.clock },
  );
  return { f, log, phases, hold };
}

describe('hold.ts: the Hold-Select state machine', () => {
  it('opens once the key has been down for the hold time, and not before', () => {
    const { f, log, hold } = rig();
    hold.down();
    f.advance(449);
    expect(log).toEqual([]);
    expect(hold.phase()).toBe('charging');
    f.advance(1);
    expect(log).toEqual(['open']);
    expect(hold.phase()).toBe('open');
  });

  it('releasing before the threshold is an ordinary press (select), exactly once, with no later open', () => {
    const { f, log, hold } = rig();
    hold.down();
    f.advance(200);
    hold.up();
    expect(log).toEqual(['select']);
    expect(hold.phase()).toBe('idle');
    f.advance(5000);
    expect(log).toEqual(['select']);
    expect(f.pending()).toBe(0);
  });

  it('releasing after the layer opened selects nothing', () => {
    const { f, log, hold } = rig();
    hold.down();
    f.advance(500);
    hold.up();
    expect(log).toEqual(['open']);
    expect(hold.phase()).toBe('idle');
  });

  it('auto-repeat keydowns are ignored (no restart, no second open)', () => {
    const { f, log, hold } = rig();
    hold.down();
    for (let i = 0; i < 20; i++) {
      f.advance(40);
      hold.down(true);
    }
    expect(log).toEqual(['open']);
    // a fresh (non-repeat) down while still charging / open is ignored too
    hold.down();
    f.advance(2000);
    expect(log).toEqual(['open']);
  });

  it('a window blur while charging cancels it: no open, no select', () => {
    const { f, log, hold } = rig();
    hold.down();
    f.advance(100);
    hold.cancel();
    f.advance(1000);
    expect(log).toEqual(['cancel']);
    expect(hold.phase()).toBe('idle');
  });

  it('the watchdog frees a machine whose keyup never arrived (open and charging)', () => {
    const a = rig();
    a.hold.down();
    a.f.advance(450);
    expect(a.hold.phase()).toBe('open');
    a.f.advance(HOLD_WATCHDOG_MS);
    expect(a.hold.phase()).toBe('idle');
    // a long threshold: the watchdog (3 s) beats it and cancels
    const b = rig(true, 5000);
    b.hold.down();
    b.f.advance(HOLD_WATCHDOG_MS);
    expect(b.log).toEqual(['cancel']);
    expect(b.hold.phase()).toBe('idle');
  });

  it('nothing to open: the tile shakes for 360 ms and the next press works again', () => {
    const { f, log, phases, hold } = rig(false);
    hold.down();
    f.advance(450);
    expect(hold.phase()).toBe('shake');
    expect(phases).toEqual(['charging', 'shake']);
    hold.down(); // ignored while shaking
    f.advance(SHAKE_MS);
    expect(hold.phase()).toBe('idle');
    hold.down();
    f.advance(100);
    hold.up();
    expect(log).toEqual(['open', 'select']);
  });

  it('closed() returns an open machine to idle so the next hold can start', () => {
    const { f, log, hold } = rig();
    hold.down();
    f.advance(450);
    hold.closed();
    expect(hold.phase()).toBe('idle');
    hold.down();
    f.advance(450);
    expect(log).toEqual(['open', 'open']);
  });

  it('setMs changes the threshold for the next hold (350 / 450 / 600)', () => {
    const { f, log, hold } = rig();
    hold.setMs(600);
    hold.down();
    f.advance(599);
    expect(log).toEqual([]);
    f.advance(1);
    expect(log).toEqual(['open']);
  });
});

const env = (o: Partial<SubtileEnv> = {}): SubtileEnv => ({
  go: () => undefined,
  toast: () => undefined,
  isKids: false,
  hideScores: false,
  online: true,
  setMyList: async () => undefined,
  markWatched: async () => undefined,
  removeFromContinue: async () => undefined,
  changed: () => undefined,
  ...o,
});
const ids = (xs: SubtileItem[]) => xs.map((x) => x.id);

describe('subtileRegistry: what each real tile offers', () => {
  it('registers every tile type the layer is wired to', () => {
    expect(registeredKinds().sort()).toEqual(['brand', 'collection', 'collectionGroup', 'continue', 'episode', 'genre', 'poster', 'season', 'top10']);
  });

  it('a ready film: Play, Go to movie, My List, Mark watched', () => {
    expect(ids(buildSubtiles('poster', { t: T.meridian }, env()))).toEqual(['play', 'details', 'list', 'watched']);
  });

  it('a show opens its page instead of playing (never mid-series); an on-demand film has no Play or Mark watched', () => {
    expect(ids(buildSubtiles('poster', { t: T.lowtide }, env()))).toEqual(['details', 'list']);
    expect(ids(buildSubtiles('poster', { t: T.ashfall }, env()))).toEqual(['details', 'list']);
  });

  it('My List label follows the state', () => {
    const on = title({ id: 'x', title: 'X', user: { inMyList: true } });
    const items = buildSubtiles('poster', { t: on }, env());
    expect(items.find((i) => i.id === 'list')!.label).toBe('Remove from My List');
    expect(buildSubtiles('top10', { t: T.fennel, rank: 3 }, env()).find((i) => i.id === 'list')!.label).toBe('Add to My List');
  });

  it('a Kids profile does not get Mark watched; Spoiler-free hides score items; offline hides network items', () => {
    expect(ids(buildSubtiles('poster', { t: T.meridian }, env({ isKids: true })))).toEqual(['play', 'details', 'list']);
    const items: SubtileItem[] = [
      { id: 'a', label: 'A', icon: 'x', run: () => undefined },
      { id: 'b', label: 'B', icon: 'x', run: () => undefined, revealsScores: true },
      { id: 'c', label: 'C', icon: 'x', run: () => undefined, needsNet: true },
      { id: 'd', label: 'D', icon: 'x', run: () => undefined, notKids: true },
    ];
    expect(ids(filterItems(items, { isKids: false, hideScores: true, online: true }))).toEqual(['a', 'c', 'd']);
    expect(ids(filterItems(items, { isKids: true, hideScores: false, online: false }))).toEqual(['a', 'b']);
  });

  it('an unreleased title has no Play', () => {
    const soon = title({ id: 'u', title: 'Soon', unreleased: { label: 'Coming 2027' } as never });
    expect(ids(buildSubtiles('poster', { t: soon }, env()))).not.toContain('play');
  });

  it('Continue: Resume, Go to show, Mark watched, Remove only when removable; Remove runs removeFromContinue then onRemoved', async () => {
    const ep = { id: 'e1', season: 1, number: 2, title: 'Two', user: { progress: 0.4 }, availability: { state: 'ready' } } as unknown as Episode;
    expect(ids(buildSubtiles('continue', { t: T.lowtide, ep }, env()))).toEqual(['play', 'details', 'watched']);
    const calls: string[] = [];
    const items = buildSubtiles('continue', { t: T.lowtide, ep, removable: true, onRemoved: () => calls.push('removed') }, env({ removeFromContinue: async (id) => void calls.push(id) }));
    expect(items.at(-1)).toMatchObject({ id: 'remove', danger: true, testId: 'remove-continue' });
    await items.at(-1)!.run();
    expect(calls).toEqual(['s1', 'removed']);
  });

  it('Continue: a failed remove toasts and does not call onRemoved', async () => {
    const toasts: string[] = [];
    let removed = false;
    const items = buildSubtiles('continue', { t: T.meridian, removable: true, onRemoved: () => (removed = true) }, env({ toast: (t) => void toasts.push(t), removeFromContinue: async () => { throw new Error('boom'); } }));
    await items.find((i) => i.id === 'remove')!.run();
    expect(removed).toBe(false);
    expect(toasts[0]).toContain('boom');
  });

  it('Episode, genre, brand, season, collection and group lists are non-empty and route somewhere real', () => {
    const paths: string[] = [];
    const e = env({ go: (p) => void paths.push(p) });
    const ep = { id: 'e9', season: 2, number: 1, title: 'Nine', availability: { state: 'ready' } } as unknown as Episode;
    expect(ids(buildSubtiles('episode', { t: T.lowtide, ep }, e))).toEqual(['play', 'details', 'watched']);
    const g: Genre = { id: 'drama', name: 'Drama', seed: 'd' } as Genre;
    const gi = buildSubtiles('genre', { g }, e);
    expect(ids(gi)).toEqual(['open', 'movies', 'shows', 'top', 'nas']);
    gi.forEach((i) => void i.run());
    expect(paths).toEqual(['/genre/drama', '/browse?kind=movie&genre=drama', '/browse?kind=show&genre=drama', '/browse?genre=drama&sort=score', '/browse?genre=drama&where=nas']);
  });

  it('an unregistered kind, or a list the filters empty, is empty (the tile shakes, no layer opens)', () => {
    expect(buildSubtiles('nope' as never, {} as never, env())).toEqual([]);
    const only: SubtileItem[] = [{ id: 'k', label: 'K', icon: 'x', run: () => undefined, notKids: true }];
    expect(filterItems(only, { isKids: true, hideScores: false, online: true })).toEqual([]);
  });

  it('brand lists: Open, its streaming service page, then up to three of its collections', () => {
    const paths: string[] = [];
    const brand = { id: 'disney', label: 'Disney+', service: 'disney', collections: ['disney-animation', 'toy-story'] } as never;
    const items = buildSubtiles('brand', { brand }, env({ go: (p) => void paths.push(p) }));
    expect(items[0]!.id).toBe('open');
    expect(items.length).toBeGreaterThanOrEqual(2);
    items.forEach((i) => void i.run());
    expect(paths[0]).toBe('/brand/disney');
    expect(paths.some((p) => p.startsWith('/collections/'))).toBe(true);
  });
});

describe('subtilePlace: the stack beside the lifted tile', () => {
  const vp = { w: 1920, h: 1080 };
  const panel = { w: 416, h: 360 };
  it('right of the tile when it fits, centred on it', () => {
    const p = placeStack({ l: 200, t: 400, w: 240, h: 360 }, panel, vp);
    expect(p).toMatchObject({ variant: 'stack', side: 'right', x: 200 + 240 + 28 });
    expect(p.y).toBe(400 + 180 - 180);
  });
  it('flips to the left near the right edge', () => {
    const p = placeStack({ l: 1500, t: 300, w: 240, h: 360 }, panel, vp);
    expect(p).toMatchObject({ side: 'left', x: 1500 - 28 - 416 });
  });
  it('clamps vertically inside the safe area', () => {
    expect(placeStack({ l: 100, t: 5, w: 240, h: 100 }, panel, vp).y).toBeGreaterThanOrEqual(54);
    expect(placeStack({ l: 100, t: 1000, w: 240, h: 100 }, panel, vp).y + panel.h).toBeLessThanOrEqual(1080 - 54);
  });
  it('falls back to a sheet when neither side fits, or when forced (phone / kids)', () => {
    expect(placeStack({ l: 300, t: 100, w: 400, h: 300 }, panel, { w: 800, h: 600 }).variant).toBe('sheet');
    expect(placeStack({ l: 100, t: 100, w: 100, h: 100 }, panel, vp, { forceSheet: true }).variant).toBe('sheet');
  });
  it('a tile half off the screen is lifted fully inside the safe area', () => {
    expect(liftedRect({ l: -60, t: 0, w: 240, h: 300 }, vp, 76).l).toBe(76);
    expect(liftedRect({ l: 1800, t: 0, w: 240, h: 300 }, vp, 76).l).toBe(1920 - 76 - 240);
  });
});

describe('subtilePlace: a tile off the screen vertically is brought in', () => {
  it('clamps the lifted tile into the safe band', () => {
    expect(liftedRect({ l: 300, t: 1200, w: 240, h: 300 }, { w: 1920, h: 1080 }, 76, 54).t).toBe(1080 - 54 - 300);
    expect(liftedRect({ l: 300, t: -90, w: 240, h: 300 }, { w: 1920, h: 1080 }, 76, 54).t).toBe(54);
  });
});
