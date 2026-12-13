// Tiles that change on their own (shared/catalog/tile-scout.ts + server/src/catalog/tile-keeper.ts). Edison (12 Dec 2026): fully automatic,
// and right every time. So: nothing changes on one reading; a failed reading is unknown (never empty, never "gone"); a miss starts a new
// tile's count over; every change is logged and undoable; state survives a restart and a day is never counted twice.
import { afterEach, describe, expect, it } from 'vitest';
import { BRANDS, brandById, setAddedTiles, shelfBrands } from '../../shared/catalog/brands';
import { collectionById } from '../../shared/catalog/collections';
import { planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import type { DiscoverQuery } from '../../shared/catalog/plan';
import type { Candidate } from '../../shared/catalog/merge';
import { ADD_CONFIRM, advanceStreaks, confirmed, isKnownName, RETIRE_CONFIRM, scoutTiles, type AddedTile } from '../../shared/catalog/tile-scout';
import { TileKeeper } from '../../server/src/catalog/tile-keeper';
import type { ServiceId } from '../../shared/catalog/services';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 3);

afterEach(() => setAddedTiles([]));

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
  it('adding needs 4 checks over 3 days; retiring 3 checks over 2 days', () => {
    const run = (n: number, gap: number) => ({ first: T0, last: T0 + (n - 1) * gap, n });
    expect(confirmed(run(4, DAY), ADD_CONFIRM)).toBe(true);
    expect(confirmed(run(3, DAY), ADD_CONFIRM)).toBe(false);
    expect(confirmed(run(4, 0.85 * DAY), ADD_CONFIRM)).toBe(false); // four quick checks are not three days
    expect(confirmed(run(3, DAY), RETIRE_CONFIRM)).toBe(true);
    expect(confirmed(run(2, DAY), RETIRE_CONFIRM)).toBe(false);
  });
});

describe('what counts as a new tile', () => {
  const base = { knownCompanyIds: new Set<number>(), knownNetworkIds: new Set<number>(), added: [], dismissed: new Set<string>(), networks: [], providers: [] };
  it('a house the catalog knows by name is never new (TV arms, regional names, owners’ own studios)', () => {
    for (const n of ['Lionsgate Television', 'Amazon MGM Studios', 'Netflix', 'Columbia Pictures Corporation', 'Toho Co., Ltd.', 'Warner Bros. Television Studios', '20th Television', 'Paramount+']) expect(isKnownName(n), n).toBe(true);
    for (const n of ['Fresh Harbor Pictures', 'Fox Entertainment']) expect(isKnownName(n), n).toBe(false);
  });
  it('needs size, a logo, and no match by id or name; channels, ad tiers and stores are not services', () => {
    const got = scoutTiles({
      ...base,
      companies: [
        { id: 1, name: 'Fresh Harbor Pictures', logo: '/f.png', count: 30 },
        { id: 2, name: 'Tiny Films', logo: '/t.png', count: 3 },
        { id: 3, name: 'No Logo Studios', logo: null, count: 40 },
        { id: 4, name: 'Lionsgate Television', logo: '/l.png', count: 50 },
        { id: 5, name: 'Known By Id', logo: '/k.png', count: 50 },
      ],
      knownCompanyIds: new Set([5]),
      providers: [
        { id: 10, name: 'Streamly', logo: '/s.png', priority: 6, titles: 2400 },
        { id: 11, name: 'Streamly Amazon Channel', logo: '/s.png', priority: 8, titles: 2400 },
        { id: 12, name: 'Netflix Standard with Ads', logo: '/n.png', priority: 2, titles: 9000 },
        { id: 13, name: 'Google Play Movies', logo: '/g.png', priority: 3, titles: 9000 },
        { id: 14, name: 'Small Stream', logo: '/x.png', priority: 40, titles: 2400 },
      ],
    });
    expect(got.map((g) => g.id)).toEqual(['sv-10', 'co-1']);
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
    freshOn: 30, // popular titles the new studio is on
    audit: [] as string[],
  };
  const tmdb = {
    async raw(path: string, q: Record<string, string | number | undefined> = {}) {
      if (w.tmdbDown) return null;
      const d = /^\/discover\/(movie|tv)$/.exec(path);
      if (d) return { total_results: 100, results: Array.from({ length: 20 }, (_, i) => ({ id: (d[1] === 'tv' ? 100_000 : 0) + Number(q.page ?? 1) * 100 + i })) };
      const t = /^\/(movie|tv)\/(\d+)$/.exec(path);
      if (t) {
        const id = Number(t[2]);
        return { production_companies: id % 100 < Math.ceil(w.freshOn / 16) ? [{ id: 4242, name: 'Fresh Harbor Pictures', logo_path: '/fh.png' }] : [{ id: 174, name: 'Warner Bros. Pictures', logo_path: '/wb.png' }] };
      }
      if (path.startsWith('/company/')) return { parent_company: null };
      return null;
    },
    async watchProviders() {
      return [{ id: 8, name: 'Netflix', displayPriority: 1 }];
    },
  };
  const keeper = (kv: Kv) => new TileKeeper({
    store: kv,
    audit: { add: (e) => void w.audit.push(`${e.action}:${e.target}`) },
    tmdb: () => (w.tmdbDown ? { ...tmdb, raw: async () => { throw new Error('down'); } } : tmdb),
    region: 'US',
    now: () => w.now,
    rowCount: async (id) => {
      if (w.failing.has(id)) throw new Error('upstream');
      return w.empty.has(id) ? 0 : 40;
    },
    services: async () => ALL_SERVICES,
    companyId: async () => null,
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
  it('adds a new studio after 4 daily checks over 3 days, logs it, and serves its page', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    await day(k, w, 3);
    expect(k.added()).toEqual([]);
    await day(k, w, 1);
    expect(k.added().map((t) => t.id)).toEqual(['co-4242']);
    expect(w.audit).toContain('tile.added:co-4242');
    expect(brandById('co-4242')?.label).toBe('Fresh Harbor Pictures');
    expect(shelfBrands().map((b) => b.id)).toContain('co-4242');
    expect(collectionById('co-4242')?.source.companies).toEqual(['#4242']);
  });
  it('a day below the bar starts the count over; a day TMDB is down does not', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    await day(k, w, 3);
    w.freshOn = 0;
    await day(k, w, 1);
    w.freshOn = 30;
    await day(k, w, 3);
    expect(k.added()).toEqual([]);
    w.tmdbDown = true;
    await day(k, w, 2);
    w.tmdbDown = false;
    await day(k, w, 1);
    expect(k.added().map((t) => t.id)).toEqual(['co-4242']);
  });
  it('undo removes an added tile for good, and keeps a retired one; state survives a restart', async () => {
    const { w, keeper } = world();
    const kv = new Kv();
    let k = keeper(kv);
    w.empty.add('blue-sky');
    await day(k, w, 4);
    expect(k.added().map((t) => t.id)).toEqual(['co-4242']);
    expect(k.retired()).toEqual(['bluesky']);
    expect(k.undo('co-4242')).toBe(true);
    expect(k.undo('bluesky')).toBe(true);
    expect(k.undo('nothing')).toBe(false);
    k = keeper(kv); // restart
    expect(k.added()).toEqual([]);
    expect(k.retired()).toEqual([]);
    await day(k, w, 6);
    expect(k.added()).toEqual([]); // never re-added
    expect(k.retired()).toEqual([]); // kept by hand while still empty
  });
  it('two checks on the same day count once (a restart right after a check)', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    for (let i = 0; i < 6; i++) {
      await k.check();
      w.now += 3 * 3600_000;
    }
    expect(k.added()).toEqual([]);
  });
});

describe('an added tile', () => {
  it('stands on the shelf by itself with the house look; its page is TMDB’s list for that company, network or service', async () => {
    const t: AddedTile[] = [
      { id: 'co-4242', label: 'Fresh Harbor Pictures', kind: 'studio', tmdbId: 4242, logo: '/fh.png', at: 1 },
      { id: 'nw-77', label: 'Channel 77', kind: 'network', tmdbId: 77, at: 1 },
      { id: 'sv-555', label: 'Streamly', kind: 'service', tmdbId: 555, at: 1 },
      { id: 'disney', label: 'not a real add', kind: 'studio', tmdbId: 1, at: 1 }, // never replaces a registry tile
    ];
    setAddedTiles(t);
    expect(shelfBrands().map((b) => b.id)).toEqual(expect.arrayContaining(['co-4242', 'nw-77', 'sv-555']));
    expect(brandById('disney')?.label).toBe('Disney+');
    expect(shelfBrands({ kids: true }).map((b) => b.id)).not.toContain('co-4242'); // Kids: only houses marked for kids
    const asked: DiscoverQuery[] = [];
    const cand = (kind: 'movie' | 'tv', id: number): Candidate => ({ key: `${kind}:${id}`, kind, tmdbId: id, title: `T${id}`, hasPoster: true, voteCount: 50, language: 'en', date: '2020-01-01', genreIds: [18] });
    const b: CollectionBackend = { discover: async (q) => (asked.push(q), Array.from({ length: 20 }, (_, i) => cand(q.kind, i + 1))), trending: async () => [], netflix: async () => null, orCompanies: () => true } as CollectionBackend;
    const now = new Date('2026-12-12T12:00:00Z');
    expect(await planCollection(b, 'co-4242', { now })).not.toBeNull();
    expect(asked.filter((q) => q.voteCountGte !== 0).every((q) => q.companies?.[0] === 4242)).toBe(true);
    asked.length = 0;
    expect(await planCollection(b, 'nw-77', { now })).not.toBeNull();
    expect(asked.every((q) => q.kind === 'tv' && q.network === 77)).toBe(true);
    asked.length = 0;
    expect(await planCollection(b, 'sv-555', { now })).not.toBeNull();
    expect(asked.every((q) => q.providers?.[0] === 555)).toBe(true);
  });
});
