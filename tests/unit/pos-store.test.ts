// Round 43: the position store and the restore plan (web/src/nav/posStore.ts) — expiry, bound, which navigation restores what,
// focus fallbacks into changed content, and the tick-by-tick plan (scroll offsets wait for the content, focus waits for the offsets).
import { describe, expect, it } from 'vitest';
import {
  PosStore, RESTORE_FALLBACK_MS, RESTORE_FINAL_MS, RESTORE_HARD_MS, RESTORE_NUDGE_MS, canApply, clampOffset, fallbackKeys, histKey, isContentKey, isTabRoot, planRestore,
  POS_TTL_MS, followItem, listPrefix, nearestSibling, resolveFocus, restoreKeyFor, sameSnapshot, tabKey, type PosSnapshot, type RestoreProbe,
} from '../../web/src/nav/posStore';

const snap = (over: Partial<PosSnapshot> = {}, at = 1000): PosSnapshot => ({ at, path: '/title/show/x', y: 0, scrollers: {}, focus: null, ui: {}, ...over });

describe('PosStore', () => {
  it('returns what was put, and nothing for an unknown key', () => {
    const s = new PosStore(5, 1000, () => 0);
    s.put('h:a', snap({ y: 120 }, 0));
    expect(s.get('h:a')?.y).toBe(120);
    expect(s.get('h:b')).toBeUndefined();
  });

  it('expires after the ttl (and drops the entry)', () => {
    let now = 0;
    const s = new PosStore(5, 1000, () => now);
    s.put('h:a', snap({}, 0));
    now = 1000;
    expect(s.get('h:a')).toBeDefined();
    now = 1001;
    expect(s.get('h:a')).toBeUndefined();
    expect(s.size).toBe(0);
  });

  it('keeps at most `max` entries, dropping the least recently put', () => {
    const s = new PosStore(3, 1e9, () => 0);
    for (const k of ['a', 'b', 'c']) s.put(k, snap({}, 0));
    s.put('a', snap({ y: 1 }, 0)); // a is the newest now
    s.put('d', snap({}, 0));
    expect(s.keys()).toEqual(['c', 'a', 'd']);
  });

  it('round-trips through JSON and ignores malformed or foreign data', () => {
    const s = new PosStore(5, 1e9, () => 0);
    s.put('h:a', snap({ y: 7, focus: 'EP-1-3', scrollers: { 'EPISODES-1#0': [640, 0] }, ui: { season: 2 } }, 0));
    const t = new PosStore(5, 1e9, () => 0);
    t.load(JSON.parse(JSON.stringify(s.toJSON())));
    expect(t.get('h:a')).toEqual(s.get('h:a'));
    const u = new PosStore(5, 1e9, () => 0);
    u.load({ v: 99, e: [['h:a', snap({}, 0)]] });
    u.load({ v: 1, e: [['h:b', { nonsense: true }], [5, snap({}, 0)], 'x'] });
    u.load(null);
    expect(u.size).toBe(0);
  });

  it('does not load expired entries', () => {
    const s = new PosStore(5, 1000, () => 5000);
    s.load({ v: 1, e: [['h:old', snap({}, 0)], ['h:new', snap({}, 4500)]] });
    expect(s.keys()).toEqual(['h:new']);
  });
});

describe('which navigation restores what', () => {
  it('history Back / Forward restores the entry itself', () => {
    expect(restoreKeyFor('POP', 'k1', '/title/movie/a', '/play/a')).toBe(histKey('k1'));
    expect(restoreKeyFor('POP', 'k2', '/', '/live')).toBe(histKey('k2'));
  });

  it('a tab press from another page restores that tab, a press on the tab already open does not', () => {
    expect(restoreKeyFor('PUSH', 'k3', '/', '/live')).toBe(tabKey('/'));
    expect(restoreKeyFor('PUSH', 'k3', '/live', '/title/movie/a')).toBe(tabKey('/live'));
    expect(restoreKeyFor('PUSH', 'k3', '/', '/')).toBeNull();
    expect(restoreKeyFor('PUSH', 'k3', '/', null)).toBeNull();
    // Search always opens empty
    expect(restoreKeyFor('PUSH', 'k3', '/search', '/')).toBeNull();
    expect(restoreKeyFor('POP', 'k5', '/search', '/title/movie/a')).toBe(histKey('k5'));
  });

  it('a forward navigation to a new (non-tab) page starts fresh', () => {
    expect(restoreKeyFor('PUSH', 'k4', '/title/movie/a', '/')).toBeNull();
    expect(restoreKeyFor('PUSH', 'k4', '/brand/disney', '/')).toBeNull();
    expect(restoreKeyFor('PUSH', 'k4', '/sports/league/nba', '/sports')).toBeNull();
  });

  it('knows the tab roots', () => {
    for (const p of ['/', '/movies', '/shows', '/sports', '/live', '/mylist', '/downloads', '/search']) expect(isTabRoot(p)).toBe(true);
    for (const p of ['/title/movie/a', '/browse', '/settings', '/sports/league/nba', '/live/channels', '/live/a/b']) expect(isTabRoot(p)).toBe(false);
  });
});

describe('focus fallbacks (content that changed since the snapshot)', () => {
  it('lists the same list with smaller indexes, nearest first', () => {
    expect(fallbackKeys('EP-2-3')).toEqual(['EP-2-2', 'EP-2-1', 'EP-2-0']);
    expect(fallbackKeys('EP-2-0')).toEqual([]);
    expect(fallbackKeys('TITLE-play')).toEqual([]);
    expect(fallbackKeys('ROW-top-10-500', 5)).toHaveLength(5);
  });

  it('resolves to the key itself, else its nearest left neighbour that exists, else nothing', () => {
    const has = (...ks: string[]) => (k: string) => ks.includes(k);
    expect(resolveFocus('EP-1-6', has('EP-1-6', 'EP-1-5'))).toBe('EP-1-6');
    expect(resolveFocus('EP-1-6', has('EP-1-0', 'EP-1-1', 'EP-1-2'))).toBe('EP-1-2'); // the list shrank
    expect(resolveFocus('EP-1-6', has('TITLE-play'))).toBeNull(); // a different season / a deleted list
    expect(resolveFocus('CAST', has())).toBeNull();
  });

  it('nearest sibling: the highest index below, else the lowest above, only within the same list', () => {
    const sib = ['EP-1-0', 'EP-1-1', 'EP-1-2', 'EP-2-0', 'EP-1-x', 'EP-10-0'];
    expect(nearestSibling('EP-1-99', sib)).toBe('EP-1-2'); // the list shrank
    expect(nearestSibling('EP-1-1', ['EP-1-0', 'EP-1-2'])).toBe('EP-1-0'); // a deleted card lands on its left neighbour
    expect(nearestSibling('EP-1-0', ['EP-1-3', 'EP-1-5'])).toBe('EP-1-3'); // nothing below: the first above
    expect(nearestSibling('EP-3-4', sib)).toBeNull(); // another season's list is not a neighbour
    expect(nearestSibling('TITLE-play', sib)).toBeNull();
    expect(listPrefix('ROW-col-Meridian Cycle-12')).toBe('ROW-col-Meridian Cycle-');
    expect(listPrefix('HERO-play')).toBeNull();
  });

  it('planRestore keeps waiting past the final time while the page is still busy (a lazy lane mounts after the scroll), up to the hard cap', () => {
    const s = snap({ focus: 'ROW-col-X-0' });
    const done = { y: true, scrollers: new Set<string>(), focus: false };
    const busy = { maxY: 0, scrollers: {}, exists: () => false, keysWithPrefix: () => ['ROW-col-X-3'], busy: true };
    const late = planRestore(s, done, busy, RESTORE_FINAL_MS + 500);
    expect(late.done).toBe(false);
    expect(late.focus).toBeUndefined(); // no early nearest-neighbour while a lane may still mount
    const found = planRestore(s, done, { ...busy, exists: (k) => k === 'ROW-col-X-0' }, RESTORE_FINAL_MS + 500);
    expect(found.focus).toBe('ROW-col-X-0');
    const cap = planRestore(s, done, busy, RESTORE_HARD_MS);
    expect(cap.focus).toBe('ROW-col-X-3');
    const idle = planRestore(s, done, { ...busy, busy: false }, RESTORE_FINAL_MS);
    expect(idle.focus).toBe('ROW-col-X-3');
  });

  it('planRestore nudges to the end of a page that is too short for the remembered scroll (so its lazy lanes mount), without finishing the scroll', () => {
    const s = snap({ y: 10700, focus: 'ROW-col-X-0' });
    const p0 = { y: false, scrollers: new Set<string>(), focus: false };
    const probe: RestoreProbe = { maxY: 10600, scrollers: {}, exists: () => false, busy: true };
    expect(planRestore(s, p0, probe, RESTORE_NUDGE_MS - 1).nudgeY).toBeUndefined();
    const n = planRestore(s, p0, probe, RESTORE_NUDGE_MS);
    expect(n.nudgeY).toBe(10600);
    expect(n.y).toBeUndefined();
    expect(n.done).toBe(false);
    const grown = planRestore(s, p0, { ...probe, maxY: 13000 }, RESTORE_NUDGE_MS + 100);
    expect(grown.y).toBe(10700);
    expect(grown.nudgeY).toBeUndefined();
  });

  it('planRestore uses the sibling lookup when the exact key and the near fallbacks are all gone', () => {
    const s = snap({ focus: 'EP-1-99' });
    const p = planRestore(s, { y: true, scrollers: new Set(), focus: false }, { maxY: 0, scrollers: {}, exists: (k) => k === 'EP-1-7', keysWithPrefix: () => ['EP-1-0', 'EP-1-7'] }, RESTORE_FALLBACK_MS);
    expect(p.focus).toBe('EP-1-7');
  });

  it('keeps chrome and engine auto-keys out of a snapshot', () => {
    for (const k of ['TAB-Home', 'TABS', 'TOP-bell', 'TOPRIGHT', 'ROUTE-back', 'SB-home', 'SHEET-close', 'REAUTH-go']) expect(isContentKey(k)).toBe(false);
    for (const k of ['EP-1-3', 'ROW-trending-9', 'HERO-play', 'TITLE-play', 'BROWSE-12']) expect(isContentKey(k)).toBe(true);
    expect(isContentKey(null)).toBe(false);
    expect(isContentKey('')).toBe(false);
  });
});

describe('offsets', () => {
  it('clamps to what the content allows', () => {
    expect(clampOffset(500, 300)).toBe(300);
    expect(clampOffset(120.4, 300)).toBe(120);
    expect(clampOffset(500, 0)).toBe(0);
    expect(clampOffset(-5, 300)).toBe(0);
  });
  it('waits until the content is long enough (1 px tolerance)', () => {
    expect(canApply(500, 499)).toBe(true);
    expect(canApply(500, 400)).toBe(false);
    expect(canApply(0, 0)).toBe(true);
  });
  it('sameSnapshot compares substance, not time', () => {
    const a = snap({ y: 5, focus: 'A-1', scrollers: { r: [1, 2] }, ui: { s: 1 } }, 1);
    expect(sameSnapshot(a, { ...a, at: 99, scrollers: { r: [1, 2] }, ui: { s: 1 } })).toBe(true);
    expect(sameSnapshot(a, { ...a, scrollers: { r: [1, 3] } })).toBe(false);
    expect(sameSnapshot(a, { ...a, focus: 'A-2' })).toBe(false);
    expect(sameSnapshot(a, { ...a, ui: { s: 2 } })).toBe(false);
  });
});

describe('planRestore', () => {
  const full = snap({ y: 800, focus: 'EP-1-6', scrollers: { 'EPISODES-1#0': [1654, 0] } });
  const probe = (over: Partial<RestoreProbe> = {}, keys: string[] = []): RestoreProbe => ({ maxY: 3000, scrollers: { 'EPISODES-1#0': { maxL: 2000, maxT: 0 } }, exists: (k) => keys.includes(k), ...over });
  const none = { y: false, scrollers: new Set<string>(), focus: false };

  it('applies the page scroll and the rail at once when the content is there, and focuses after them', () => {
    const a = planRestore(full, none, probe({}, ['EP-1-6']), 0);
    expect(a.y).toBe(800);
    expect(a.scrollers).toEqual([['EPISODES-1#0', 1654, 0]]);
    expect(a.focus).toBe('EP-1-6');
    expect(a.done).toBe(true);
  });

  it('does not take a clamped offset from a half-loaded page: it waits', () => {
    const a = planRestore(full, none, probe({ maxY: 300, scrollers: { 'EPISODES-1#0': { maxL: 400, maxT: 0 } } }, ['EP-1-6']), 100);
    expect(a.y).toBeUndefined();
    expect(a.scrollers).toEqual([]);
    expect(a.focus).toBeUndefined(); // the offsets are not in yet
    expect(a.done).toBe(false);
  });

  it('focus stops waiting for the offsets after a while', () => {
    const a = planRestore(full, none, probe({ maxY: 300 }, ['EP-1-6']), 800);
    expect(a.focus).toBe('EP-1-6');
    expect(a.y).toBeUndefined();
  });

  it('a rail that is not mounted does not hold the restore up (it is applied when it mounts)', () => {
    const a = planRestore(full, none, probe({ scrollers: {} }, ['EP-1-6']), 0);
    expect(a.scrollers).toEqual([]);
    expect(a.done).toBe(true);
  });

  it('a missing focus target waits, then falls back to the nearest neighbour, then gives up', () => {
    const early = planRestore(full, { y: true, scrollers: new Set(['EPISODES-1#0']), focus: false }, probe({}, ['EP-1-4']), 300);
    expect(early.focus).toBeUndefined();
    expect(early.done).toBe(false);
    const mid = planRestore(full, { y: true, scrollers: new Set(['EPISODES-1#0']), focus: false }, probe({}, ['EP-1-4']), RESTORE_FALLBACK_MS);
    expect(mid.focus).toBe('EP-1-4');
    const gone = planRestore(full, { y: true, scrollers: new Set(['EPISODES-1#0']), focus: false }, probe({}, ['TITLE-play']), RESTORE_FINAL_MS);
    expect(gone.focus).toBeUndefined();
    expect(gone.done).toBe(true);
    expect(gone.focusMissed).toBe(true);
  });

  it('at the deadline applies clamped offsets rather than none', () => {
    const a = planRestore(full, none, probe({ maxY: 300 }), RESTORE_FINAL_MS);
    expect(a.y).toBe(300);
    expect(a.done).toBe(true);
  });

  it('a page left at the top with nothing remembered is done at once', () => {
    const a = planRestore(snap(), none, probe(), 0);
    expect(a.done).toBe(true);
    expect(a.y).toBeUndefined();
  });
});

describe('a place that has to outlive a film and a changed list', () => {
  it('is kept for at least the longest film', () => {
    let now = 0;
    const s = new PosStore(undefined, undefined, () => now);
    s.put('h:a', snap({ y: 900 }, 0));
    now = 4 * 3_600_000;
    expect(s.get('h:a')?.y).toBe(900);
    now = POS_TTL_MS + 1;
    expect(s.get('h:a')).toBeUndefined();
  });

  it('follows the title when the row changed', () => {
    const row = (...items: string[]) => items.map((item, i) => ({ key: `ROW-x-${i}`, item }));
    expect(followItem('ROW-x-1', 'b', row('a', 'b', 'c'))).toBe('ROW-x-1');
    expect(followItem('ROW-x-1', 'b', row('new', 'a', 'b'))).toBe('ROW-x-2');
    expect(followItem('ROW-x-1', 'b', row('a', 'c'))).toBe('ROW-x-1'); // gone: its old position
    expect(followItem('ROW-x-1', undefined, row('b', 'a'))).toBe('ROW-x-1');
    expect(followItem('ROW-x-1', 'b', row('b', 'b'))).toBe('ROW-x-1'); // shown twice: the remembered one
  });

  it('a different title under the same key is a different place', () => {
    expect(sameSnapshot(snap({ focus: 'ROW-x-1', item: 'a' }), snap({ focus: 'ROW-x-1', item: 'b' }))).toBe(false);
  });
});
