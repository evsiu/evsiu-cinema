// First search for a new word (13 Dec 2026): the text search reads TMDB itself (Seerr slowed to 0.4-2.7 s a page when a search asked ~20 at
// once), a slow TMDB read is asked a second time, identical reads go out once, Seerr's own state per title comes from a mirror of its media
// records, and the spelling initials are never rebuilt mid-search (0.2-0.4 s for every 3-5 letter word).
import { describe, expect, it } from 'vitest';
import { TmdbClient } from '../../server/src/upstream/tmdb';
import { readSeerrStates } from '../../server/src/catalog/catalog';
import { SpellDict } from '../../shared/search/spell';
import { availabilityFromSeerr } from '../../shared/availability';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const page = (ids: number[]) => ({ page: 1, total_pages: 1, total_results: ids.length, results: ids.map((id) => ({ id, media_type: 'movie', title: `T${id}` })) });

describe('TMDB reads', () => {
  it('asks a slow read again and takes the first answer, cancelling the other', async () => {
    let n = 0;
    const aborted: boolean[] = [];
    const f = ((_u: URL, init?: RequestInit) => {
      const i = n++;
      return new Promise<Response>((res, rej) => {
        const t = setTimeout(() => res(json(page([i === 0 ? 1 : 2]))), i === 0 ? 400 : 10);
        init?.signal?.addEventListener('abort', () => (clearTimeout(t), aborted.push(true), rej(new Error('aborted'))));
      });
    }) as unknown as typeof fetch;
    const tm = new TmdbClient('x', 'https://tmdb.test/3', f, 0, 30);
    const t0 = Date.now();
    const r = await tm.search('multi', 'slowword');
    expect(n).toBe(2);
    expect(r.results[0]!.id).toBe(2);
    expect(Date.now() - t0).toBeLessThan(300);
    expect(aborted.length).toBe(1);
  });

  it('a fast read is asked once; the same read asked twice at once goes out once', async () => {
    let n = 0;
    const f = (async () => (n++, await new Promise((r) => setTimeout(r, 5)), json(page([7])))) as unknown as typeof fetch;
    const tm = new TmdbClient('x', 'https://tmdb.test/3', f, 10 * 60_000, 200);
    const [a, b] = await Promise.all([tm.search('movie', 'dune'), tm.search('movie', 'dune')]);
    expect(n).toBe(1);
    expect(a.results[0]!.id).toBe(7);
    expect(b.results[0]!.id).toBe(7);
  });

  it('a refusal is not asked twice, a failed first read waits for the second', async () => {
    let n = 0;
    const refuse = (async () => (n++, new Response('{}', { status: 401 }))) as unknown as typeof fetch;
    await expect(new TmdbClient('x', 'https://tmdb.test/3', refuse, 0, 20).search('multi', 'q')).rejects.toThrow(/401/);
    expect(n).toBe(1);
    let m = 0;
    const flaky = ((_u: URL) => {
      const i = m++;
      return new Promise<Response>((res, rej) => setTimeout(() => (i === 0 ? rej(new Error('reset')) : res(json(page([3])))), i === 0 ? 60 : 10));
    }) as unknown as typeof fetch;
    const r = await new TmdbClient('x', 'https://tmdb.test/3', flaky, 0, 20).search('multi', 'q');
    expect(r.results[0]!.id).toBe(3);
  });
});

describe('Seerr state mirror', () => {
  it('holds every pending / processing record, the blocklist and the latest requests with their status', async () => {
    const seerr = {
      requests: async () => ({ results: [
        { id: 1, status: 3, createdAt: '2026-12-01', media: { tmdbId: 10, mediaType: 'movie' as const, status: 2 } },
        { id: 2, status: 2, createdAt: '2026-12-02', media: { tmdbId: 11, mediaType: 'tv' as const, status: 3 } },
      ] }),
      media: async (q: { filter?: string; skip?: number }) => {
        if (q.filter === 'processing') {
          // two pages: 100 + 1
          const all = Array.from({ length: 101 }, (_, i) => ({ tmdbId: 1000 + i, mediaType: 'movie' as const, status: 3, downloadStatus: [{ size: 10, sizeLeft: 5 }] }));
          return { pageInfo: { pages: 2 }, results: all.slice(q.skip ?? 0, (q.skip ?? 0) + 100) };
        }
        return { pageInfo: { pages: 0 }, results: [] };
      },
      blocklist: async () => ({ pageInfo: { pages: 1 }, results: [{ tmdbId: 12, mediaType: 'movie' as const }] }),
    };
    const m = await readSeerrStates(seerr as never);
    expect(m.size).toBe(104);
    expect(availabilityFromSeerr(m.get('movie:10'), false).note).toBe('Declined');
    expect(availabilityFromSeerr(m.get('tv:11'), false, 'show').state).toBe('preparing');
    expect(availabilityFromSeerr(m.get('movie:1100'), false).state).toBe('preparing');
    expect(availabilityFromSeerr(m.get('movie:12'), false).note).toBe('Blocklisted');
  });
});

describe('spelling initials', () => {
  it('a title learned mid-search joins the initials in place', () => {
    const d = new SpellDict();
    d.loadPhrases([['gameofthrones', 'Game of Thrones', 300]]);
    d.warm();
    expect(d.acronym('got')).toBe('Game of Thrones');
    d.add('The Walking Dead', 200);
    expect(d.acronym('twd')).toBe('The Walking Dead');
    d.add('Gone on Time', 900);
    expect(d.acronym('got')).toBe('Gone on Time');
  });
});
