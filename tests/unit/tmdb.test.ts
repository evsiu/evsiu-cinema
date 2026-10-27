// Round 4 · the demo's direct TMDB mode (Settings → Connect TMDB), against an in-process fake TMDB. Real TMDB is
// not reachable from this environment, so these check request construction and mapping against tmdb-ts-typed
// fixtures; live TMDB behaviour is unverified (TESTING.md).
import { describe, expect, it } from 'vitest';
import { credentialKind, TmdbClient, TmdbError } from '../../web/src/data/tmdb/client';
import { detailFromMovie, detailFromTv, personFromTmdb, pickLogo, summaryFromTmdb, TmdbCatalog, tmdbDiscoverParams } from '../../web/src/data/tmdb/catalog';
import { NETFLIX_SNAPSHOT } from '../../web/src/data/mock/netflix-snapshot';
import * as F from '../fixtures/tmdb';

const V3 = '0123456789abcdef0123456789abcdef';
const V4 = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.c2ln';

interface Req {
  url: URL;
  headers: Record<string, string>;
}
function fakeTmdb(): { fetch: typeof fetch; reqs: Req[] } {
  const reqs: Req[] = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    reqs.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const p = url.pathname.replace(/^\/3/, '');
    const auth = url.searchParams.get('api_key') === V3 || (init?.headers as Record<string, string>)?.Authorization === `Bearer ${V4}`;
    if (!auth) return json({ status_message: 'Invalid API key' }, 401);
    if (p === '/configuration') return json({ images: {} });
    if (p === '/watch/providers/movie') return json(F.watchProvidersMovie);
    if (p === '/watch/providers/tv') return json(F.watchProvidersTv);
    if (p === '/trending/all/day') return json(F.page([...Array.from({ length: 12 }, (_, i) => ({ ...F.movie(400 + i, `Placeholder Trend ${i}`), media_type: 'movie' })), { ...F.tv(2, 'Placeholder Trend Series'), media_type: 'tv' }, { id: 3, name: 'Some Person', media_type: 'person' }]));
    if (p === '/discover/movie' || p === '/discover/tv') {
      const prov = url.searchParams.get('with_watch_providers') ?? '';
      const g = url.searchParams.get('with_genres') ?? '0';
      const base = Number(prov.split('|')[0] || 0) * 7 + Number(g.split('|')[0]) * 3 + Number(url.searchParams.get('page') ?? 1) * 20;
      const n = (i: number) => (base + i * 3) % 400; // a 400-title pool: services overlap, but not completely
      const items = Array.from({ length: 20 }, (_, i) => (p === '/discover/movie' ? F.movie(100000 + n(i), `Placeholder Film ${n(i)}`, { genre_ids: [Number(g.split('|')[0]) || 28] }) : F.tv(200000 + n(i), `Placeholder Series ${n(i)}`, { genre_ids: [Number(g.split('|')[0]) || 18] })));
      return json(F.page(items));
    }
    if (p === '/search/movie' || p === '/search/tv') {
      const q = url.searchParams.get('query')!;
      let id = 300000;
      for (const ch of q) id = (id * 31 + ch.charCodeAt(0)) % 900000;
      id += 100000;
      return json(p === '/search/movie' ? F.page([F.movie(id + 1, `${q} Returns`, { popularity: 999 }), F.movie(id, q, { popularity: 50 })]) : F.page([F.tv(id, q)]));
    }
    if (p === '/search/multi') return json(F.page([{ ...F.movie(5001, 'Placeholder Feature'), media_type: 'movie' }, { id: 71, name: 'Placeholder Actor', media_type: 'person', known_for_department: 'Acting', profile_path: '/pa.jpg' }]));
    if (p === '/movie/5001') return json(F.movieDetails);
    if (p === '/tv/6001') return json(F.tvDetails);
    if (p === '/tv/6001/season/1') return json(F.season1);
    if (p === '/person/71') return json(F.personDetails);
    return json({ status_message: 'not found' }, 404);
  }) as typeof fetch;
  return { fetch: f, reqs };
}

describe('TMDB client', () => {
  it('tells v3 keys from v4 read tokens; rejects anything else before calling out', async () => {
    expect(credentialKind(V3)).toBe('v3');
    expect(credentialKind(V4)).toBe('v4');
    expect(credentialKind('hunter2')).toBeNull();
    const { fetch, reqs } = fakeTmdb();
    await expect(new TmdbClient('hunter2', fetch).verify()).rejects.toBeInstanceOf(TmdbError);
    expect(reqs).toHaveLength(0);
  });
  it('v3: api_key query param; v4: Bearer header (never in the URL); errors carry the status', async () => {
    const t = fakeTmdb();
    await new TmdbClient(V3, t.fetch).verify();
    expect(t.reqs[0].url.searchParams.get('api_key')).toBe(V3);
    await new TmdbClient(V4, t.fetch).verify();
    expect(t.reqs[1].url.searchParams.has('api_key')).toBe(false);
    expect(t.reqs[1].headers.Authorization).toBe(`Bearer ${V4}`);
    await expect(new TmdbClient('f'.repeat(32), t.fetch).verify()).rejects.toMatchObject({ status: 401 });
  });
  it('caches identical requests', async () => {
    const t = fakeTmdb();
    const c = new TmdbClient(V3, t.fetch);
    await c.movie(5001);
    await c.movie(5001);
    expect(t.reqs.filter((r) => r.url.pathname === '/3/movie/5001')).toHaveLength(1);
    expect(t.reqs[0].url.searchParams.get('append_to_response')).toBe('credits,images,videos,release_dates,recommendations');
  });
});

describe('discover params (TMDB names)', () => {
  it('providers OR-ed with |, region, flatrate/free/ads only (no rent/buy stores), floors, dates, kids certification', () => {
    expect(tmdbDiscoverParams({ kind: 'movie', providers: [8, 1796], genres: '28|12', sortBy: 'popularity.desc', voteCountGte: 300, region: 'US', page: 2 })).toEqual({
      page: 2, sort_by: 'popularity.desc', watch_region: 'US', with_watch_providers: '8|1796', with_watch_monetization_types: 'flatrate|free|ads', with_genres: '28|12', 'vote_count.gte': 300,
    });
    expect(tmdbDiscoverParams({ kind: 'tv', providers: [15], sortBy: 'popularity.desc', region: 'US', dateGte: '2026-09-13', dateLte: '2026-10-13', certLte: 'TV-PG', keywords: '210024' })).toMatchObject({
      'first_air_date.gte': '2026-09-13', 'first_air_date.lte': '2026-10-13', certification_country: 'US', 'certification.lte': 'TV-PG', with_keywords: '210024',
    });
  });
});

describe('mapping TMDB → evsiu', () => {
  it('summary: ids, kind, year, genres, image URLs, On demand', () => {
    const s = summaryFromTmdb(F.movie(9, 'Placeholder', { genre_ids: [28, 878] }));
    expect(s).toMatchObject({ id: 'tmdb-movie-9', kind: 'movie', year: 2025, genres: ['Action', 'Sci-Fi'], availability: { state: 'ondemand' } });
    expect(s.poster).toEqual({ kind: 'url', url: 'https://image.tmdb.org/t/p/w342/p9.jpg' });
    expect(summaryFromTmdb(F.tv(10, 'P', { poster_path: '' }))).toMatchObject({ id: 'tmdb-tv-10', kind: 'show', poster: { kind: 'proc' } });
  });
  it('movie detail: US certification (first non-empty), English logo preferred, cast/crew photos, trailers, studio, collection', () => {
    const d = detailFromMovie(F.movieDetails);
    expect(d).toMatchObject({ cert: 'PG-13', runtimeMin: 128, studio: 'Placeholder Studio', collection: 'Placeholder Collection', tagline: 'A tagline.' });
    expect(d.logo).toEqual({ kind: 'url', url: 'https://image.tmdb.org/t/p/w500/logo-en.png' });
    expect(d.cast[0]).toMatchObject({ personId: 'tmdb-p-71', role: 'Lead', photo: { kind: 'url' } });
    expect(d.crew[0]).toMatchObject({ role: 'Director', photo: { kind: 'proc' } });
    expect(d.extras).toEqual([{ id: 'yt-v1', title: 'Official Trailer', kind: 'Trailer', runtimeMin: 0 }]);
    expect(pickLogo([])).toBeUndefined();
  });
  it('tv detail: content rating, seasons (specials skipped) with episodes and stills', () => {
    const d = detailFromTv(F.tvDetails, [F.season1]);
    expect(d.cert).toBe('TV-14');
    expect(d.seasons?.map((s) => s.number)).toEqual([1]);
    expect(d.seasons?.[0].episodes[1]).toMatchObject({ id: 'tmdb-tv-6001-s1e2', number: 2, runtimeMin: 50, still: { kind: 'url' } });
    expect(d.nextEpisodeId).toBe('tmdb-tv-6001-s1e1');
  });
  it('person: bio, photo, credits as titles', () => {
    const p = personFromTmdb(F.personDetails);
    expect(p).toMatchObject({ id: 'tmdb-p-71', name: 'Placeholder Actor', knownFor: 'Acting' });
    expect(p.credits[0]).toMatchObject({ role: 'Lead', title: { id: 'tmdb-movie-5001' } });
  });
});

describe('TmdbCatalog (engine on TMDB)', () => {
  it('resolves providers by name from TMDB, plans Home with per-service discover calls, matches the Netflix chart', async () => {
    const t = fakeTmdb();
    const cat = new TmdbCatalog(new TmdbClient(V3, t.fetch), 'US', () => new Date('2026-10-13T12:00:00Z'));
    expect(await cat.providers()).toEqual({ netflix: [3008], hulu: [3015], appletv: [3350] });
    const rows = await cat.home();
    const ids = rows.map((r) => r.id);
    expect(ids[0], ids.join(',')).toBe('top10-all');
    expect(ids).toEqual(expect.arrayContaining(['trending']));
    // round 8: a "Popular on" row only when it brings ≥ 4 titles not shown earlier on the page (here Netflix's list is
    // used up by the fused Top 10, its chart and the categories, so only Hulu and Apple TV keep a row)
    const svc = rows.filter((r) => r.id.startsWith('svc-'));
    expect(svc.length).toBeGreaterThanOrEqual(2);
    for (const r of svc) {
      const before = new Set(rows.slice(0, rows.indexOf(r)).flatMap((x) => x.items.map((m) => m.key)));
      expect(r.items.filter((m) => !before.has(m.key)).length).toBeGreaterThanOrEqual(4);
    }
    // Netflix chart: every title matched by exact title (the more popular "… Returns" decoy loses)
    // (the chart now feeds the fused Top 10 across services; its own rows live on Netflix's page)
    expect(rows.some((r) => r.id.startsWith('netflix-top10'))).toBe(false);
    const disc = t.reqs.filter((r) => r.url.pathname.startsWith('/3/discover/'));
    expect(disc.length).toBeGreaterThan(10);
    for (const r of disc) expect(r.url.searchParams.get('watch_region')).toBe('US');
    expect(disc.some((r) => r.url.searchParams.get('with_watch_providers') === '3008|3015|3350')).toBe(true); // categories across all your services
    expect(disc.some((r) => r.url.searchParams.get('with_watch_providers')?.split('|').includes('2'))).toBe(false); // store excluded
  });
  it('title / person / search', async () => {
    const t = fakeTmdb();
    const cat = new TmdbCatalog(new TmdbClient(V4, t.fetch));
    expect((await cat.title('tmdb-movie-5001')).title).toBe('Placeholder Feature');
    expect((await cat.title('tmdb-tv-6001')).seasons?.[0].episodes).toHaveLength(2);
    expect((await cat.person('tmdb-p-71')).credits).toHaveLength(1);
    const s = await cat.search('placeholder');
    expect(s.movies.map((m) => m.id)).toEqual(['tmdb-movie-5001']);
    expect(s.people[0]).toMatchObject({ id: 'tmdb-p-71', photo: { kind: 'url' } });
    expect((await cat.similar('tmdb-movie-5001'))[0].id).toBe('tmdb-movie-5002');
  });
});
