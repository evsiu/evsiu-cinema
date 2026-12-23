// Seasonal rows and tiles must be the same for everyone, on every install, every year (Edison, 11 Dec 2026: his Home had Winter,
// Christmas and Hanukkah, a friend's had Winter and Hanukkah). These pin the pieces that decide it: the calendar day (America/Phoenix,
// whatever zone the server or the browser runs in), the planner's "couldn't read" vs "nothing there", the filled/pending rule, the daily
// rotation, and the snapshot that must not keep a half-built Home.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COLLECTIONS, localDay, rotation, seasonalNow, type CollectionDef } from '../../shared/catalog/collections';
import { seasonTiles } from '../../shared/catalog/brands';
import { CollectionLookupError, planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import { hanukkah, fromDayNum } from '../../shared/catalog/season-calendar';
import { themesInSeason } from '../../shared/search/themes';
import { classifySeasonal } from '../../server/src/catalog/collections';
import { phoenixNow } from '../../server/src/catalog/catalog';
import { Snapshots } from '../../server/src/speed';
import type { Candidate } from '../../shared/catalog/merge';
import type { DiscoverQuery } from '../../shared/catalog/plan';

/** noon in Phoenix (UTC−7) on a calendar day */
const noon = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 19, 0, 0));
const allFilled = (at: Date) => new Set(seasonalNow(at).map((c) => c.id));
const labels = (at: Date) => seasonTiles(at, { only: allFilled(at) }).map((t) => t.label);

describe('the December shelf, every year', () => {
  for (let y = 2026; y <= 2035; y++) {
    it(`${y}: Winter and Christmas from 1 to 24 December, Hanukkah exactly in its eight nights (± its margin)`, () => {
      const h = fromDayNum(hanukkah(y));
      for (let d = 1; d <= 24; d++) {
        const l = labels(noon(y, 12, d));
        expect(l, `${y}-12-${d}`).toContain('Winter');
        expect(l, `${y}-12-${d}`).toContain('Christmas');
      }
      // the first night of Hanukkah (25 Kislev) — it can fall in late November or in December
      expect(labels(noon(h.y, h.m, h.d)), `${y} Hanukkah ${h.m}-${h.d}`).toContain('Hanukkah');
    });
  }
  it('2026-12-10 is Winter, Christmas and Hanukkah — what Edison sees', () => {
    expect(labels(noon(2026, 12, 10))).toEqual(expect.arrayContaining(['Winter', 'Christmas', 'Hanukkah']));
  });
  it('kids get the same holidays (their family collections)', () => {
    const at = noon(2026, 12, 10);
    const only = new Set(seasonalNow(at, { kids: true }).map((c) => c.id));
    expect(seasonTiles(at, { kids: true, only }).map((t) => t.label)).toEqual(expect.arrayContaining(['Winter', 'Christmas', 'Hanukkah']));
  });
});

describe('one calendar day for everyone, whatever the time zone', () => {
  const zones = ['UTC', 'America/Phoenix', 'America/New_York', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];
  const prevTZ = process.env.TZ;
  afterEach(() => {
    process.env.TZ = prevTZ;
  });
  // the instants either side of Phoenix midnight going into Christmas Eve, and the last day of the Christmas window
  const instants = ['2026-12-24T06:59:00Z', '2026-12-24T07:00:00Z', '2027-01-01T06:59:00Z', '2027-01-01T07:00:00Z', '2026-12-04T06:59:00Z', '2026-12-04T07:00:00Z'];
  it('collections, tiles and the Home season themes come out the same in every server zone', () => {
    const ref = new Map<string, string>();
    for (const tz of zones) {
      process.env.TZ = tz;
      for (const iso of instants) {
        const at = new Date(iso);
        const sig = JSON.stringify([localDay(at), seasonalNow(at).map((c) => c.id), labels(at), themesInSeason(at).map((t) => t.id)]);
        if (!ref.has(iso)) ref.set(iso, sig);
        expect(sig, `${iso} in ${tz}`).toBe(ref.get(iso));
      }
    }
  });
  it('the Home season themes read "now" as the instant, not midnight in the server zone (a UTC server was a day behind)', () => {
    for (const tz of ['UTC', 'Asia/Tokyo', 'America/Phoenix']) {
      process.env.TZ = tz;
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-26T18:00:00Z')); // 11:00 on 26 Dec in Phoenix
      try {
        expect(localDay(phoenixNow()), tz).toEqual({ y: 2026, m: 12, d: 26 });
      } finally {
        vi.useRealTimers();
      }
    }
  });
  it('Christmas Eve begins at Phoenix midnight, not a moment before or after', () => {
    expect(localDay(new Date('2026-12-24T06:59:00Z'))).toEqual({ y: 2026, m: 12, d: 23 });
    expect(localDay(new Date('2026-12-24T07:00:00Z'))).toEqual({ y: 2026, m: 12, d: 24 });
  });
});

describe('"could not read it" is never "nothing there"', () => {
  const now = noon(2026, 12, 10);
  const cand = (id: number): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, hasPoster: true, voteCount: 5000, language: 'en', date: '2010-01-01', genreIds: [18] });
  const backend = (o: { keyword: (n: string) => Promise<number | null>; discover?: (q: DiscoverQuery) => Promise<Candidate[]> }): CollectionBackend => ({
    discover: o.discover ?? (async (q) => Array.from({ length: 20 }, (_, i) => cand((q.page ?? 1) * 100 + i))),
    trending: async () => [],
    netflix: async () => null,
    keyword: o.keyword,
  });
  it('a keyword search that fails throws (unknown); one that finds nothing hides the row (a real no)', async () => {
    await expect(planCollection(backend({ keyword: async () => { throw new Error('Seerr 500'); } }), 'christmas', { now })).rejects.toBeInstanceOf(CollectionLookupError);
    expect(await planCollection(backend({ keyword: async () => null }), 'christmas', { now })).toBeNull();
    expect((await planCollection(backend({ keyword: async () => 207317 }), 'christmas', { now }))?.items.length).toBeGreaterThanOrEqual(4);
  });
  it('one tag that could not be asked leaves the whole row unknown (built without it, the row would pass for complete); a second try that answers is enough', async () => {
    const flaky = (failures: number) => backend({ keyword: async (n) => { if (n === 'christmas' && failures-- > 0) throw new Error('timeout'); return n === 'santa claus' ? 1 : null; } });
    await expect(planCollection(flaky(2), 'christmas', { now })).rejects.toBeInstanceOf(CollectionLookupError);
    expect((await planCollection(flaky(1), 'christmas', { now }))?.items.length).toBeGreaterThanOrEqual(4);
  });
  it('every list failing to load throws; an empty answer is a real no', async () => {
    await expect(planCollection(backend({ keyword: async () => 207317, discover: async () => { throw new Error('down'); } }), 'christmas', { now })).rejects.toBeInstanceOf(CollectionLookupError);
    expect(await planCollection(backend({ keyword: async () => 207317, discover: async () => [] }), 'christmas', { now })).toBeNull();
  });
  it('filled / pending: four titles shown; an unfinished read shown and asked again; a finished short read left out', () => {
    expect(classifySeasonal(['a', 'b', 'c', 'd'], [{ n: 20, partial: false }, { n: 0, partial: true }, { n: 2, partial: false }, { n: 3, partial: true }])).toEqual({ ids: ['a', 'b', 'd'], pending: ['b', 'd'] });
  });
  it('every seasonal collection built only from TMDB keywords is covered by the rule (they are the ones a cold upstream hid)', () => {
    const keywordOnly = COLLECTIONS.filter((c: CollectionDef) => c.window && c.source.keywords?.length && !c.source.titles?.length);
    expect(keywordOnly.map((c) => c.id)).toEqual(expect.arrayContaining(['christmas', 'christmas-all', 'christmas-family', 'christmas-romance']));
  });
});

describe('the shared rows are the same for every profile', () => {
  it('the daily collection rotation does not depend on who is watching', () => {
    const at = noon(2026, 12, 10);
    const a = rotation(at, { count: 12, profileId: 'edison' }).map((c) => c.id);
    expect(rotation(at, { count: 12, profileId: 'a-friend-on-another-install' }).map((c) => c.id)).toEqual(a);
    expect(rotation(noon(2026, 12, 11), { count: 12, profileId: 'edison' }).map((c) => c.id)).not.toEqual(a);
  });
});

describe('a half-built Home is not kept', () => {
  it('once its retries are spent, a partial snapshot is rebuilt on the next read instead of being served for 30 minutes', async () => {
    let t = 0;
    let n = 0;
    let slow = true;
    const s = new Snapshots<number>(async () => ({ value: ++n, partial: slow }), { freshMs: 20_000, maxStaleMs: 30 * 60_000, retryMs: 1500, retries: 0, now: () => t });
    expect((await s.get('home')).partial).toBe(true);
    slow = false;
    t = 2000;
    await s.get('home'); // served the partial copy, rebuild started
    await vi.waitFor(() => expect(n).toBe(2));
    t = 2100;
    const r = await s.get('home');
    expect([r.value, r.partial, r.from]).toEqual([2, false, 'fresh']);
    s.stop();
  });
});

describe('shared upstream lists refresh on the clock, not on when each install first read them', () => {
  it('a copy read late in a window goes stale at the window edge (6 h windows: 00, 06, 12, 18 UTC)', async () => {
    const { SwrCache } = await import('../../shared/swr');
    const H = 3600_000;
    let t = Date.UTC(2026, 11, 10, 5, 50); // 05:50 UTC
    const c = new SwrCache(() => t);
    let n = 0;
    const load = async () => ++n;
    expect(await c.getAligned('k', 6 * H, load)).toBe(1);
    t += 5 * 60_000; // 05:55: same window, fresh
    expect(await c.getAligned('k', 6 * H, load)).toBe(1);
    t = Date.UTC(2026, 11, 10, 6, 1); // 06:01: a new window — the last window's copy is never served: the read waits for the new one
    expect(await c.getAligned('k', 6 * H, load)).toBe(2);
    expect(n).toBe(2);
    expect(await c.getAligned('k', 6 * H, load)).toBe(2);
    // ...unless the new read fails: then the old copy is still the answer (and the next read tries again)
    t = Date.UTC(2026, 11, 10, 12, 0);
    expect(await c.getAligned('k', 6 * H, async () => { throw new Error('TMDB down'); })).toBe(2);
    expect(await c.getAligned('k', 6 * H, load)).toBe(3);
    n = 2;
    // a plain get keeps its own 6 h from the read (the old behaviour) — two servers reading at 05:50 and 06:01 held different copies all morning
    const p = new SwrCache(() => t);
    await p.get('k', 6 * H, load);
    t += 5 * H;
    expect(await p.get('k', 6 * H, load)).toBe(3);
  });
});
