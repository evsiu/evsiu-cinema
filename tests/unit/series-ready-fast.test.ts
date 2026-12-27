// A brand-new show's first episode: Jellyfin creates the series seconds after the scan, but the TMDB index (rebuilt about once a minute)
// does not know it yet. fastSeriesLookup finds the series by name (throttled), and episodeStatus / the targeted import look use it.
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.useRealTimers());
import { LiveCatalog } from '../../server/src/catalog/catalog';

function world(seriesListed: boolean) {
  const calls = { search: 0, index: 0, full: 0, names: [] as string[] };
  let added: [string, string] | undefined;
  const self = {
    seriesProbeAt: new Map<number, number>(),
    seriesMissSince: new Map<number, number>(),
    fullScanFallback: () => void calls.full++,
    movieReadyGapMs: 3000,
    seerrDetails: async () => ({ id: 95396, name: 'Severance', originalName: 'Severance', firstAirDate: '2022-02-17' }),
    jf: { findByNameYear: async (_t: string, _u: string, name: string, y: number | undefined, kind: string, id: number) => (calls.search++, calls.names.push(`${name}|${y}|${kind}|${id}`), seriesListed ? { Id: 'jf-sev' } : undefined) },
    index: { idx: { add: (k: string, id: string) => void (added = [k, id]) } },
    justListed: new Map(),
    noteListed: (LiveCatalog.prototype as unknown as { noteListed(k: string, id: string): void }).noteListed,
    tmdbIndex: async () => (calls.index++, undefined),
    state: { audit: { add: () => undefined } },
  };
  const fn = (LiveCatalog.prototype as unknown as { fastSeriesLookup(this: unknown, s: unknown, id: number): Promise<string | undefined> }).fastSeriesLookup;
  const s = { token: 't', userId: 'u', seerrUserId: 3, profile: { name: 'x' } };
  return { calls, self, added: () => added, look: () => fn.call(self, s, 95396) };
}

describe('new show Ready fast path', () => {
  it('finds a series Jellyfin just created and puts it in the index', async () => {
    const w = world(true);
    expect(await w.look()).toBe('jf-sev');
    expect(w.added()).toEqual(['tv:95396', 'jf-sev']);
    expect(w.calls.names[0]).toBe('Severance|2022|tv|95396');
    expect(w.calls.index).toBe(1); // a forced index rebuild follows in the background
  });

  it('one search per show per throttle window, however often the status is polled', async () => {
    const w = world(false);
    for (let i = 0; i < 10; i++) expect(await w.look()).toBeUndefined();
    expect(w.calls.search).toBe(1); // name and originalName are the same: one search
  });

  it('a show still not listed 45 s after the first look asks for one whole-server scan (fresh install, empty library)', async () => {
    vi.useFakeTimers();
    const w = world(false);
    await w.look();
    await vi.advanceTimersByTimeAsync(30_000);
    await w.look();
    expect(w.calls.full).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    await w.look();
    expect(w.calls.full).toBe(1);
  });
});
