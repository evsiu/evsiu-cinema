// Tiles that change on their own (shared/catalog/tile-scout.ts + server/src/catalog/tile-keeper.ts). Edison (12 Dec 2026): fully automatic,
// and right every time. So: nothing changes on one reading; a failed reading is unknown (never empty, never "gone"); a miss starts
// the count over; every change is logged and undoable; state survives a restart and a day is never counted twice.
import { afterEach, describe, expect, it } from 'vitest';
import { BRANDS, brandById, retiredTiles, setAddedTiles, shelfBrands } from '../../shared/catalog/brands';
import { ADD_CONFIRM, advanceStreaks, confirmed, isKnownName, maybeService, namedAfter, RETIRE_CONFIRM, serviceKey } from '../../shared/catalog/tile-scout';
import { collectionById } from '../../shared/catalog/collections';
import { TileKeeper } from '../../server/src/catalog/tile-keeper';
import { resolveProviders, type ServiceId } from '../../shared/catalog/services';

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

describe('one service, one key', () => {
  it('plans and Amazon’s prefix fold together; AMC+ is not AMC; stores and add-on channels are not services', () => {
    expect(serviceKey('Paramount Plus Premium')).toBe(serviceKey('Paramount+'));
    expect(serviceKey('Peacock Premium Plus')).toBe(serviceKey('Peacock'));
    expect(serviceKey('Amazon Prime Video')).toBe(serviceKey('Prime Video'));
    expect(serviceKey('AMC+')).not.toBe(serviceKey('AMC'));
    expect(namedAfter(serviceKey('HBO Max'), serviceKey('HBO'))).toBe(true);
    expect(namedAfter(serviceKey('Hulu'), serviceKey('HBO'))).toBe(false);
    for (const n of ['AMC+ Amazon Channel', 'Apple TV Store', 'Netflix Standard with Ads', 'Google Play Movies', 'Fandango At Home']) expect(maybeService(n), n).toBe(false);
  });
});

// ---------- the keeper end to end ----------

const SHELF = ['disney', 'netflix', 'max', 'appletv', 'prime', 'hulu', 'paramount', 'peacock', 'crunchyroll'];

class Kv {
  rows = new Map<string, { value: string; at: number }>();
  kvAll(ns: string) {
    return [...this.rows.entries()].filter(([k]) => k.startsWith(`${ns}:`)).map(([k, v]) => ({ key: k.slice(ns.length + 1), ...v }));
  }
  kvPut(ns: string, key: string, value: string, at = 0) {
    this.rows.set(`${ns}:${key}`, { value, at });
  }
}

/** a TMDB service as the keeper reads it: numbers are the live ones of 21 Dec 2026 unless a test changes them */
interface Svc { provider: number; name: string; network?: { id: number; name: string; country?: string; logo?: string | null }; titles: number; originals: number }
const LIVE: Svc[] = [
  { provider: 8, name: 'Netflix', network: { id: 213, name: 'Netflix' }, titles: 3739, originals: 549 },
  { provider: 9, name: 'Amazon Prime Video', network: { id: 1024, name: 'Prime Video' }, titles: 4987, originals: 108 },
  { provider: 350, name: 'Apple TV', network: { id: 2552, name: 'Apple TV' }, titles: 200, originals: 80 },
  { provider: 337, name: 'Disney Plus', network: { id: 2739, name: 'Disney+' }, titles: 1116, originals: 90 },
  { provider: 15, name: 'Hulu', network: { id: 453, name: 'Hulu', country: 'US' }, titles: 1249, originals: 59 },
  { provider: 1899, name: 'HBO Max', network: { id: 3186, name: 'HBO Max' }, titles: 2000, originals: 40 },
  { provider: 2303, name: 'Paramount Plus Premium', network: { id: 4330, name: 'Paramount+' }, titles: 846, originals: 25 },
  { provider: 386, name: 'Peacock Premium', network: { id: 3353, name: 'Peacock' }, titles: 889, originals: 33 },
  // everything that must never be a tile
  { provider: 2285, name: 'JustWatch TV Free', titles: 368, originals: 0 },
  { provider: 257, name: 'fuboTV', titles: 2505, originals: 0 },
  { provider: 2383, name: 'Philo', titles: 2851, originals: 0 },
  { provider: 526, name: 'AMC+', network: { id: 4661, name: 'AMC+' }, titles: 356, originals: 4 },
  { provider: 83, name: 'The CW', network: { id: 71, name: 'The CW', country: 'US' }, titles: 844, originals: 6 },
  { provider: 34, name: 'MGM Plus', network: { id: 6219, name: 'MGM+' }, titles: 688, originals: 12 },
  { provider: 79, name: 'NBC', network: { id: 2462, name: 'NBC', country: 'JP' }, titles: 988, originals: 19 },
  { provider: 506, name: 'TBS', network: { id: 160, name: 'TBS', country: 'JP' }, titles: 556, originals: 25 },
];
const BIGNEW: Svc = { provider: 5000, name: 'Streamly Premium', network: { id: 9000, name: 'Streamly' }, titles: 900, originals: 41 };

function world() {
  const w = {
    now: T0,
    empty: new Set<string>(), // collection ids that come back with no titles
    failing: new Set<string>(), // collection ids whose read fails
    tmdbDown: false,
    svcs: LIVE.map((x) => ({ ...x })) as Svc[],
    audit: [] as string[],
  };
  const tmdb = {
    async raw(path: string, q: Record<string, string | number | undefined> = {}) {
      if (w.tmdbDown) throw new Error('down');
      if (path.startsWith('/discover/')) {
        if (q.with_networks) return { total_results: w.svcs.find((x) => String(q.with_networks).split('|').includes(String(x.network?.id)))?.originals ?? 0 };
        const x = w.svcs.find((v) => String(q.with_watch_providers).split('|').includes(String(v.provider)));
        return { total_results: path.endsWith('movie') ? 0 : x?.titles ?? 0, results: x ? [{ id: x.provider }] : [] };
      }
      const t = /^\/tv\/(\d+)$/.exec(path);
      if (t) {
        const n = w.svcs.find((x) => x.provider === Number(t[1]))?.network;
        return { networks: n ? [{ id: n.id, name: n.name, origin_country: n.country ?? '', logo_path: n.logo === undefined ? '/n.png' : n.logo }] : [] };
      }
      return path.startsWith('/company/') ? { parent_company: null } : null;
    },
    async watchProviders() {
      if (w.tmdbDown) throw new Error('down');
      return w.svcs.map((x) => ({ id: x.provider, name: x.name }));
    },
  };
  const keeper = (kv: Kv) => new TileKeeper({
    store: kv,
    audit: { add: (e) => void w.audit.push(`${e.action}:${e.target}`) },
    tmdb: () => tmdb,
    region: 'US',
    now: () => w.now,
    rowCount: async (id) => {
      if (w.failing.has(id)) throw new Error('upstream');
      return w.empty.has(id) ? 0 : 40;
    },
    services: async () => new Map(Object.entries(resolveProviders([w.svcs.map((x) => ({ id: x.provider, name: x.name }))])) as [ServiceId, number[]][]),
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
  it('live numbers of 21 Dec 2026: nothing is added (no JustWatch, fuboTV, AMC+, foreign broadcasters) and nothing leaves', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    await day(k, w, 8);
    expect(k.state()).toMatchObject({ added: [], retired: [], log: [] });
    expect(shelfBrands().map((b) => b.id)).toEqual(SHELF);
  });
  it('a new big service gets a tile after 4 daily checks, under its own name and logo; its page is TMDB’s list for it', async () => {
    const { w, keeper } = world();
    const kv = new Kv();
    const k = keeper(kv);
    w.svcs.push(BIGNEW, { ...BIGNEW, provider: 5001, name: 'Streamly Standard' }); // two plans, one tile
    await day(k, w, 3);
    expect(k.added()).toEqual([]);
    await day(k, w, 3);
    expect(k.added()).toMatchObject([{ id: 'sv-5000', label: 'Streamly', logo: '/n.png' }]);
    expect(w.audit).toContain('tile.added:sv-5000');
    expect(shelfBrands().map((b) => b.id)).toEqual([...SHELF, 'sv-5000']);
    expect(shelfBrands({ kids: true }).map((b) => b.id)).not.toContain('sv-5000');
    expect(collectionById('sv-5000')?.source.providers).toEqual([5000]);
    keeper(kv); // restart
    expect(brandById('sv-5000')?.label).toBe('Streamly');
  });
  it('a day below the bar starts the count over; days TMDB is down do not', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    const s = { ...BIGNEW };
    w.svcs.push(s);
    await day(k, w, 3);
    s.originals = 19;
    await day(k, w, 1);
    s.originals = 41;
    await day(k, w, 3);
    expect(k.added()).toEqual([]);
    w.tmdbDown = true;
    await day(k, w, 2);
    w.tmdbDown = false;
    await day(k, w, 1);
    expect(k.added().map((t) => t.id)).toEqual(['sv-5000']);
  });
  it('a service that is no longer big leaves on its own, ours or an added one, and comes back when it is', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    const s = { ...BIGNEW };
    w.svcs.push(s);
    await day(k, w, 4);
    const pea = w.svcs.find((x) => x.name === 'Peacock Premium')!;
    s.originals = 3;
    pea.originals = 12; // under the bar to join, over the bar to stay
    await day(k, w, 4);
    expect(k.retired()).toEqual(['sv-5000']);
    pea.originals = 4;
    s.originals = 30;
    await day(k, w, 2);
    expect(k.retired()).toEqual([]); // back at once; Peacock not confirmed yet
    await day(k, w, 1);
    expect(k.retired()).toEqual(['peacock']);
    expect(k.state().log[0]).toMatchObject({ action: 'retired', id: 'peacock', why: 'only 4 recent originals' });
    const shelf = shelfBrands({ hidden: new Set(k.retired()) }).map((b) => b.id);
    expect(shelf).not.toContain('peacock');
    expect(shelf).not.toContain('universal'); // its studios are for search, never onto Home
    w.tmdbDown = true;
    await day(k, w, 3);
    expect(k.retired()).toEqual(['peacock']); // unknown keeps the answer
  });
  it('many services small at once is a broken reading, not many shutdowns', async () => {
    const { w, keeper } = world();
    const k = keeper(new Kv());
    for (const s of w.svcs) s.originals = 0;
    await day(k, w, 5);
    expect(k.retired()).toEqual([]);
    expect(retiredTiles({ rows: {}, services: null, originals: { hulu: 0 } }).retired).toEqual([]);
  });
  it('undo removes an added tile for good', async () => {
    const { w, keeper } = world();
    const kv = new Kv();
    w.svcs.push(BIGNEW);
    await day(keeper(kv), w, 4);
    expect(keeper(kv).undo('sv-5000')).toBe(true);
    const k = keeper(kv);
    await day(k, w, 6);
    expect(k.added()).toEqual([]);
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
    expect(shelfBrands().map((b) => b.id)).toEqual(SHELF);
  });
});
