// Shared rows are the same for everyone at the same moment (Edison, 11 Dec 2026). The pure parts of that promise, edge by edge:
// the server's time zone (Phoenix has no DST; New York, London, Sydney, Kiritimati UTC+14, Pago Pago UTC-11), midnight and DST
// edges, clock windows (a list read at 10:59:59 is 10:00's list), personal rows never thinning shared ones on the device, the hero
// never picked by what one server holds, Netflix's new week, and TMDB params that carry nothing an install configures.
import { afterEach, describe, expect, it } from 'vitest';
import { planHome, planService, type CatalogBackend, type DiscoverQuery } from '../../shared/catalog/plan';
import type { Candidate } from '../../shared/catalog/merge';
import { expectedNetflixWeek, nextNetflixRefresh } from '../../shared/catalog/netflix';
import { balanceRows, isSharedRow, organizeRows, groupFranchises, pickHero } from '../../shared/rows';
import { SwrCache } from '../../shared/swr';
import { Snapshots } from '../../server/src/speed';
import { tmdbCatalogParams } from '../../server/src/catalog/merged';
import type { Row, TitleSummary } from '../../shared/types';

const H = 3600_000;
const ZONES = ['America/Phoenix', 'America/New_York', 'Europe/London', 'Australia/Sydney', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata', 'UTC'];
const origTz = process.env.TZ;
afterEach(() => {
  if (origTz === undefined) delete process.env.TZ;
  else process.env.TZ = origTz;
});

/** a backend whose lists depend only on the query (as TMDB's do at one moment) */
class Backend implements CatalogBackend {
  calls: DiscoverQuery[] = [];
  async discover(q: DiscoverQuery): Promise<Candidate[]> {
    this.calls.push(q);
    const seed = JSON.stringify({ ...q, page: q.page ?? 1 }).split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
    return Array.from({ length: 20 }, (_, i) => {
      const id = (seed + i * 97) % 5000;
      return { key: `${q.kind}:${id}`, kind: q.kind, tmdbId: id, title: `${q.kind} ${id}`, hasPoster: true, voteCount: 400 + i, popularity: 100 - i, language: i % 6 === 0 ? 'ko' : 'en', genreIds: q.genres ? q.genres.split('|').map(Number) : [18], date: q.dateGte ?? '2024-05-01' };
    });
  }
  async trending(): Promise<Candidate[]> {
    return Array.from({ length: 40 }, (_, i) => ({ key: `${i % 2 ? 'tv' : 'movie'}:${9000 + i}`, kind: i % 2 ? ('tv' as const) : ('movie' as const), tmdbId: 9000 + i, title: `trend ${i}`, hasPoster: true, voteCount: 900, popularity: 300 - i, language: 'en', genreIds: [28], date: '2026-11-20' }));
  }
  async netflix() {
    return null;
  }
}
const PROVIDERS = { netflix: [8], max: [1899], hulu: [15], disney: [337] };
const plan = async (now: Date, o: { kids?: boolean; kind?: 'movie' | 'tv' } = {}) => {
  const b = new Backend();
  const rows = await planHome(b, PROVIDERS, { now, ...o });
  return { rows: rows.map((r) => ({ id: r.id, items: r.items.map((m) => m.key) })), queries: b.calls.map((q) => JSON.stringify(q)).sort() };
};

describe('the planner gives the same rows in every server time zone', () => {
  // ordinary moments, UTC midnight, Phoenix midnight (07:00 UTC), New Year in Kiritimati (10:00 UTC on 31 Dec), US DST start / end
  const MOMENTS = ['2026-12-11T21:50:00Z', '2026-12-12T00:00:00Z', '2026-12-11T23:59:59Z', '2026-12-12T07:00:00Z', '2026-12-31T10:00:00Z', '2027-01-01T00:00:00Z', '2027-03-14T09:59:59Z', '2027-03-14T10:00:00Z', '2026-11-01T08:30:00Z', '2027-02-28T23:30:00Z'];
  for (const m of MOMENTS) {
    it(`${m}: ${ZONES.length} zones, one answer (Home, Movies, kids)`, async () => {
      const at = new Date(m);
      const answers: string[] = [];
      for (const tz of ZONES) {
        process.env.TZ = tz;
        const all = await Promise.all([plan(at), plan(at, { kind: 'movie' }), plan(at, { kids: true }), planService(new Backend(), PROVIDERS, 'max', { now: at }).then((r) => r.map((x) => x.items.map((i) => i.key)))]);
        answers.push(JSON.stringify(all));
      }
      expect(new Set(answers).size).toBe(1);
    });
  }
  it('the date in every query is the UTC date (the same on every server), and it changes exactly at UTC midnight', async () => {
    process.env.TZ = 'Pacific/Kiritimati';
    const before = await plan(new Date('2026-12-11T23:59:59Z'));
    const after = await plan(new Date('2026-12-12T00:00:00Z'));
    // "New" runs up to today; Coming Soon starts tomorrow
    expect(before.queries.join()).toContain('"dateLte":"2026-12-11"');
    expect(before.queries.join()).not.toContain('"dateLte":"2026-12-12"');
    expect(after.queries.join()).toContain('"dateLte":"2026-12-12"');
    expect(after.queries.join()).toContain('"dateGte":"2026-12-13"');
  });
});

describe('clock windows: every install reads a shared list in the same window', () => {
  it('a list read in the last second of a window belongs to that window (stamped when the read STARTED)', async () => {
    let t = Date.UTC(2026, 11, 11, 10, 59, 59, 500);
    const c = new SwrCache(() => t);
    let n = 0;
    const slow = async () => {
      n++;
      t += 1000; // the answer lands at 11:00:00.5
      return n;
    };
    expect(await c.getAligned('k', H, slow)).toBe(1);
    // 11:00:00.5: a new window — 10:00's copy is not served
    expect(await c.getAligned('k', H, async () => ++n)).toBe(2);
  });
  it('two servers that first read at 10:05 and 10:55 both read again at 11:00, and agree all hour', async () => {
    let t = Date.UTC(2026, 11, 11, 10, 5);
    let upstream = 'list@10';
    const a = new SwrCache(() => t);
    const b = new SwrCache(() => t);
    expect(await a.getAligned('trending', H, async () => upstream)).toBe('list@10');
    t = Date.UTC(2026, 11, 11, 10, 55);
    expect(await b.getAligned('trending', H, async () => upstream)).toBe('list@10');
    upstream = 'list@11';
    t = Date.UTC(2026, 11, 11, 11, 0, 1);
    expect(await a.getAligned('trending', H, async () => upstream)).toBe('list@11');
    t = Date.UTC(2026, 11, 11, 11, 58);
    expect(await b.getAligned('trending', H, async () => upstream)).toBe('list@11');
  });
  it('a page snapshot built in an earlier window is rebuilt before it is served (failed rebuild: the old page, never nothing)', async () => {
    let t = Date.UTC(2026, 11, 11, 10, 59, 50);
    let n = 0;
    let fail = false;
    const s = new Snapshots<number>(async () => {
      if (fail) throw new Error('down');
      return { value: ++n };
    }, { freshMs: 120_000, maxStaleMs: 30 * 60_000, windowMs: H, now: () => t });
    expect((await s.get('home|all')).value).toBe(1);
    t += 5_000; // 10:59:55, fresh
    expect((await s.get('home|all')).value).toBe(1);
    t = Date.UTC(2026, 11, 11, 11, 0, 1); // fresh by age (11 s), but last window's: rebuilt now
    const r = await s.get('home|all');
    expect(r).toMatchObject({ value: 2, from: 'built' });
    t = Date.UTC(2026, 11, 11, 12, 0, 1);
    fail = true;
    expect((await s.get('home|all')).value).toBe(2);
  });
});

const title = (id: string, extra: Partial<TitleSummary> = {}): TitleSummary => ({
  id, kind: 'movie', title: id, year: 2026, genres: ['Drama'], overview: 'A story long enough to be a real overview for the hero slot.', poster: { kind: 'proc', seed: id, label: id, variant: 'poster' }, backdrop: { kind: 'url', url: `https://x/${id}.jpg` }, availability: { state: 'ondemand' }, popularity: 10, released: '2026-11-01', ...extra,
} as TitleSummary);
const row = (id: string, ids: string[]): Row => ({ id, title: id, layout: 'poster', items: ids.map((x) => ({ title: title(x) })) });

describe('personal rows never change a shared row on the device', () => {
  const shared = [row('trending', ['a', 'b', 'c', 'd', 'e', 'f']), row('cat-comedy', ['a', 'b', 'g', 'h', 'i', 'j']), row('cat-drama', ['a', 'b', 'k', 'l', 'm', 'n'])];
  const view = (rows: Row[]) => groupFranchises(organizeRows(balanceRows(rows))).filter((r) => isSharedRow(r.id)).map((r) => `${r.id}:${r.items.map((i) => i.title.id).join('')}`);
  it('Continue Watching, Ready to play, My List and Because you watched holding the same titles leave the shared rows as they are', () => {
    const alone = view(shared);
    const withPersonal = view([row('upnext', ['a', 'b', 'g', 'k']), row('ready', ['a', 'b', 'h', 'l', 'z']), ...shared, row('byw-1', ['a', 'g']), row('mylist', ['a', 'b', 'c']), row('picked-for-you', ['k', 'l']), row('preparing', ['a'])]);
    expect(withPersonal).toEqual(alone);
  });
  it('which rows are personal', () => {
    for (const id of ['upnext', 'continue', 'recent', 'mylist', 'requested', 'preparing', 'byw-123', 'because-1', 'picked-for-you', 'ready', 'leaving']) expect(isSharedRow(id), id).toBe(false);
    for (const id of ['top10-all', 'trending', 'new', 'coming-soon', 'cat-comedy', 'svc-netflix', 'netflix-top10-movie', 'season-christmas', 'col-christmas', 'g-movies']) expect(isSharedRow(id), id).toBe(true);
  });
});

describe('the shared hero is not picked by what one server holds', () => {
  const pool = Array.from({ length: 14 }, (_, i) => title(`t${i}`, { popularity: 50 - i, score: 7 }));
  const NOW = Date.UTC(2026, 11, 11, 12);
  it('a title on this server, or one whose logo this server has cached, does not move the shared hero', () => {
    const plain = pickHero(pool, 5, NOW, { shared: true }).map((t) => t.id);
    const decorated = pool.map((t, i) => (i % 3 === 0 ? { ...t, availability: { state: 'ready' as const }, jellyfinId: `jf${i}` } : i % 4 === 0 ? { ...t, logo: { kind: 'url' as const, url: 'https://x/logo.png' } } : t));
    expect(pickHero(decorated as TitleSummary[], 5, NOW, { shared: true }).map((t) => t.id)).toEqual(plain);
    // (a non-shared pick may still prefer what is ready to play)
    expect(pickHero(decorated as TitleSummary[], 5, NOW).map((t) => t.id)).not.toEqual(plain);
  });
});

describe('Netflix: every server moves to the new week together', () => {
  it('the expected week is the Sunday before the latest Tuesday 18:00 UTC', () => {
    expect(expectedNetflixWeek(new Date('2026-12-08T17:59:59Z'))).toBe('2026-11-29'); // before Tuesday's publication
    expect(expectedNetflixWeek(new Date('2026-12-08T18:00:00Z'))).toBe('2026-12-06');
    expect(expectedNetflixWeek(new Date('2026-12-11T21:50:00Z'))).toBe('2026-12-06');
    expect(expectedNetflixWeek(new Date('2026-12-15T18:00:01Z'))).toBe('2026-12-13');
    expect(expectedNetflixWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-12-27');
    for (const tz of ZONES) {
      process.env.TZ = tz;
      expect(expectedNetflixWeek(new Date('2026-12-08T18:00:00Z')), tz).toBe('2026-12-06');
      expect(nextNetflixRefresh(new Date('2026-12-08T18:00:00Z')).toISOString(), tz).toBe('2026-12-15T18:00:00.000Z');
    }
  });
});

describe('the lists are read with nothing an install configures', () => {
  it('TMDB discover params name only the query (no Seerr region / language / locale)', () => {
    const p = tmdbCatalogParams({ kind: 'movie', providers: [8, 9], sortBy: 'popularity.desc', region: 'US', voteCountGte: 200, genres: '28', dateGte: '2026-11-01', dateLte: '2026-12-11', certLte: 'PG', page: 2 });
    expect(p).toEqual({ sort_by: 'popularity.desc', with_watch_providers: '8|9', watch_region: 'US', with_genres: '28', 'vote_count.gte': 200, 'primary_release_date.gte': '2026-11-01', 'primary_release_date.lte': '2026-12-11', 'certification.lte': 'PG', certification_country: 'US' });
    expect(Object.keys(tmdbCatalogParams({ kind: 'tv', sortBy: 'vote_count.desc', region: 'US', keywords: '1|2', language: 'ko', network: 213 }))).toEqual(['sort_by', 'with_keywords', 'with_original_language', 'with_networks']);
  });
});

describe('a failed upstream list makes the page partial, never a different answer', () => {
  it('trending down, a discover list down, Netflix down: partial each time', async () => {
    for (const breakIt of ['trending', 'discover', 'netflix'] as const) {
      const b = new Backend();
      if (breakIt === 'trending') b.trending = async () => { throw new Error('down'); };
      if (breakIt === 'discover') {
        const orig = b.discover.bind(b);
        b.discover = async (q) => (q.genres === '35' ? Promise.reject(new Error('down')) : orig(q));
      }
      if (breakIt === 'netflix') b.netflix = async () => { throw new Error('down'); };
      let partial = 0;
      await planHome(b, PROVIDERS, { now: new Date('2026-12-11T12:00:00Z'), onPartial: () => partial++ });
      expect(partial, breakIt).toBe(1);
    }
    let partial = 0;
    await planHome(new Backend(), PROVIDERS, { now: new Date('2026-12-11T12:00:00Z'), onPartial: () => partial++ });
    expect(partial).toBe(0);
  });
});

describe('Home row order (Edison 12 Dec 2026: personal rows up)', () => {
  const r = (id: string): Row => ({ id, title: id, layout: 'poster', items: [] });
  it('personal rows sit together under the charts; holidays, new, genres, services follow; Coming Soon and Leaving Soon last', () => {
    // the order the server used to send (Ready / Picked / seasons after Trending, personal rows appended at the end)
    const sent = ['upnext', 'top10-all', 'trending', 'ready', 'picked-for-you', 'season-hanukkah', 'season-christmas', 'new', 'coming-soon', 'cat-action', 'cat-comedy', 'anime-action', 'svc-netflix', 'svc-max', 'byw-103540', 'mylist', 'preparing', 'leaving-soon'].map(r);
    expect(organizeRows(sent).map((x) => x.id)).toEqual([
      'upnext', 'top10-all', 'trending', 'ready', 'picked-for-you', 'byw-103540', 'mylist', 'preparing', 'season-hanukkah', 'season-christmas', 'new',
      'cat-action', 'cat-comedy', 'anime-action', 'svc-netflix', 'svc-max', 'coming-soon', 'leaving-soon',
    ]);
  });
  it('is idempotent and keeps an unknown row with the genres, in the order it came', () => {
    const once = organizeRows(['cat-drama', 'col-x', 'trending', 'upnext', 'cat-crime'].map(r));
    expect(once.map((x) => x.id)).toEqual(['upnext', 'trending', 'cat-drama', 'cat-crime', 'col-x']);
    expect(organizeRows(once).map((x) => x.id)).toEqual(once.map((x) => x.id));
  });
});
