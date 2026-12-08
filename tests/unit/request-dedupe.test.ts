// Dedupe: duplicate Get / request collapse into one; the status poll right after a Get does not start a second EpisodeSearch
// (the double grab of 4 Nov), and a running search command blocks another one.
import { describe, expect, it, vi } from 'vitest';
import { LiveCatalog } from '../../server/src/catalog/catalog';
import { Coalescer } from '../../server/src/pipeline/prepare-gate';
import { Researcher } from '../../server/src/pipeline/research';

const E = { url: 'http://sonarr', apiKey: 'k' };

describe('request coalescing in LiveCatalog.request', () => {
  const proto = LiveCatalog.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const mk = () => {
    const requestNow = vi.fn(async () => ({ titleId: 't', availability: { state: 'preparing' }, event: { step: 'searching' } }));
    const episodeStatus = vi.fn(async () => ({ titleId: 't', availability: { state: 'preparing' }, event: { step: 'found' } }));
    const self = { requestOnce: new Coalescer(15_000), requestNow, episodeStatus };
    return { self, requestNow, episodeStatus };
  };
  const s = { userId: 'u1' };
  it('a double click / client retry 6 s later runs one Get; the second answer is the fresh status', async () => {
    const { self, requestNow, episodeStatus } = mk();
    const a = proto.request!.call(self, s, 'tmdb-tv-1', undefined, 'now', 'tmdbep-1-1-2');
    const b = proto.request!.call(self, s, 'tmdb-tv-1', undefined, 'now', 'tmdbep-1-1-2');
    await Promise.all([a, b]);
    expect(requestNow).toHaveBeenCalledTimes(1);
    expect(episodeStatus).toHaveBeenCalledTimes(1);
  });
  it('another person, another episode or another lane is a different request; forgetting (Ready / cancel) allows a new one', async () => {
    const { self, requestNow } = mk();
    await proto.request!.call(self, s, 'tmdb-tv-1', undefined, 'now', 'tmdbep-1-1-2');
    await proto.request!.call(self, { userId: 'u2' }, 'tmdb-tv-1', undefined, 'now', 'tmdbep-1-1-2');
    await proto.request!.call(self, s, 'tmdb-tv-1', undefined, 'now', 'tmdbep-1-1-3');
    await proto.request!.call(self, s, 'tmdb-tv-1', undefined, 'best', 'tmdbep-1-1-2');
    expect(requestNow).toHaveBeenCalledTimes(4);
    proto.forgetRequest!.call(self, 'u1', 'tmdb-tv-1', 'now', 'tmdbep-1-1-2');
    await proto.request!.call(self, s, 'tmdb-tv-1', undefined, 'now', 'tmdbep-1-1-2');
    expect(requestNow).toHaveBeenCalledTimes(5);
  });
});

describe('Researcher does not double-search', () => {
  const fakeArr = (running: boolean) => {
    const posts: unknown[] = [];
    const fetchImpl = (async (url: string, init?: { method?: string; body?: string }) => {
      const u = new URL(url);
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (init?.method === 'POST') { posts.push(JSON.parse(init.body!)); return ok({}); }
      if (u.pathname === '/api/v3/health') return ok([]);
      if (u.pathname === '/api/v3/episode') return ok([{ id: 103, monitored: true, airDateUtc: '2020-01-01T00:00:00Z' }]);
      if (u.pathname === '/api/v3/queue') return ok({ records: [] });
      if (u.pathname === '/api/v3/indexer') return ok([{ protocol: 'usenet', enableAutomaticSearch: true }]);
      if (u.pathname === '/api/v3/command') return ok(running ? [{ name: 'EpisodeSearch', status: 'started', body: { episodeIds: [103] } }] : []);
      return new Response('?', { status: 404 });
    }) as unknown as typeof fetch;
    return { posts, fetchImpl };
  };
  const cfg = { sonarr: E, minGapMs: 600_000, maxTries: 6, windowMs: 86_400_000 };

  it('the first status poll after a Get (which already searched) does not search again', async () => {
    const f = fakeArr(false);
    const r = new Researcher(cfg, f.fetchImpl);
    r.noteSearched('episodes', { seriesId: 7, episodeIds: [103] }); // what catalog.getEpisode does
    expect(await r.episodes(7, [103])).toBe('rate-limited');
    expect(f.posts).toHaveLength(0);
  });
  it('without the note, a search command that is still running blocks a second one; with neither, it searches', async () => {
    const running = fakeArr(true);
    expect(await new Researcher(cfg, running.fetchImpl).episodes(7, [103])).toBe('search-running');
    expect(running.posts).toHaveLength(0);
    const idle = fakeArr(false);
    expect(await new Researcher(cfg, idle.fetchImpl).episodes(7, [103])).toBe('searched');
    expect(idle.posts).toHaveLength(1);
  });
});
