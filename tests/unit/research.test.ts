import { describe, expect, it } from 'vitest';
import { queueRowFailed, Researcher, type ResearchConfig } from '../../server/src/pipeline/research';

const cfg: ResearchConfig = { radarr: { url: 'http://r', apiKey: 'k' }, sonarr: { url: 'http://s', apiKey: 'k' }, minGapMs: 600_000, maxTries: 3, windowMs: 86_400_000 };

function fake(opts: { queue?: unknown[]; indexers?: unknown[]; movie?: unknown; health?: { health: unknown[] }; history?: unknown[]; commands?: unknown[] } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}${init?.body ? ` ${init.body}` : ''}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/health') return j(opts.health?.health ?? []);
    if (u.pathname === '/api/v3/indexer') return j(opts.indexers ?? [{ protocol: 'usenet', enableAutomaticSearch: true }]);
    if (u.pathname === '/api/v3/queue') return j({ records: opts.queue ?? [] });
    if (u.pathname === '/api/v3/movie') return j([opts.movie ?? { id: 7, monitored: true, hasFile: false }]);
    if (u.pathname === '/api/v3/history/movie' || u.pathname === '/api/v3/history/series') return j(opts.history ?? []);
    if (u.pathname === '/api/v3/command' && (init?.method ?? 'GET') === 'GET') return j(opts.commands ?? []);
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
  it('with the app owning film search, a re-search runs the checked pick, never Radarr\'s unchecked MoviesSearch (Clayface, 11 Dec 2026)', async () => {
    const f = fake();
    const r = new Researcher(cfg, f.fetchImpl, () => 1_000_000);
    const asked: [number, number][] = [];
    r.movieSearch = async (tmdbId, arrId) => void asked.push([tmdbId, arrId]);
    expect(await r.movie(5)).toBe('searched');
    expect(asked).toEqual([[5, 7]]);
    expect(searches(f.calls)).toEqual([]);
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
  it('episodes with the checked-pick hook set: the hook gets the series and ids, Sonarr gets no unchecked EpisodeSearch (11 Dec 2026)', async () => {
    const f = fake();
    const r = new Researcher(cfg, f.fetchImpl);
    const asked: [number, number[]][] = [];
    r.episodeSearch = async (sid, ids) => void asked.push([sid, ids]);
    expect(await r.episodes(3, [4, 2, 9])).toBe('searched');
    expect(asked).toEqual([[3, [4, 2, 9]]]);
    expect(searches(f.calls)).toEqual([]);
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

describe('Researcher: arr health, persistence, show gate', () => {
  const down = { health: [{ source: 'IndexerSearchCheck', type: 'warning', message: 'All search-capable indexers are temporarily unavailable due to recent indexer errors' }] };
  it('does not search or spend a try while indexers / the download client are down, then searches once healthy', async () => {
    let t = 0;
    const h = { health: down.health as unknown[] };
    const f = fake({ health: h });
    const r = new Researcher(cfg, f.fetchImpl, () => t);
    for (let i = 0; i < 10; i++) {
      expect(await r.movie(5)).toBe('pipeline-down');
      t += 31_000;
    }
    expect(searches(f.calls)).toHaveLength(0);
    expect(r.skippedKeys()).toEqual(['movie:5']);
    expect(r.peek('movie:5')).toBe('ok'); // no try used
    h.health = [];
    t += 31_000;
    expect(await r.resume()).toBe(1);
    expect(searches(f.calls)).toHaveLength(1);
    expect(r.skippedKeys()).toEqual([]);
    h.health = [{ source: 'DownloadClientCheck', type: 'error', message: 'AltMount unavailable' }];
    t += 700_000;
    expect(await r.movie(5)).toBe('pipeline-down');
  });
  it('resume waits while still down', async () => {
    const f = fake({ health: down });
    const r = new Researcher(cfg, f.fetchImpl, () => 0);
    await r.movie(5);
    expect(await r.resume()).toBe(0);
    expect(r.skippedKeys()).toEqual(['movie:5']);
  });
  it('tries and skipped titles persist across a restart', async () => {
    const rows = new Map<string, { value: string; at: number }>();
    const store = { load: () => [...rows].map(([key, v]) => ({ key, ...v })), save: (k: string, value: string, at: number) => void rows.set(k, { value, at }) };
    let t = 1_000_000;
    const f = fake();
    const a = new Researcher(cfg, f.fetchImpl, () => t, store);
    expect(await a.movie(5)).toBe('searched');
    t += 601_000;
    expect(await a.movie(5)).toBe('searched');
    t += 601_000;
    expect(await a.movie(5)).toBe('searched');
    t += 601_000;
    const b = new Researcher(cfg, f.fetchImpl, () => t, store); // a deploy
    expect(await b.movie(5)).toBe('gave-up');
    const d = fake({ health: down });
    const c = new Researcher(cfg, d.fetchImpl, () => t, store);
    expect(await c.movie(6)).toBe('pipeline-down');
    expect(new Researcher(cfg, d.fetchImpl, () => t, store).skippedKeys()).toEqual(['movie:6']);
  });
  it('show(): the cheap gate comes before the series / episode fetch', async () => {
    let t = 0;
    const f = fake();
    const r = new Researcher(cfg, f.fetchImpl, () => t);
    await r.show(9);
    const fetched = f.calls.filter((c) => c.includes('/api/v3/series')).length;
    expect(fetched).toBe(1);
    for (let i = 0; i < 20; i++) {
      t += 4000;
      expect(await r.show(9)).toBe('rate-limited');
    }
    expect(f.calls.filter((c) => c.includes('/api/v3/series')).length).toBe(1);
  });

  it('does not search a film that something else grabbed minutes ago (the arr queue and hasFile lag the grab)', async () => {
    const t = Date.parse('2026-12-08T14:40:00Z');
    const f = fake({ history: [{ eventType: 'grabbed', date: '2026-12-08T14:39:51Z' }] });
    expect(await new Researcher(cfg, f.fetchImpl, () => t).movie(5)).toBe('downloading');
    expect(searches(f.calls)).toEqual([]);
    const old = fake({ history: [{ eventType: 'grabbed', date: '2026-12-08T13:00:00Z' }] });
    expect(await new Researcher(cfg, old.fetchImpl, () => t).movie(5)).toBe('searched');
  });

  it('does not send an EpisodeSearch while Sonarr runs a whole-series or season search of that show', async () => {
    const f = fake({ commands: [{ name: 'SeriesSearch', status: 'started', body: { seriesId: 3 } }] });
    expect(await new Researcher(cfg, f.fetchImpl).episodes(3, [1, 2])).toBe('search-running');
    const other = fake({ commands: [{ name: 'SeasonSearch', status: 'queued', body: { seriesId: 9, seasonNumber: 1 } }] });
    expect(await new Researcher(cfg, other.fetchImpl).episodes(3, [1, 2])).toBe('searched');
    const grabbed = fake({ history: [{ eventType: 'grabbed', date: new Date().toISOString(), episodeId: 2 }] });
    expect(await new Researcher(cfg, grabbed.fetchImpl).episodes(3, [1, 2])).toBe('downloading');
    const failedGrab = fake({ history: [{ eventType: 'grabbed', date: new Date().toISOString(), episodeId: 2, downloadId: 'x' }, { eventType: 'downloadFailed', date: new Date().toISOString(), episodeId: 2, downloadId: 'x' }] });
    expect(await new Researcher(cfg, failedGrab.fetchImpl).episodes(3, [1, 2])).toBe('searched');
  });
});
