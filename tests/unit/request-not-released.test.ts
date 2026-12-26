// Play on a film that is still in cinemas: refused before anything reaches Seerr, on every install (26 Dec 2026)
import { describe, expect, it, vi } from 'vitest';
import { LiveCatalog } from '../../server/src/catalog/catalog';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const proto = LiveCatalog.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
function mk(details: Record<string, unknown>, radarr?: { unreleased: boolean; date?: string }) {
  const createRequest = vi.fn(async () => ({}));
  const nop = () => undefined;
  const self = Object.assign(Object.create(LiveCatalog.prototype) as Record<string, unknown>, {
    findable: { hold: nop }, wantAfterAll: async () => undefined, endCancelSweep: nop, warmer: { hush: nop }, assertKidsRequestable: async () => undefined, seerrActor: async () => 1,
    seerr: { createRequest }, seerrDetails: async () => details, truth: { index: async () => null, releaseGate: () => radarr }, state: { audit: { add: nop } },
    resolveAhead: async () => undefined, cache: { invalidate: nop }, recentAsks: new Map(), noteSearchedAsk: nop, noteAsker: nop, seerrMemo: new Map(), notFound: { forget: nop },
    prefilterMovie: async () => undefined, touchHome: nop, status: async () => 'asked',
  });
  return { createRequest, ask: () => proto.requestNow!.call(self, { userId: 'u', profile: { name: 'P' } }, 'tmdb-movie-5') };
}
const list = (...x: [number, number][]) => ({ results: [{ iso_3166_1: 'US', release_dates: x.map(([type, d]) => ({ type, release_date: day(d) })) }] });

describe('a request for a film', () => {
  it('in cinemas only: no request, and the answer says when', async () => {
    const t = mk({ releaseDate: day(-8).slice(0, 10), releases: list([3, -8], [4, 60]) });
    expect(await t.ask()).toMatchObject({ availability: { state: 'ondemand' }, event: { stage: 'not-released', message: expect.stringContaining('Not released yet') } });
    expect(t.createRequest).not.toHaveBeenCalled();
  });
  it('Radarr knows it is not out: refused the same way', async () => {
    const t = mk({ releases: list([4, -8]) }, { unreleased: true });
    expect(await t.ask()).toMatchObject({ event: { stage: 'not-released' } });
    expect(t.createRequest).not.toHaveBeenCalled();
  });
  it('out for home viewing: asked for as before', async () => {
    const t = mk({ releaseDate: day(-60).slice(0, 10), releases: list([3, -60], [4, -1]) });
    expect(await t.ask()).toBe('asked');
    expect(t.createRequest).toHaveBeenCalledOnce();
  });
});
