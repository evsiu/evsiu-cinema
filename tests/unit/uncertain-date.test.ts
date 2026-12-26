// Play on a film whose date can't be trusted is remembered, so its searches do not wait for that date (26 Dec 2026)
import { describe, expect, it, vi } from 'vitest';
import { ReleaseBook } from '../../server/src/arr/release-book';
import { LiveCatalog } from '../../server/src/catalog/catalog';
import { tmdbFacts, type RadarrMovieDates } from '../../shared/release-gate';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const proto = LiveCatalog.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
function mk(details: Record<string, unknown>, radarr?: RadarrMovieDates) {
  const createRequest = vi.fn(async () => ({}));
  const nop = () => undefined;
  const self = Object.assign(Object.create(LiveCatalog.prototype) as Record<string, unknown>, {
    findable: { hold: nop }, wantAfterAll: async () => undefined, endCancelSweep: nop, warmer: { hush: nop }, assertKidsRequestable: async () => undefined, seerrActor: async () => 1,
    seerr: { createRequest }, seerrDetails: async () => details, truth: { index: async () => null, releaseDates: () => radarr }, releases: new ReleaseBook(), researcher: { forgetUnreleased: nop }, episodes: { enabled: true }, state: { audit: { add: nop } },
    resolveAhead: async () => undefined, cache: { invalidate: nop }, recentAsks: new Map(), noteSearchedAsk: nop, noteAsker: nop, seerrMemo: new Map(), notFound: { forget: nop },
    prefilterMovie: async () => undefined, touchHome: nop, status: async () => 'asked', requestOnce: { run: (_k: string, f: () => unknown) => ({ p: f(), shared: false }) },
  });
  const releases = self.releases as ReleaseBook;
  if (details) releases.noteFilm(5, tmdbFacts(details.releaseDate as string | undefined, details.releases as never, undefined, details.status as string | undefined));
  return { createRequest, releases, play: () => proto.requestNow!.call(self, { userId: 'u', profile: { name: 'P', isKids: false } }, 'tmdb-movie-5') };
}
const list = (...x: [number, number][]) => ({ results: [{ iso_3166_1: 'US', release_dates: x.map(([type, d]) => ({ type, release_date: day(d) })) }] });

describe('Play when the date can not be trusted', () => {
  it('late date: the usual request goes out and the film counts as out for the searches after it', async () => {
    const t = mk({ status: 'Released', releases: list([3, -200]) }, { isAvailable: false, inCinemas: day(-200), digitalRelease: day(20) });
    await t.play();
    expect(t.createRequest).toHaveBeenCalledOnce();
    expect(t.releases.marked('movie:5')).toBe(true);
  });
  it('a film in cinemas is asked for exactly as before: nothing is remembered', async () => {
    const t = mk({ status: 'Released', releases: list([3, -8]) }, { status: 'inCinemas', isAvailable: false, inCinemas: day(-8) });
    await t.play();
    expect(t.createRequest).toHaveBeenCalledOnce();
    expect(t.releases.marked('movie:5')).toBe(false);
  });
});
