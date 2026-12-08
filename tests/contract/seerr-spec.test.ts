// Contract (b): every Seerr fixture and every request we build validates against the real overseerr/seerr OpenAPI spec.
import { describe, expect, it } from 'vitest';
import { discoverParams, discoverParamsFromQuery } from '../../shared/search/discover';
import { parseQuery } from '../../shared/search/parse';
import { GENRES } from '../../shared/genres';
import { SeerrClient } from '../../server/src/upstream/seerr';
import { seerrFixture } from './fakes';
import { declaredHeaders, matchOperation, spec, validateQuery, validateRequestBody, validateResponse } from './seerr-spec';

const FIXTURES: [string, string, string, string?][] = [
  ['search', 'GET', '/search'],
  ['search-person', 'GET', '/search'],
  ['trending', 'GET', '/discover/trending'],
  ['discover-movies', 'GET', '/discover/movies'],
  ['discover-tv', 'GET', '/discover/tv'],
  ['upcoming', 'GET', '/discover/movies/upcoming'],
  ['recommendations', 'GET', '/movie/{movieId}/recommendations'],
  ['movie-ashfall-unknown', 'GET', '/movie/{movieId}'],
  ['movie-ashfall-pending', 'GET', '/movie/{movieId}'],
  ['movie-ashfall-processing', 'GET', '/movie/{movieId}'],
  ['movie-ashfall-downloading', 'GET', '/movie/{movieId}'],
  ['movie-ashfall-mounted', 'GET', '/movie/{movieId}'],
  ['movie-ashfall-available', 'GET', '/movie/{movieId}'],
  ['tv-lowtide', 'GET', '/tv/{tvId}'],
  ['person', 'GET', '/person/{personId}'],
  ['combined-credits', 'GET', '/person/{personId}/combined_credits'],
  ['request-created', 'POST', '/request', '201'],
  ['requests', 'GET', '/request'],
  ['users', 'GET', '/user'],
  ['watchlist', 'GET', '/user/{userId}/watchlist'],
];

describe('Seerr response fixtures validate against seerr-api.yml', () => {
  it('spec is the Seerr API', () => {
    expect((spec as unknown as { info: { title: string } }).info.title).toMatch(/Seerr API/);
  });
  for (const [name, method, path, status] of FIXTURES) {
    it(`${name} ⇢ ${method} ${path}`, () => {
      expect(spec.paths[path]?.[method.toLowerCase()], `${method} ${path} exists`).toBeTruthy();
      expect(validateResponse(method, path, seerrFixture(name), status)).toEqual([]);
    });
  }
  it('negative control: a wrong-typed fixture fails validation', () => {
    const bad = { ...(seerrFixture('trending') as object), page: 'one' };
    expect(validateResponse('GET', '/discover/trending', bad).length).toBeGreaterThan(0);
  });
});

describe('requests we send validate against the spec', () => {
  it('POST /request bodies (movie, tv all seasons, tv some seasons)', () => {
    expect(validateRequestBody('POST', '/request', { mediaType: 'movie', mediaId: 900002, is4k: false })).toEqual([]);
    expect(validateRequestBody('POST', '/request', { mediaType: 'tv', mediaId: 900101, seasons: 'all', is4k: false })).toEqual([]);
    expect(validateRequestBody('POST', '/request', { mediaType: 'tv', mediaId: 900101, seasons: [3], is4k: false })).toEqual([]);
    expect(validateRequestBody('POST', '/request', { mediaType: 'film', mediaId: 1 }).length).toBeGreaterThan(0);
  });
  it('POST /watchlist body (code requires mediaType; schema documents `type` — extra props allowed)', () => {
    expect(validateRequestBody('POST', '/watchlist', { tmdbId: 900003, mediaType: 'movie' })).toEqual([]);
  });
  it('discover params for every genre / decade / runtime / sort are declared query params', () => {
    const sorts = ['popular', 'newest', 'oldest', 'score', 'az'] as const;
    for (const kind of ['movie', 'show'] as const) {
      const m = matchOperation('GET', kind === 'movie' ? '/discover/movies' : '/discover/tv')!;
      for (const g of GENRES) for (const sort of sorts) {
        const p = discoverParams(kind, { genre: g.id, decade: 1990, maxRuntime: 95, minRuntime: 30, minScore: 7, sort, language: 'en', page: 2 });
        expect(validateQuery(m, Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])))).toEqual([]);
      }
      for (const q of ['90s sci-fi', 'short comedies', 'best westerns from 2010', 'new thrillers', '4k dramas before 2000']) {
        const p = discoverParamsFromQuery(kind, parseQuery(q));
        expect(validateQuery(m, Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])))).toEqual([]);
      }
    }
  });
  it('every SeerrClient method hits a spec path with declared params', async () => {
    const seen: { method: string; url: URL; body?: string }[] = [];
    const fake = (async (u: URL, init?: RequestInit) => {
      seen.push({ method: init?.method ?? 'GET', url: new URL(u), body: init?.body as string | undefined });
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const c = new SeerrClient('http://seerr', 'k', fake);
    await Promise.all([
      c.search('low tide', 1), c.trending(1), c.discoverMovies({ genre: '878' }, 1), c.discoverTv({ genre: '18' }, 1), c.upcomingMovies(1), c.movie(1, 1), c.tv(1, 1),
      c.season(1, 2, 1), c.recommendations('movie', 1, 1), c.recommendations('tv', 1, 1), c.similar('movie', 1, 1), c.similar('tv', 1), c.person(1, 1), c.combinedCredits(1, 1),
      c.createRequest({ mediaType: 'movie', mediaId: 1, is4k: false }, 1), c.requests({ take: 20, filter: 'processing', requestedBy: 1, sort: 'added' }, 1), c.users('Edison'),
      c.watchlist(1), c.addToWatchlist({ tmdbId: 1, mediaType: 'movie' }, 1), c.removeFromWatchlist(1, 'movie', 1),
    ]);
    for (const s of seen) {
      expect(s.url.pathname.startsWith('/api/v1/')).toBe(true);
      const m = matchOperation(s.method, s.url.pathname.slice('/api/v1'.length));
      expect(m, `${s.method} ${s.url.pathname}`).not.toBeNull();
      expect(validateQuery(m!, Object.fromEntries(s.url.searchParams))).toEqual([]);
      if (s.body) expect(validateRequestBody(s.method, m!.template, JSON.parse(s.body))).toEqual([]);
    }
    expect(seen).toHaveLength(20);
  });
});

describe('known spec ⇄ server-code mismatches (documented in TESTING.md)', () => {
  it('X-Api-User (act as user) is honoured by server/middleware/auth.ts but undeclared in the spec', () => {
    expect(declaredHeaders('/request', 'post')).not.toContain('x-api-user');
    const schemes = (spec.components as { securitySchemes: Record<string, { name?: string }> }).securitySchemes;
    expect(Object.values(schemes).map((s) => s.name)).toContain('X-Api-Key');
    expect(Object.values(schemes).map((s) => s.name)).not.toContain('X-Api-User');
  });
  it('MediaInfo.status doc says 6 = DELETED; code enum has 6 = BLOCKLISTED, 7 = DELETED', () => {
    const desc = ((spec.components as { schemas: Record<string, { properties: Record<string, { description?: string }> }> }).schemas.MediaInfo.properties.status.description) ?? '';
    expect(desc).toMatch(/6 = `DELETED`/);
    expect(desc).not.toMatch(/BLOCKLISTED/);
  });
  it('MediaInfo schema omits jellyfinMediaId and downloadStatus that real responses include', () => {
    const props = (spec.components as { schemas: Record<string, { properties: Record<string, unknown> }> }).schemas.MediaInfo.properties;
    expect(props.jellyfinMediaId).toBeUndefined();
    expect(props.downloadStatus).toBeUndefined();
  });
  it('Watchlist schema names the field `type`; watchlistCreate (zod) requires `mediaType`', () => {
    const props = (spec.components as { schemas: Record<string, { properties: Record<string, unknown> }> }).schemas.Watchlist.properties;
    expect(props.type).toBeDefined();
    expect(props.mediaType).toBeUndefined();
  });
  it('POST /watchlist documents 200; the route returns 201', () => {
    expect(Object.keys((spec.paths['/watchlist'].post as { responses: object }).responses)).toEqual(['200']);
  });
  it('POST /request: the code reads requestBody.tags (Arr tag ids, used for pre-warm eviction) but the schema omits it; extra props still validate', () => {
    const op = spec.paths['/request'].post as { requestBody: { content: Record<string, { schema: { properties: Record<string, unknown> } }> } };
    expect(op.requestBody.content['application/json'].schema.properties.tags).toBeUndefined();
    expect(validateRequestBody('POST', '/request', { mediaType: 'movie', mediaId: 900002, is4k: false, tags: [7] })).toEqual([]);
  });
  it('User schema omits jellyfinUsername / jellyfinUserId (used to map profiles)', () => {
    const props = (spec.components as { schemas: Record<string, { properties: Record<string, unknown> }> }).schemas.User.properties;
    expect(props.jellyfinUsername).toBeUndefined();
  });
});
