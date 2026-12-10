import { beforeEach, describe, expect, it } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { SharedIndexerBudget, resetSharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { Findable, textSearchable } from '../../server/src/catalog/findable';

const T = (n: number, extra: Partial<TitleSummary> = {}) => ({ id: `tmdb-movie-${n}`, kind: 'movie' as const, title: `Film ${n}`, year: 2020, tmdbId: n, availability: { state: 'available' }, ...extra }) as unknown as TitleSummary;
let asked = 0;
const fake = (async (u: string) => {
  asked++;
  return new URL(u).pathname.endsWith('/indexer') ? { ok: true, status: 200, json: async () => [{ id: 2, name: 'The Pirate Bay', enable: true, protocol: 'torrent' }] } : { ok: true, status: 200, json: async () => [] };
}) as unknown as typeof fetch;
beforeEach(() => { asked = 0; resetSharedIndexerBudget(new SharedIndexerBudget()); });

describe('knownMissing: cache only', () => {
  it('lists only titles an indexer was asked about and does not have; never asks', async () => {
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, fake);
    expect(fd.knownMissing([T(1), T(2)]).size).toBe(0);
    expect(asked).toBe(0);
    await fd.check(T(1)); // nothing found: cached as missing
    const before = asked;
    expect([...fd.knownMissing([T(1), T(2)])]).toEqual(['tmdb-movie-1']);
    expect(asked).toBe(before);
    // a title that is not out yet, or on the NAS, is never hidden by it
    expect(fd.knownMissing([T(1, { releaseDate: '2099-01-01' }), T(1, { availability: { state: 'ready' } as never })]).size).toBe(0);
  });

  it('never judges a title a text search cannot find ("9-1-1", "24"): no question asked, never hidden', async () => {
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, fake);
    const show = T(75219, { id: 'tmdb-tv-75219', kind: 'show', title: '9-1-1' } as never);
    const before = asked;
    expect(await fd.check(show)).toBeUndefined();
    expect(asked).toBe(before);
    expect(fd.knownMissing([show]).size).toBe(0);
    expect(textSearchable('9-1-1')).toBe(false);
    expect(textSearchable('24')).toBe(false);
    expect(textSearchable('Up')).toBe(true);
    expect(textSearchable('M3GAN')).toBe(true);
    expect(textSearchable('Spider-Man')).toBe(true);
  });
});
