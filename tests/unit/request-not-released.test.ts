// Play on a film that is still in cinemas: refused before anything reaches Seerr, on every install (26 Dec 2026)
import { describe, expect, it, vi } from 'vitest';
import { ReleaseBook } from '../../server/src/arr/release-book';
import { LiveCatalog } from '../../server/src/catalog/catalog';
import type { RadarrMovieDates } from '../../shared/release-gate';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const proto = LiveCatalog.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
function mk(details: Record<string, unknown>, radarr?: RadarrMovieDates) {
  const createRequest = vi.fn(async () => ({}));
  const nop = () => undefined;
  const getEpisode = vi.fn(async () => 'asked');
  const self = Object.assign(Object.create(LiveCatalog.prototype) as Record<string, unknown>, {
    findable: { hold: nop }, wantAfterAll: async () => undefined, endCancelSweep: nop, warmer: { hush: nop }, assertKidsRequestable: async () => undefined, seerrActor: async () => 1,
    seerr: { createRequest }, seerrDetails: async () => details, truth: { index: async () => null, releaseDates: () => radarr }, releases: new ReleaseBook(), researcher: { forgetUnreleased: nop }, episodes: { enabled: true }, state: { audit: { add: nop } },
    resolveAhead: async () => undefined, cache: { invalidate: nop }, recentAsks: new Map(), noteSearchedAsk: nop, noteAsker: nop, seerrMemo: new Map(), notFound: { forget: nop },
    prefilterMovie: async () => undefined, touchHome: nop, status: async () => 'asked', getEpisode, requestOnce: { run: (_k: string, f: () => unknown) => ({ p: f(), shared: false }) },
  });
  const who = (isKids = false) => ({ userId: 'u', profile: { name: 'P', isKids } });
  return { createRequest, getEpisode, ask: () => proto.requestNow!.call(self, who(), 'tmdb-movie-5'), mark: (id = 'tmdb-movie-5', ep?: string, kids = false) => proto.markOut!.call(self, who(kids), id, ep) };
}
const list = (...x: [number, number][]) => ({ results: [{ iso_3166_1: 'US', release_dates: x.map(([type, d]) => ({ type, release_date: day(d) })) }] });

describe('a request for a film', () => {
  it('in cinemas only: no request, and the answer says when', async () => {
    const t = mk({ releaseDate: day(-8).slice(0, 10), releases: list([3, -8], [4, 60]) });
    expect(await t.ask()).toMatchObject({ availability: { state: 'ondemand' }, event: { stage: 'not-released', message: expect.stringMatching(/^Still only in cinemas\. Home release /) } });
    expect(t.createRequest).not.toHaveBeenCalled();
  });
  it('Radarr has a later date but it is out digitally: asked for', async () => {
    const t = mk({ releases: list([3, -60], [4, -8]) }, { isAvailable: false, digitalRelease: day(30) });
    expect(await t.ask()).toBe('asked');
  });
  it('Radarr knows it is not out: refused the same way', async () => {
    const t = mk({ releases: list([3, -8]) }, { isAvailable: false, inCinemas: day(-8) });
    expect(await t.ask()).toMatchObject({ event: { stage: 'not-released' } });
    expect(t.createRequest).not.toHaveBeenCalled();
  });
  it('out for home viewing: asked for as before', async () => {
    const t = mk({ releaseDate: day(-60).slice(0, 10), releases: list([3, -60], [4, -1]) });
    expect(await t.ask()).toBe('asked');
    expect(t.createRequest).toHaveBeenCalledOnce();
  });
});

describe('"It’s already out"', () => {
  it('a missing date: the film counts as out and is asked for at once', async () => {
    const t = mk({ releases: { results: [] } }, { status: 'announced', isAvailable: false });
    expect(await t.ask()).toMatchObject({ event: { stage: 'not-released' } });
    expect(await t.mark()).toEqual({ out: true });
    expect(t.createRequest).toHaveBeenCalledOnce();
  });
  it('still only in cinemas: refused, says so, asks for nothing', async () => {
    const t = mk({ releases: list([3, -8]) }, { status: 'inCinemas', inCinemas: day(-8) });
    expect(await t.mark()).toEqual({ out: false, message: 'Still only in cinemas' });
    expect(await t.ask()).toMatchObject({ event: { stage: 'not-released' } });
    expect(t.createRequest).not.toHaveBeenCalled();
  });
  it('an episode is asked for at once; a kids profile cannot mark', async () => {
    const t = mk({});
    expect(await t.mark('tmdb-tv-6', 'tmdbep-6-1-2')).toEqual({ out: true });
    expect(t.getEpisode).toHaveBeenCalledOnce();
    await expect(t.mark('tmdb-tv-6', 'tmdbep-6-1-2', true)).rejects.toThrow('kids');
  });
});
