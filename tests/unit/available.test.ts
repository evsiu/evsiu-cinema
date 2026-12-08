// Round 19: streaming surfaces list titles that are on the NAS or findable on an indexer (not only what is on the NAS);
// are not "on the NAS".
import { describe, expect, it } from 'vitest';
import { onlyAvailable } from '../../server/src/catalog/catalog';
import { Findable, releaseMatches, searchName } from '../../server/src/catalog/findable';
import { ArrTruth } from '../../server/src/arr/arrtruth';
import type { TitleSummary } from '../../shared/types';

const t = (state: string) => ({ availability: { state } }) as unknown as TitleSummary;

describe('findable: on the NAS or on an indexer', () => {
  const title = (id: string, state: string, name = 'Dune', year = 2021, kind: 'movie' | 'show' = 'movie') => ({ id, kind, title: name, year, tmdbId: Number(id.replace(/\D/g, '')) || 1, availability: { state } }) as unknown as TitleSummary;
  const prowlarr = (hits: Record<string, string[]>) =>
    (async (url: string) => {
      if (/\/indexer(status)?$/.test(new URL(url).pathname)) return { ok: true, status: 200, json: async () => [{ enable: true }] };
      const q = new URL(url).searchParams.get('query') ?? '';
      const key = Object.keys(hits).find((k) => q.startsWith(k));
      if (key === 'boom') return { ok: false, status: 500, json: async () => [] };
      return { ok: true, status: 200, json: async () => (key ? hits[key] : []).map((t) => ({ title: t })) };
    }) as unknown as typeof fetch;

  it('release names must match the title (and the year for films)', () => {
    expect(releaseMatches('Dune.2021.2160p.WEB-DL.DDP5.1', 'Dune', 2021, 'movie')).toBe(true);
    expect(releaseMatches('Dune.Part.Two.2024.1080p', 'Dune', 2021, 'movie')).toBe(false);
    expect(releaseMatches('Severance.S01E01.1080p', 'Severance', 2022, 'show')).toBe(true);
    expect(releaseMatches('Something.Else.2021', 'Dune', 2021, 'movie')).toBe(false);
  });
  it('apostrophes and punctuation do not hide a title; short titles still need a word-for-word match', () => {
    expect(releaseMatches('A.Bugs.Life.1998.1080p.BluRay', "A Bug's Life", 1998, 'movie')).toBe(true);
    expect(releaseMatches('WALLE.2008.1080p.BluRay', 'WALL·E', 2008, 'movie')).toBe(true);
    expect(releaseMatches('Monsters.Inc.2001.1080p', 'Monsters, Inc.', 2001, 'movie')).toBe(true);
    expect(releaseMatches('Pickup.2021.1080p', 'Up', 2021, 'movie')).toBe(false);
  });
  it('the indexer search gets a punctuation-free name', () => {
    expect(searchName('Monsters, Inc.')).toBe('Monsters Inc');
    expect(searchName("A Bug's Life")).toBe('A Bugs Life');
    expect(searchName('Spider-Man: No Way Home')).toBe('Spider-Man No Way Home');
  });
  it('upcoming and just-released titles are always shown (no indexer has them yet, and that is expected)', async () => {
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr({}), 8, () => Date.parse('2026-10-31T12:00:00Z'));
    const soon = { ...title('tmdb-20', 'ondemand', 'Wildwood', 2026), releaseDate: '2026-12-05' };
    const fresh = { ...title('tmdb-21', 'ondemand', 'Fresh Film', 2026), released: '2026-10-10' };
    const old = { ...title('tmdb-22', 'ondemand', 'Nothing Here', 2019), released: '2019-01-01' };
    expect([...(await f.filter([soon, fresh, old]))].sort()).toEqual(['tmdb-20', 'tmdb-21']);
  });
  it('shows what is on the NAS or found on an indexer, hides what no indexer has', async () => {
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr({ Dune: ['Dune.2021.1080p.BluRay'] }));
    const keep = await f.filter([title('tmdb-1', 'ready', 'Anything'), title('tmdb-2', 'ondemand'), title('tmdb-3', 'ondemand', 'Nothing Here', 2020)]);
    expect([...keep].sort()).toEqual(['tmdb-1', 'tmdb-2']);
  });
  it('never hides a title because the indexers could not be asked', async () => {
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr({ boom: [] }));
    expect([...(await f.filter([title('tmdb-9', 'ondemand', 'boom')]))]).toEqual(['tmdb-9']);
    expect([...(await new Findable(undefined).filter([title('tmdb-8', 'ondemand')]))]).toEqual(['tmdb-8']);
  });
  it('answers are cached', async () => {
    let calls = 0;
    const fetchImpl = (async (u: string) => (/\/indexer(status)?$/.test(new URL(u).pathname) ? { ok: true, status: 200, json: async () => [{ enable: true }] } : (calls++, { ok: true, status: 200, json: async () => [] }))) as unknown as typeof fetch;
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, fetchImpl);
    await f.check(title('tmdb-5', 'ondemand'));
    await f.check(title('tmdb-5', 'ondemand'));
    expect(calls).toBe(1);
  });
  it('no enabled indexer in Prowlarr is "could not ask", not "nobody has it": every title stays', async () => {
    const none = (async (u: string) => ({ ok: true, status: 200, json: async () => (/\/indexer(status)?$/.test(new URL(u).pathname) ? [{ enable: false }] : []) })) as unknown as typeof fetch;
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, none);
    expect([...(await f.filter([title('tmdb-20', 'ondemand', 'A'), title('tmdb-21', 'ondemand', 'B')]))].sort()).toEqual(['tmdb-20', 'tmdb-21']);
  });
  it('a cold cache shows unanswered titles instead of emptying the page; a warm one hides them', async () => {
    const slow = (async (u: string) => {
      if (/\/indexer(status)?$/.test(new URL(u).pathname)) return { ok: true, status: 200, json: async () => [{ enable: true }] };
      const q = new URL(u).searchParams.get('query') ?? '';
      if (!q.startsWith('Fast')) await new Promise((r) => setTimeout(r, 400)); // unanswered within the budget
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, slow);
    const cold = await f.filter([title('tmdb-30', 'ondemand', 'Slow A'), title('tmdb-31', 'ondemand', 'Slow B'), title('tmdb-32', 'ondemand', 'Fast C')], 50);
    expect([...cold].sort()).toEqual(['tmdb-30', 'tmdb-31']); // two unanswered shown; the one answered "nothing" hidden
    const warm = await f.filter([title('tmdb-30', 'ondemand', 'Slow A'), title('tmdb-31', 'ondemand', 'Slow B'), title('tmdb-32', 'ondemand', 'Fast C')], 600);
    expect([...warm]).toEqual([]); // all answered now: nothing has them
  });
  it('answers survive a restart through the store', async () => {
    const rows: { key: string; value: string; at: number }[] = [];
    const store = { load: () => rows, save: (key: string, value: string, at: number) => void rows.push({ key, value, at }) };
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr({ Dune: ['Dune.2021.1080p'] }), 4, Date.now, store);
    await f.check(title('tmdb-40', 'ondemand'));
    let calls = 0;
    const g = new Findable({ url: 'http://p', apiKey: 'k' }, (async () => (calls++, { ok: true, status: 200, json: async () => [] })) as unknown as typeof fetch, 4, Date.now, store);
    expect(await g.check(title('tmdb-40', 'ondemand'))).toBe(true);
    expect(calls).toBe(0);
    expect(g.stats().found).toBe(1);
  });
  it('STREAM_AVAILABLE_ONLY=0 turns the filter off', () => {
    const prev = process.env.STREAM_AVAILABLE_ONLY;
    process.env.STREAM_AVAILABLE_ONLY = '0';
    expect(onlyAvailable()).toBe(false);
    delete process.env.STREAM_AVAILABLE_ONLY;
    expect(onlyAvailable()).toBe(true);
    if (prev !== undefined) process.env.STREAM_AVAILABLE_ONLY = prev;
  });
});

describe('ghost titles', () => {
  const truth = new ArrTruth({});
  const idx = { at: 0, movies: null, shows: null, movieFiles: new Map([[1, false], [2, true]]), showFiles: new Map([[10, 0], [11, 4]]) };
  it('a title the arr knows with no file on disk is a ghost; one with files, or unknown to the arr, is not', () => {
    expect(truth.ghost(idx, 'movie', 1)).toBe(true);
    expect(truth.ghost(idx, 'movie', 2)).toBe(false);
    expect(truth.ghost(idx, 'movie', 3)).toBe(false);
    expect(truth.ghost(idx, 'tv', 10)).toBe(true);
    expect(truth.ghost(idx, 'tv', 11)).toBe(false);
    expect(truth.ghost(null, 'movie', 1)).toBe(false);
  });
});
