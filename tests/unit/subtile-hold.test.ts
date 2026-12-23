// Hold-Select: the pure detector (nav/hold.ts), the option lists (components/subtileRegistry.ts) and the placement maths (subtilePlace.ts).
import { describe, expect, it } from 'vitest';
import { createHold, HOLD_WATCHDOG_MS, SHAKE_MS, type HoldClock, type HoldPhase } from '../../web/src/nav/hold';
import { buildSubtiles, filterItems, registeredKinds, type SubtileEnv, type SubtileItem } from '../../web/src/components/subtileRegistry';
import '../../web/src/components/subtileSports';
import { liftedRect, placeNear, placeStack } from '../../web/src/components/subtilePlace';
import { T, title } from './fixtures';
import type { Episode, Genre, LiveChannel, LiveProgram, Profile } from '../../shared/types';
import type { SportGame } from '../../shared/sports';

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
  setChannelFavorite: async () => undefined,
  record: async () => undefined,
  cancelRecording: async () => undefined,
  favoriteTeams: [],
  setFavoriteTeams: () => undefined,
  changed: () => undefined,
  ...o,
});
const ids = (xs: SubtileItem[]) => xs.map((x) => x.id);

describe('subtileRegistry: what each real tile offers', () => {
  it('registers every tile type the layer is wired to', () => {
    expect(registeredKinds().sort()).toEqual(['brand', 'channel', 'collection', 'collectionGroup', 'continue', 'episode', 'genre', 'guideCell', 'poster', 'profile', 'season', 'sportGame', 'top10']);
  });

  it('a ready film: Play, Go to movie, My List, Mark watched', () => {
    expect(ids(buildSubtiles('poster', { t: T.meridian }, env()))).toEqual(['play', 'details', 'list', 'watched']);
  });

  it('a show opens its page instead of playing (never mid-series); an on-demand film has no Play or Mark watched', () => {
    expect(ids(buildSubtiles('poster', { t: T.lowtide }, env()))).toEqual(['details', 'list']);
    expect(ids(buildSubtiles('poster', { t: T.ashfall }, env()))).toEqual(['details', 'list']);
  });

  it('part-way: "Start from beginning" is the second choice (film, Continue Watching, episode), and only then', () => {
    const half = title({ id: 'h', title: 'Half', user: { progress: 0.4 }, runtimeMin: 100 });
    const went: string[] = [];
    const go = env({ go: (p) => void went.push(p) });
    const film = buildSubtiles('poster', { t: half }, go);
    expect(ids(film).slice(0, 2)).toEqual(['play', 'restart']);
    expect(film[0]!.label).toBe('Resume');
    expect(film[1]!.label).toBe('Start from beginning');
    const cw = buildSubtiles('continue', { t: half }, go);
    const ep = { id: 'e1', season: 1, number: 2, title: 'Two', user: { progress: 0.4 }, availability: { state: 'ready' } } as unknown as Episode;
    for (const l of [film, cw, buildSubtiles('continue', { t: T.lowtide, ep }, go), buildSubtiles('episode', { t: T.lowtide, ep }, go)]) void l.find((i) => i.id === 'restart')!.run();
    expect(went).toEqual(['/play/h?restart=1', '/play/h?restart=1', '/play/s1?episode=e1&restart=1', '/play/s1?episode=e1&restart=1']);
    expect(ids(buildSubtiles('episode', { t: T.lowtide, ep: { ...ep, user: { played: true } } as Episode }, go))).not.toContain('restart');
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
    expect(ids(buildSubtiles('continue', { t: T.lowtide, ep }, env()))).toEqual(['play', 'restart', 'details', 'watched']);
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

describe('subtileRegistry: sports, profile and Live TV tiles', () => {
  const game = { id: 'g1', name: 'A v B', state: 'in', start: '2026-11-05T20:00:00Z', sides: [{ name: 'Alpha', short: 'ALP', teamId: '1' }, { name: 'Bravo', short: 'BRV', teamId: '2' }] } as unknown as SportGame;
  const leagueId = 'nba';

  it('sport game: Watch (when a carrier exists), Open game, one Follow per side, More league', () => {
    const items = buildSubtiles('sportGame', { league: leagueId, g: game, carrier: { id: 'ch1', name: 'Hoops' } }, env());
    expect(ids(items)).toEqual(['watch', 'open', 'follow-1', 'follow-2', 'league']);
    expect(ids(buildSubtiles('sportGame', { league: leagueId, g: { ...game, state: 'post' } as SportGame, carrier: { id: 'ch1', name: 'Hoops' } }, env()))).not.toContain('watch');
  });

  it('sport game: follow toggles the team key in the followed list and says so', () => {
    const saved: string[][] = [];
    const toasts: string[] = [];
    const e = env({ favoriteTeams: ['nba:2'], setFavoriteTeams: (n) => void saved.push(n), toast: (t) => void toasts.push(t) });
    const items = buildSubtiles('sportGame', { league: leagueId, g: game }, e);
    expect(items.find((i) => i.id === 'follow-1')!.label).toBe('Follow ALP');
    expect(items.find((i) => i.id === 'follow-2')!.label).toBe('Unfollow BRV');
    void items.find((i) => i.id === 'follow-1')!.run();
    void items.find((i) => i.id === 'follow-2')!.run();
    expect(saved).toEqual([['nba:2', 'nba:1'], []]);
    expect(toasts).toEqual(['Following Alpha', 'Unfollowed Bravo']);
  });

  it('sport game: an unknown league or a game without team ids offers only Open', () => {
    expect(ids(buildSubtiles('sportGame', { league: 'zzz', g: game }, env()))).toEqual(['open']);
    const noIds = { ...game, sides: [{ name: 'A', short: 'A' }, { name: 'B', short: 'B' }] } as unknown as SportGame;
    expect(ids(buildSubtiles('sportGame', { league: leagueId, g: noIds }, env()))).toEqual(['open', 'league']);
  });

  const prof = { id: 'p1', name: 'Sam', hasPin: true } as Profile;
  it('profile: Switch (names the PIN), Manage only when the page can', async () => {
    const calls: string[] = [];
    const items = buildSubtiles('profile', { p: prof, current: false, enter: () => void calls.push('enter'), manage: () => void calls.push('manage') }, env());
    expect(items.map((i) => [i.id, i.label, i.hint])).toEqual([['switch', 'Switch to Sam', 'PIN'], ['manage', 'Manage profiles', 'Admin PIN']]);
    items.forEach((i) => void i.run());
    expect(calls).toEqual(['enter', 'manage']);
    expect(ids(buildSubtiles('profile', { p: prof, current: true, enter: () => undefined }, env()))).toEqual(['switch']);
    expect(buildSubtiles('profile', { p: prof, current: true, enter: () => undefined }, env())[0]!.label).toBe('Continue as Sam');
  });

  const now = Date.parse('2026-11-05T20:30:00Z');
  const ch = { id: 'c1', name: 'Desert 3', number: '3.1', favorite: false, programs: [] } as unknown as LiveChannel;
  const airing = { id: 'p1', title: 'News', start: '2026-11-05T20:00:00Z', end: '2026-11-05T21:00:00Z' } as LiveProgram;
  const later = { id: 'p2', title: 'Film', start: '2026-11-05T22:00:00Z', end: '2026-11-05T23:30:00Z', seriesId: 's' } as LiveProgram;

  it('guide cell: an airing programme can be watched; a later one cannot, but can be recorded (and as a series)', () => {
    const open = () => undefined;
    expect(ids(buildSubtiles('guideCell', { ch, p: airing, openSheet: open, now }, env()))).toEqual(['watch', 'details', 'record', 'fav']);
    expect(ids(buildSubtiles('guideCell', { ch, p: later, openSheet: open, now }, env()))).toEqual(['details', 'record', 'series', 'fav']);
  });

  it('guide cell: a scheduled recording offers Cancel (danger); a kids profile gets no record items; a placeholder block is not recordable', async () => {
    const cancelled: string[] = [];
    const sched = { ...later, timerId: 't9' } as LiveProgram;
    const items = buildSubtiles('guideCell', { ch, p: sched, openSheet: () => undefined, now }, env({ cancelRecording: async (id) => void cancelled.push(id) }));
    expect(ids(items)).toEqual(['details', 'cancel', 'fav']);
    expect(items[1]!.danger).toBe(true);
    await items[1]!.run();
    expect(cancelled).toEqual(['t9']);
    expect(ids(buildSubtiles('guideCell', { ch, p: later, openSheet: () => undefined, now }, env({ isKids: true })))).toEqual(['details', 'fav']);
    expect(ids(buildSubtiles('guideCell', { ch, p: { ...airing, id: 'c1:live' }, openSheet: () => undefined, now }, env()))).toEqual(['watch', 'details', 'fav']);
    expect(buildSubtiles('guideCell', { ch: undefined as never, p: undefined as never, openSheet: () => undefined, now }, env())).toEqual([]);
  });

  it('guide cell / channel: Record calls record(programId) and Favorite flips the channel', async () => {
    const rec: Array<[string, boolean | undefined]> = [];
    const fav: Array<[string, boolean]> = [];
    const e = env({ record: async (id, series) => void rec.push([id, series]), setChannelFavorite: async (id, on) => void fav.push([id, on]) });
    const g = buildSubtiles('guideCell', { ch, p: later, openSheet: () => undefined, now }, e);
    await g.find((i) => i.id === 'record')!.run();
    await g.find((i) => i.id === 'series')!.run();
    await g.find((i) => i.id === 'fav')!.run();
    expect(rec).toEqual([['p2', undefined], ['p2', true]]);
    expect(fav).toEqual([['c1', true]]);
    const t = buildSubtiles('channel', { ch: { ...ch, favorite: true }, p: airing, now }, e);
    expect(ids(t)).toEqual(['watch', 'fav', 'record']);
    expect(t[1]!.label).toBe('Remove from favorites');
    await t[1]!.run();
    expect(fav[1]).toEqual(['c1', false]);
    expect(ids(buildSubtiles('channel', { ch: { ...ch, dead: true }, p: airing, now }, e))).toEqual(['watch', 'fav']);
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

describe('subtilePlace: opened from the "..." button (or a right-click) it lines up with what was clicked', () => {
  const panel = { w: 572, h: 366 };
  it('3440x1440: top level with the button, left edge right next to it', () => {
    const p = placeNear({ l: 605, t: 549, w: 44, h: 44 }, panel, { w: 3440, h: 1440 });
    expect(p).toMatchObject({ variant: 'stack', side: 'right', y: 549 });
    expect(p.x - 649).toBeGreaterThanOrEqual(0);
    expect(p.x - 649).toBeLessThanOrEqual(12);
  });
  it('a tile at the right edge: left of the tile (never over it), same height', () => {
    const tile = { l: 1500, t: 400, w: 380, h: 270 };
    const p = placeNear({ l: 1840, t: 410, w: 32, h: 32 }, panel, { w: 1920, h: 1080 }, { tile });
    expect(p.side).toBe('left');
    expect(p.x + panel.w).toBeLessThanOrEqual(1500);
    expect(p.y).toBe(410);
  });
  it('near the bottom it is nudged up just enough to stay in the safe area', () => {
    const p = placeNear({ l: 400, t: 1000, w: 32, h: 32 }, panel, { w: 1920, h: 1080 });
    expect(p.y + panel.h).toBeLessThanOrEqual(1080 - 54);
  });
  it('no room either side: the bottom sheet', () => {
    expect(placeNear({ l: 300, t: 100, w: 30, h: 30 }, panel, { w: 700, h: 600 }, { tile: { l: 100, t: 90, w: 240, h: 150 } }).variant).toBe('sheet');
  });
});
