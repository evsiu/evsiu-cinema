// Fetch pipeline fixes from the 6 Dec 2026 NAS review (docs/notes/fetch-pipeline-2026-12.md). Each case replays what the NAS logged that day:
// a whole-show request grabbed S3E6 at 12:21:08, the person's own Get at 12:21:59 searched again, every result was the release already
// grabbed, the ladder noted "not found", and the screen said so until the episode imported at 12:22:37.
import { describe, expect, it } from 'vitest';
import { EpisodeGetter, firstEpisodeIdFor, pickQualityProfile, startEpisodeIdFor } from '../../server/src/pipeline/episodeget';
import { arrHasRelease } from '../../shared/prepare-stage';
import type { PrepareEvent } from '../../shared/types';

describe('a stale "not found" yields to a release the arr already has', () => {
  const ev = (o: Partial<PrepareEvent>): PrepareEvent => ({ step: 'searching', progress: 0.18, message: '', ...o });
  it('grabbed, queued, downloading, importing and verifying count; so do the found / mounted / library steps', () => {
    for (const stage of ['grabbed', 'queued', 'downloading', 'importing', 'verifying'] as const) expect(arrHasRelease(ev({ stage }))).toBe(true);
    for (const step of ['found', 'mounted', 'library'] as const) expect(arrHasRelease(ev({ step }))).toBe(true);
    for (const stageId of ['chosen', 'fetching', 'importing', 'library', 'verifying'] as const) expect(arrHasRelease(ev({ stageId }))).toBe(true);
  });
  it('a search, a failed copy, no releases or indexers down do not: the ladder verdict stands', () => {
    expect(arrHasRelease(ev({}))).toBe(false);
    for (const stage of ['searching', 'failed-download', 'no-releases', 'no-release', 'indexers-down', 'downloader-down', 'not-released', 'delayed'] as const) expect(arrHasRelease(ev({ stage }))).toBe(false);
    expect(arrHasRelease(ev({ stageId: 'searching' }))).toBe(false);
    expect(arrHasRelease(ev({ step: 'requested' }))).toBe(false);
  });
});

describe('Get of an episode that is already on its way does not search again', () => {
  const NOW = Date.now();
  function world(o: { queue?: Record<string, unknown>[]; history?: Record<string, unknown>[]; queueFails?: boolean }) {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${u.pathname}`);
      const j = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
      if (u.pathname === '/api/v3/series') return j([{ id: 25, tvdbId: 415151, title: 'Show' }]);
      if (u.pathname === '/api/v3/episode' && method === 'GET') return j([{ id: 1450, seriesId: 25, seasonNumber: 3, episodeNumber: 6, monitored: true, hasFile: false, airDateUtc: new Date(NOW - 86_400_000).toISOString() }]);
      if (u.pathname === '/api/v3/queue') return o.queueFails ? j({ message: 'boom' }, 500) : j({ records: o.queue ?? [] });
      if (u.pathname === '/api/v3/history/series') return j(o.history ?? []);
      return j({ id: 1 });
    }) as unknown as typeof fetch;
    return { calls, g: new EpisodeGetter({ now: { url: 'http://s', apiKey: 'k' } }, fetchImpl) };
  }
  const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

  it('a live queue row: no EpisodeSearch, reported in flight', async () => {
    const { calls, g } = world({ queue: [{ episodeId: 1450, seriesId: 25, status: 'downloading', trackedDownloadState: 'downloading' }] });
    const r = await g.getEpisode(415151, 3, 6);
    expect(r.inFlight).toBe(true);
    expect(calls).not.toContain('POST /api/v3/command');
  });
  it('a queue row of ANOTHER episode, or a failed row of this one: searched as before', async () => {
    for (const queue of [[{ episodeId: 1449, status: 'downloading' }], [{ episodeId: 1450, status: 'warning', trackedDownloadState: 'failedPending' }]]) {
      const { calls, g } = world({ queue });
      const r = await g.getEpisode(415151, 3, 6);
      expect(r.inFlight).toBeUndefined();
      expect(calls).toContain('POST /api/v3/command');
    }
  });
  it('grabbed seconds ago but not queued yet (the queue lags the grab): in flight', async () => {
    const { calls, g } = world({ history: [{ episodeId: 1450, eventType: 'grabbed', date: iso(20_000) }] });
    expect((await g.getEpisode(415151, 3, 6)).inFlight).toBe(true);
    expect(calls).not.toContain('POST /api/v3/command');
  });
  it('grabbed then failed, or grabbed over 2 minutes ago: searched', async () => {
    for (const history of [
      [{ episodeId: 1450, eventType: 'grabbed', date: iso(30_000) }, { episodeId: 1450, eventType: 'downloadFailed', date: iso(25_000) }],
      [{ episodeId: 1450, eventType: 'grabbed', date: iso(10 * 60_000) }],
    ]) {
      const { calls, g } = world({ history });
      expect((await g.getEpisode(415151, 3, 6)).inFlight).toBeUndefined();
      expect(calls).toContain('POST /api/v3/command');
    }
  });
  it('Sonarr does not answer the queue read: the normal search runs (never blocks a Get)', async () => {
    const { calls, g } = world({ queueFails: true });
    expect((await g.getEpisode(415151, 3, 6)).inFlight).toBeUndefined();
    expect(calls).toContain('POST /api/v3/command');
  });
});

describe('a whole-show request puts the episode this profile will watch first, not always S1E1', () => {
  const sizes = new Map([[0, 3], [1, 8], [2, 8], [3, 8]]);
  const row = (season: number, episode: number, played: boolean, at: number) => ({ season, episode, played, updatedAt: at });
  it('nothing watched: the first episode of the asked seasons (the old rule)', () => {
    expect(startEpisodeIdFor(9, 'all', [], sizes)).toBe(firstEpisodeIdFor(9, 'all'));
    expect(startEpisodeIdFor(9, [2, 3], [], sizes)).toBe('tmdbep-9-2-1');
  });
  it('half-watched episode: that episode; a finished one: the next', () => {
    expect(startEpisodeIdFor(9, 'all', [row(3, 4, true, 1), row(3, 5, false, 2)], sizes)).toBe('tmdbep-9-3-5');
    expect(startEpisodeIdFor(9, 'all', [row(3, 4, true, 1), row(3, 5, true, 2)], sizes)).toBe('tmdbep-9-3-6');
  });
  it('the most recent activity wins, whatever the order of the rows; specials are ignored', () => {
    expect(startEpisodeIdFor(9, 'all', [row(3, 5, true, 50), row(1, 2, true, 10), row(0, 1, false, 99)], sizes)).toBe('tmdbep-9-3-6');
  });
  it('a season finale played: E1 of the next season with episodes; the series finale: back to the start', () => {
    expect(startEpisodeIdFor(9, 'all', [row(2, 8, true, 1)], sizes)).toBe('tmdbep-9-3-1');
    expect(startEpisodeIdFor(9, 'all', [row(3, 8, true, 1)], sizes)).toBe('tmdbep-9-1-1');
  });
  it('season sizes unknown: the next number (Sonarr answers 404 if it does not exist, and the request goes out anyway)', () => {
    expect(startEpisodeIdFor(9, 'all', [row(2, 8, true, 1)])).toBe('tmdbep-9-2-9');
  });
  it('the pick is outside the asked seasons: the first asked season', () => {
    expect(startEpisodeIdFor(9, [1], [row(3, 5, false, 1)], sizes)).toBe('tmdbep-9-1-1');
    expect(startEpisodeIdFor(9, [3], [row(3, 5, false, 1)], sizes)).toBe('tmdbep-9-3-5');
  });
});

describe('a series the BFF adds to Sonarr gets the WEB-1080p profile', () => {
  it('WEB-1080p beats HD-1080p whatever order Sonarr lists them in; HD-1080p, then the first one, are the fallbacks', () => {
    const list = [{ id: 1, name: 'Any' }, { id: 4, name: 'HD-1080p' }, { id: 7, name: 'WEB-1080p' }, { id: 8, name: 'WEB-2160p' }];
    expect(pickQualityProfile(list)?.id).toBe(7);
    expect(pickQualityProfile([...list].reverse())?.id).toBe(7);
    expect(pickQualityProfile(list.filter((p) => p.id !== 7))?.id).toBe(4);
    expect(pickQualityProfile([{ id: 3, name: 'Custom' }])?.id).toBe(3);
    expect(pickQualityProfile([])).toBeUndefined();
  });
});
