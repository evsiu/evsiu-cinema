import { describe, expect, it } from 'vitest';
import { queueRowFailed, Researcher, type ResearchConfig } from '../../server/src/research';

const cfg: ResearchConfig = { radarr: { url: 'http://r', apiKey: 'k' }, sonarr: { url: 'http://s', apiKey: 'k' }, minGapMs: 600_000, maxTries: 3, windowMs: 86_400_000 };

function fake(opts: { queue?: unknown[]; indexers?: unknown[]; movie?: unknown } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}${init?.body ? ` ${init.body}` : ''}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/indexer') return j(opts.indexers ?? [{ protocol: 'usenet', enableAutomaticSearch: true }]);
    if (u.pathname === '/api/v3/queue') return j({ records: opts.queue ?? [] });
    if (u.pathname === '/api/v3/movie') return j([opts.movie ?? { id: 7, monitored: true, hasFile: false }]);
    return j({});
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const searches = (calls: string[]) => calls.filter((c) => c.startsWith('POST /api/v3/command'));

describe('Researcher', () => {
  it('searches a wanted film once, then at most every 10 minutes', async () => {
    let t = 1_000_000;
    const f = fake();
    const r = new Researcher(cfg, f.fetchImpl, () => t);
    expect(await r.movie(5)).toBe('searched');
    expect(await r.movie(5)).toBe('rate-limited');
    t += 599_000;
    expect(await r.movie(5)).toBe('rate-limited');
    t += 2_000;
    expect(await r.movie(5)).toBe('searched');
    expect(searches(f.calls)).toEqual(['POST /api/v3/command {"name":"MoviesSearch","movieIds":[7]}', 'POST /api/v3/command {"name":"MoviesSearch","movieIds":[7]}']);
  });
  it('stops after maxTries within the window and starts again after it', async () => {
    let t = 0;
    const f = fake();
    const r = new Researcher(cfg, f.fetchImpl, () => t);
    for (let i = 0; i < 3; i++) {
      expect(await r.movie(5)).toBe('searched');
      t += 601_000;
    }
    expect(await r.movie(5)).toBe('gave-up');
    t += 86_400_000;
    expect(await r.movie(5)).toBe('searched');
    expect(searches(f.calls)).toHaveLength(4);
  });
  it('does not search a film that is downloading, has a file, or is unmonitored', async () => {
    const dl = fake({ queue: [{ id: 1, movieId: 7, status: 'downloading', trackedDownloadState: 'downloading' }] });
    expect(await new Researcher(cfg, dl.fetchImpl).movie(5)).toBe('downloading');
    expect(searches(dl.calls)).toHaveLength(0);
    const has = fake({ movie: { id: 7, monitored: true, hasFile: true } });
    expect(await new Researcher(cfg, has.fetchImpl).movie(5)).toBe('not-wanted');
    const off = fake({ movie: { id: 7, monitored: false, hasFile: false } });
    expect(await new Researcher(cfg, off.fetchImpl).movie(5)).toBe('not-wanted');
    expect(searches(has.calls).length + searches(off.calls).length).toBe(0);
  });
  it('a release that failed validation is blocklisted and removed, then the title is searched again', async () => {
    const f = fake({ queue: [{ id: 41, movieId: 7, status: 'completed', trackedDownloadStatus: 'error', trackedDownloadState: 'importBlocked', errorMessage: 'AltMount validation failed: missing articles' }] });
    const r = new Researcher(cfg, f.fetchImpl);
    expect(await r.movie(5)).toBe('searched');
    expect(f.calls).toContain('DELETE /api/v3/queue/41?removeFromClient=true&blocklist=true&skipRedownload=true');
    expect(searches(f.calls)).toHaveLength(1);
  });
  it('never searches when a torrent indexer is enabled (or the indexer list is unreadable)', async () => {
    const f = fake({ indexers: [{ protocol: 'usenet', enableAutomaticSearch: true }, { protocol: 'torrent', enableAutomaticSearch: true }] });
    expect(await new Researcher(cfg, f.fetchImpl).movie(5)).toBe('not-usenet');
    expect(searches(f.calls)).toHaveLength(0);
    const bad = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
    expect(await new Researcher(cfg, bad).movie(5)).toBe('error');
  });
  it('a torrent indexer that is disabled for search does not block', async () => {
    const f = fake({ indexers: [{ protocol: 'torrent', enableAutomaticSearch: false, enableInteractiveSearch: false }] });
    expect(await new Researcher(cfg, f.fetchImpl).movie(5)).toBe('searched');
  });
  it('episodes: one EpisodeSearch for at most 5 ids, only this series\' queue rows count', async () => {
    const f = fake({ queue: [{ id: 2, seriesId: 99, episodeId: 1, status: 'downloading' }] });
    const r = new Researcher(cfg, f.fetchImpl);
    expect(await r.episodes(3, [1, 2, 3, 4, 5, 6, 7])).toBe('searched');
    expect(searches(f.calls)).toEqual(['POST /api/v3/command {"name":"EpisodeSearch","episodeIds":[1,2,3,4,5]}']);
    expect(await r.episodes(3, [])).toBe('not-wanted');
  });
  it('is off without an arr', async () => {
    expect(await new Researcher({ ...cfg, radarr: undefined }, fake().fetchImpl).movie(1)).toBe('off');
  });
  it('queueRowFailed', () => {
    expect(queueRowFailed({ id: 1, status: 'failed' })).toBe(true);
    expect(queueRowFailed({ id: 1, status: 'downloading', trackedDownloadState: 'downloading' })).toBe(false);
    expect(queueRowFailed({ id: 1, trackedDownloadState: 'importPending' })).toBe(false);
  });
});
