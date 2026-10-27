import { describe, expect, it } from 'vitest';
import { Findable } from '../../server/src/findable';

const T = (n: number) => ({ kind: 'movie' as const, title: `Film ${n}`, year: 2020, tmdbId: n });
function fake() {
  const searches: URL[] = [];
  const f = (async (u: string) => {
    const url = new URL(u);
    if (url.pathname.endsWith('/indexerstatus')) return { ok: true, status: 200, json: async () => [{ indexerId: 3, disabledTill: new Date(Date.now() + 3_600_000).toISOString() }] };
    if (url.pathname.endsWith('/indexer')) return { ok: true, status: 200, json: async () => [
      { id: 1, name: 'NZBgeek', enable: true, protocol: 'usenet' }, { id: 2, name: 'The Pirate Bay', enable: true, protocol: 'torrent' },
      { id: 3, name: 'Knaben', enable: true, protocol: 'torrent' }, { id: 4, name: 'IPTorrents', enable: true, protocol: 'torrent' },
      { id: 5, name: 'Nyaa.si', enable: true, protocol: 'torrent' }, { id: 6, name: 'SubsPlease', enable: true, protocol: 'torrent' }] };
    searches.push(url);
    return { ok: true, status: 200, json: async () => [] };
  }) as unknown as typeof fetch;
  return { f, searches };
}

describe('round 23 · availability checks stay off the indexers\' API limits', () => {
  it('asks at most 3 public torrent indexers, never a usenet one, never an auto-disabled one', async () => {
    const { f, searches } = fake();
    await new Findable({ url: 'http://p', apiKey: 'k' }, f).check(T(1));
    expect(searches).toHaveLength(1);
    const ids = searches[0]!.searchParams.getAll('indexerIds').map(Number).sort();
    expect(ids).toEqual([2, 4, 5]); // Pirate Bay, IPTorrents, then the next by id; not NZBgeek (1), not disabled Knaben (3)
  });
  it('a daily budget turns further checks into "could not ask" (the title stays visible)', async () => {
    process.env.FINDABLE_DAILY = '2';
    try {
      const { f, searches } = fake();
      const fd = new Findable({ url: 'http://p', apiKey: 'k' }, f);
      const out = [await fd.check(T(1)), await fd.check(T(2)), await fd.check(T(3))];
      expect(out).toEqual([false, false, undefined]);
      expect(searches).toHaveLength(2);
    } finally { delete process.env.FINDABLE_DAILY; }
  });
});
