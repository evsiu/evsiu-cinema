// Fast "no-release": when the arr has nothing acceptable left (every release blocklisted / failed the AltMount fast-fail check,
// or rejected by size / quality rules) the Preparing state must say so within ~30-40 s instead of "Searching indexers" forever.
import { describe, expect, it } from 'vitest';
import { ArrStatus } from '../../server/src/arr/arrstatus';
import { isNoRelease, stageFromArr, withStage, type ArrSnapshot } from '../../shared/prepare-stage';
import type { PrepareEvent } from '../../shared/types';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const snap = (o: Partial<ArrSnapshot> = {}): ArrSnapshot => ({ app: 'sonarr', known: true, episodeScoped: true, queue: [], history: [], health: [], now: NOW, ...o });
const search = (status: string, queuedAgo: number, endedAgo?: number, message = 'Episode search completed. 0 reports downloaded.') => ({ name: 'EpisodeSearch', status, queued: iso(queuedAgo), started: iso(queuedAgo), ended: endedAgo === undefined ? null : iso(endedAgo), message });

describe('no-release stage', () => {
  it('Avatar E11: grabbed, failed 9 s later (fast-fail), search over, nothing queued → after 30 s it is no-release, not "trying the next release"', () => {
    const history = [{ eventType: 'grabbed', date: iso(70_000), episodeId: 711 }, { eventType: 'downloadFailed', date: iso(61_000), episodeId: 711 }];
    const st = stageFromArr(snap({ history, search: search('completed', 75_000, 60_000) }))!;
    expect(st).toMatchObject({ stage: 'no-release', stalled: true });
    expect(st.message).toMatch(/not available right now/i);
    expect(isNoRelease(st.stage)).toBe(true);
  });

  it('right after the failure (< 30 s) it is still "trying the next release"; a running search keeps it searching', () => {
    const history = [{ eventType: 'grabbed', date: iso(20_000) }, { eventType: 'downloadFailed', date: iso(10_000) }];
    expect(stageFromArr(snap({ history, search: search('completed', 25_000, 9_000) }))!.stage).toBe('failed-download');
    expect(stageFromArr(snap({ history: [{ eventType: 'downloadFailed', date: iso(200_000) }, { eventType: 'downloadFailed', date: iso(100_000) }], search: search('started', 20_000, undefined, 'Searching indexers for [X]. 3 active indexers') }))!.stage).toBe('searching');
  });

  it('episode search completed with 0 reports → no-release (a movie / series keeps the older no-releases wording)', () => {
    const st = stageFromArr(snap({ search: search('completed', 90_000, 80_000) }))!;
    expect(st).toMatchObject({ stage: 'no-release', stalled: true });
    expect(stageFromArr(snap({ episodeScoped: false, app: 'radarr', search: { name: 'MoviesSearch', status: 'completed', queued: iso(90_000), ended: iso(80_000), message: 'Completed search for 1 movies. 0 reports downloaded.' } }))!.stage).toBe('no-releases');
    expect(isNoRelease('no-releases')).toBe(true);
    expect(isNoRelease('searching')).toBe(false);
  });

  it('a search that finished without a grab more than 30 s ago and no other news → no-release; a fresh one → still searching', () => {
    const quiet = search('completed', 120_000, 100_000, 'Episode search completed.');
    expect(stageFromArr(snap({ search: quiet }))!.stage).toBe('no-release');
    expect(stageFromArr(snap({ search: search('completed', 5_000, 3_000, 'Episode search completed.') }))!.stage).toBe('searching');
    expect(stageFromArr(snap({}))!.stage).toBe('searching');
  });

  it('something in the queue or a fresh grab always wins over no-release', () => {
    expect(stageFromArr(snap({ queue: [{ status: 'downloading', trackedDownloadState: 'downloading', size: 10, sizeleft: 5 }], search: search('completed', 90_000, 80_000) }))!.stage).toBe('downloading');
    expect(stageFromArr(snap({ history: [{ eventType: 'grabbed', date: iso(10_000) }], search: search('completed', 20_000, 15_000, 'Episode search completed. 1 reports downloaded.') }))!.stage).toBe('grabbed');
  });

  it('withStage keeps the step "searching" (never failed: polling goes on and a later grab moves it forward) and carries the stage', () => {
    const ev: PrepareEvent = { step: 'searching', progress: 0.18, message: 'Searching indexers' };
    const out = withStage(ev, stageFromArr(snap({ search: search('completed', 90_000, 80_000) })));
    expect(out).toMatchObject({ step: 'searching', stage: 'no-release', stalled: true });
  });
});

// ---------------- the episode-scoped snapshot ----------------
function sonarr(state: { commands: unknown[]; history: unknown[]; queue?: unknown[] }) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/series') return j([{ id: 1, tmdbId: 246, tvdbId: 5 }]);
    if (u.pathname === '/api/v3/episode') return j([{ id: 710, seasonNumber: 1, episodeNumber: 10 }, { id: 711, seasonNumber: 1, episodeNumber: 11 }]);
    if (u.pathname === '/api/v3/queue') return j({ records: state.queue ?? [] });
    if (u.pathname === '/api/v3/history/series') return j(state.history);
    if (u.pathname === '/api/v3/command') return j(state.commands);
    return j([]);
  }) as unknown as typeof fetch;
  return { calls, arr: new ArrStatus({ sonarr: { url: 'http://s', apiKey: 'k' } }, fetchImpl, () => NOW) };
}

describe('ArrStatus episode snapshot', () => {
  it('sees the EpisodeSearch (body.episodeIds) and only this episode’s history / queue', async () => {
    const s = sonarr({
      commands: [{ id: 1, name: 'EpisodeSearch', status: 'completed', queued: iso(90_000), ended: iso(80_000), message: 'Episode search completed. 0 reports downloaded.', body: { episodeIds: [711] } }, { id: 2, name: 'EpisodeSearch', status: 'started', queued: iso(1000), body: { episodeIds: [710] } }],
      history: [{ id: 5, eventType: 'downloadFailed', date: iso(70_000), episodeId: 711 }, { id: 4, eventType: 'grabbed', date: iso(2000), episodeId: 710 }],
      queue: [{ episodeId: 710, status: 'downloading' }],
    });
    const snap = await s.arr.snapshot('tv', 246, 'now', { season: 1, episode: 11 });
    expect(snap).toMatchObject({ episodeScoped: true, queue: [], search: { id: 1 } });
    expect(snap!.history.map((h) => h.eventType)).toEqual(['downloadFailed']);
    expect(stageFromArr(snap!)!.stage).toBe('no-release');
    expect(s.calls.some((c) => c.startsWith('/api/v3/history/series') && c.includes('seasonNumber=1'))).toBe(true);
  });

  it('without an episode it is the old series-wide view', async () => {
    const s = sonarr({ commands: [], history: [] });
    const snap = await s.arr.snapshot('tv', 246);
    expect(snap!.episodeScoped).toBeUndefined();
    expect(s.calls.some((c) => c.startsWith('/api/v3/episode'))).toBe(false);
  });
});
