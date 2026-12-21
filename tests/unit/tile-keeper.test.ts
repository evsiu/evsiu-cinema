// Tiles that change on their own (shared/catalog/tile-scout.ts + server/src/catalog/tile-keeper.ts). Edison (12 Dec 2026): fully automatic,
// and right every time. So: nothing changes on one reading; a failed reading is unknown (never empty, never "gone"); a miss starts
// the count over; every change is logged and undoable; state survives a restart and a day is never counted twice.
import { describe, expect, it } from 'vitest';
import { BRANDS, brandById, shelfBrands } from '../../shared/catalog/brands';
import { advanceStreaks, confirmed, isKnownName, RETIRE_CONFIRM } from '../../shared/catalog/tile-scout';
import { TileKeeper } from '../../server/src/catalog/tile-keeper';
import type { ServiceId } from '../../shared/catalog/services';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 3);

describe('confirmation over time', () => {
  it('counts one reading per day; a miss starts over; unknown neither counts nor resets', () => {
    let s = advanceStreaks({}, ['x'], T0);
    s = advanceStreaks(s, ['x'], T0 + 3600_000); // same day: once
    expect(s.x!.n).toBe(1);
    s = advanceStreaks(s, ['x'], T0 + DAY);
    s = advanceStreaks(s, [], T0 + 2 * DAY, ['x']); // unknown
    expect(s.x!.n).toBe(2);
    s = advanceStreaks(s, [], T0 + 3 * DAY); // a finished reading without it: gone
    expect(s.x).toBeUndefined();
  });
  it('retiring needs 3 checks over 2 days', () => {
    const run = (n: number, gap: number) => ({ first: T0, last: T0 + (n - 1) * gap, n });
    expect(confirmed(run(3, DAY), RETIRE_CONFIRM)).toBe(true);
    expect(confirmed(run(2, DAY), RETIRE_CONFIRM)).toBe(false);
  });
});

describe('names the catalog knows (the owner check)', () => {
  it('TV arms, regional names and owners’ own studios are known; other houses are not', () => {
    for (const n of ['Lionsgate Television', 'Amazon MGM Studios', 'Netflix', 'Columbia Pictures Corporation', 'Toho Co., Ltd.', 'Warner Bros. Television Studios', '20th Television', 'Paramount+']) expect(isKnownName(n), n).toBe(true);
    for (const n of ['Fresh Harbor Pictures', 'Fox Entertainment']) expect(isKnownName(n), n).toBe(false);
  });
});

// ---------- the keeper end to end ----------

class Kv {
  rows = new Map<string, { value: string; at: number }>();
  kvAll(ns: string) {
    return [...this.rows.entries()].filter(([k]) => k.startsWith(`${ns}:`)).map(([k, v]) => ({ key: k.slice(ns.length + 1), ...v }));
  }
  kvPut(ns: string, key: string, value: string, at = 0) {
    this.rows.set(`${ns}:${key}`, { value, at });
  }
}

const ALL_SERVICES = new Set<ServiceId>(['netflix', 'max', 'disney', 'prime', 'appletv', 'hulu', 'paramount', 'peacock']);

function world() {
  const w = {
    now: T0,
    empty: new Set<string>(), // collection ids that come back with no titles
    failing: new Set<string>(), // collection ids whose read fails
    tmdbDown: false,
    audit: [] as string[],
  };
  const tmdb = {
    async raw(path: string) {
      if (w.tmdbDown) return null;
      if (path.startsWith('/company/')) return { parent_company: null };
      return null;
    },
  };
  const keeper = (kv: Kv) => new TileKeeper({
    store: kv,
    audit: { add: (e) => void w.audit.push(`${e.action}:${e.target}`) },
    tmdb: () => (w.tmdbDown ? { ...tmdb, raw: async () => { throw new Error('down'); } } : tmdb),
    now: () => w.now,
    rowCount: async (id) => {
      if (w.failing.has(id)) throw new Error('upstream');
      return w.empty.has(id) ? 0 : 40;
    },
    services: async () => ALL_SERVICES,
  });
  return { w, keeper };
}

const day = async (k: TileKeeper, w: { now: number }, n = 1) => {
  for (let i = 0; i < n; i++) {
    await k.check();
    w.now += DAY;
  }
};

describe('the tile keeper', () => {
  it('retires an empty studio only after 3 daily checks, never on failed reads, and brings it back on the first check with titles', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    w.empty.add('blue-sky');
    await day(k, w, 2);
    expect(k.retired()).toEqual([]);
    w.failing.add('blue-sky');
    w.empty.delete('blue-sky');
    await day(k, w, 3); // three failed reads: unknown, nothing changes
    expect(k.retired()).toEqual([]);
    w.failing.delete('blue-sky');
    w.empty.add('blue-sky');
    await day(k, w, 1);
    expect(k.retired()).toEqual(['bluesky']); // 2 empty + (unknowns kept the streak) + 1 empty = 3 over 2+ days
    expect(k.state().log[0]).toMatchObject({ action: 'retired', id: 'bluesky' });
    // the shelf / Disney+ page hides it
    w.empty.delete('blue-sky');
    await day(k, w, 1);
    expect(k.retired()).toEqual([]);
    expect(k.state().log[0]).toMatchObject({ action: 'back', id: 'bluesky' });
  });
  it('a studio with one row left keeps its tile; a whole outage retires nothing', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    w.empty.add('star-wars');
    w.empty.add('star-wars-tv');
    await day(k, w, 5);
    expect(k.retired()).not.toContain('starwars'); // Lucasfilm + Indiana Jones rows still have titles
    for (const b of BRANDS) for (const c of b.collections) w.failing.add(c);
    await day(k, w, 5);
    expect(k.retired()).toEqual([]);
  });
  it('undo keeps a retired tile while it is still empty; state survives a restart', async () => {
    const { w, keeper } = world();
    const kv = new Kv();
    let k = keeper(kv);
    w.empty.add('blue-sky');
    await day(k, w, 4);
    expect(k.retired()).toEqual(['bluesky']);
    expect(k.undo('bluesky')).toBe(true);
    expect(k.undo('nothing')).toBe(false);
    k = keeper(kv); // restart
    await day(k, w, 6);
    expect(k.retired()).toEqual([]);
  });
  it('two checks on the same day count once (a restart right after a check)', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    w.empty.add('blue-sky');
    for (let i = 0; i < 6; i++) {
      await k.check();
      w.now += 3 * 3600_000;
    }
    expect(k.retired()).toEqual([]);
  });
  it('tiles an older version had added on its own (live, 21 Dec 2026: JustWatch TV Free, fuboTV, MBS ...) are gone, from the log too', async () => {
    const { w, keeper } = world();
    const kv = new Kv();
    kv.kvPut('tiles', 'added', JSON.stringify([{ id: 'sv-2285', label: 'JustWatch TV Free', kind: 'service', tmdbId: 2285, logo: '/j.png', at: 1 }]));
    kv.kvPut('tiles', 'log', JSON.stringify([{ at: 1, action: 'added', id: 'sv-2285', label: 'JustWatch TV Free' }]));
    const k = keeper(kv);
    await day(k, w, 6);
    expect(k.state().log).toEqual([]);
    expect(brandById('sv-2285')).toBeUndefined();
    expect(shelfBrands().map((b) => b.id)).toEqual(['disney', 'netflix', 'max', 'appletv', 'prime', 'hulu', 'paramount', 'peacock', 'crunchyroll']);
  });
});
