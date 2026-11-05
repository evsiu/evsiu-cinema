// Retention (pipeline phase 2, item 8): time-based short windows, a keep set every deletion path consults, and the seamless effect
// coming from a near-instant re-fetch (known-good release ledger) + the saved resume point - not from keeping files.
import { describe, expect, it } from 'vitest';
import { janitorPlan } from '../../shared/janitor-policy';
import { resumable, resumeCaption, type LedgerRow } from '../../shared/ledger';
import { keepOptionsFromEnv, keepSet, keptBy } from '../../shared/protect';
import { janitorConfigFromEnv } from '../../server/src/janitor';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv } from '../../server/src/release-prefilter';
import { ReleaseLedger } from '../../server/src/release-ledger';

const H = 3_600_000;
const NOW = Date.parse('2026-11-05T12:00:00Z');
const row = (o: Partial<LedgerRow> & Pick<LedgerRow, 'key' | 'kind'>): LedgerRow => ({ profile: 'edison', tmdb: 7, title: 'Quiet Harbor', positionSec: 0, durationSec: 6000, played: false, updatedAt: NOW, source: 'report', hidden: false, ...o });

describe('constants', () => {
  it('finished 2 h, idle 12 h since the last activity, unstarted 24 h after the import, next 1; all env-overridable', () => {
    expect(janitorConfigFromEnv({})).toMatchObject({ finishedGraceH: 2, idleDays: 0.5, unstartedDays: 1, nextEpisodes: 1 });
    expect(janitorConfigFromEnv({ JANITOR_FINISHED_GRACE_H: '3', JANITOR_IDLE_H: '24', JANITOR_UNSTARTED_H: '48', KEEP_NEXT_EPISODES: '2' })).toMatchObject({ finishedGraceH: 3, idleDays: 1, unstartedDays: 2, nextEpisodes: 2 });
    expect(keepOptionsFromEnv({})).toEqual({ activeDays: 0, abandonDays: 0.5, nextEpisodes: 1 });
    expect(keepOptionsFromEnv({ JANITOR_IDLE_H: '6' }).abandonDays).toBe(0.25);
  });
});

describe('evict -> re-request -> resumes at the saved position', () => {
  const movie = { app: 'radarr', arrId: 11, tmdbId: 7, title: 'Quiet Harbor', path: '/media/movies/Quiet Harbor (2025)', filePath: '/media/movies/Quiet Harbor (2025)/q.mkv', sizeBytes: 6e9, importedAt: NOW - 20 * H, downloading: false };
  const saved = row({ key: 'movie:tmdb:7', kind: 'movie', positionSec: 2400, updatedAt: NOW - 13 * H });

  it('the viewer stopped part-way 13 h ago: the film is due, the keep set no longer holds it, and the resume point is untouched', () => {
    const plan = janitorPlan([saved], [movie], [], { now: NOW, roots: ['/media/movies', '/media/tv'] });
    expect(plan.due.map((i) => i.action)).toEqual(['delete-movie']);
    expect(keepSet([saved], { now: NOW, ...keepOptionsFromEnv({}) })).toEqual([]);
    // an hour earlier it is still being held
    expect(keepSet([{ ...saved, updatedAt: NOW - H }], { now: NOW, ...keepOptionsFromEnv({}) })).toHaveLength(1);
    expect(janitorPlan([{ ...saved, updatedAt: NOW - 11 * H }], [movie], [], { now: NOW, roots: ['/media/movies'] }).due).toEqual([]);
    // evicting never writes the ledger: the row is exactly what it was, and it is still resumable
    expect(resumable(saved)).toBe(true);
    expect(resumeCaption(saved, false)).toBe('Resume · 60 min left · Get');
  });

  it('re-requesting it pushes the known-good release straight back (no search), so it is Ready fast; the ledger row resumes there', async () => {
    const calls: { method: string; path: string }[] = [];
    const fetchImpl = (async (url: string, init?: { method?: string }) => {
      const u = new URL(url);
      calls.push({ method: init?.method ?? 'GET', path: u.pathname });
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (u.pathname === '/api/v3/blocklist') return ok({ records: [] });
      if (u.pathname === '/api/v3/history/movie') return ok([{ id: 1, eventType: 'grabbed', movieId: 11, sourceTitle: 'Quiet.Harbor.2025.1080p-NTb', data: { downloadUrl: 'https://nzb/get?apikey=S', publishedDate: '2026-11-04T00:00:00Z' } }]);
      if (u.pathname === '/api/v3/history') return ok({ records: [] });
      if (u.pathname === '/api/v3/release/push') return ok([{ title: 'x', approved: true, rejected: false }]);
      return new Response('?', { status: 404 });
    }) as unknown as typeof fetch;
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const ledger = new ReleaseLedger({ enabled: true, ttlMs: 90 * 86_400_000, maxItems: 5000 } as never);
    ledger.markGood('radarr', 'tmdb:7', 'movie', 'Quiet.Harbor.2025.1080p-NTb', { src: 'verify', verified: true });
    const pf = new ReleasePrefilter(cfg, { fetchImpl, memory: new DeadReleaseMemory(cfg), ledger });
    const out = await pf.searchAndGrab({ kind: 'radarr', app: 'radarr', e: { url: 'http://r', apiKey: 'K' }, itemId: 11, label: 'Quiet Harbor (2025)', ledgerScope: 'tmdb:7' });
    expect(out).toMatchObject({ handled: true, via: 'ledger-push' });
    expect(calls.some((c) => c.path === '/api/v3/release' && c.method === 'GET')).toBe(false);
    // the saved row is what status / play use to resume: same position, nothing reset by the eviction
    expect(saved.positionSec).toBe(2400);
    expect(resumable(saved)).toBe(true);
  });
});

describe('the keep set holds only the viewer\'s place', () => {
  it('current episode + the single queued-next; an unrelated episode of the same show is not held', () => {
    const rows = [row({ key: 'ep:tmdb:9:s1e3', kind: 'episode', tmdb: 9, season: 1, episode: 3, positionSec: 600, updatedAt: NOW - H })];
    const set = keepSet(rows, { now: NOW, ...keepOptionsFromEnv({}), episodeCounts: { 'ep:tmdb:9': { 1: 8 } } });
    expect(keptBy(set, { kind: 'episode', tmdbId: 9, season: 1, episodes: [3] })).toBeTruthy();
    expect(keptBy(set, { kind: 'episode', tmdbId: 9, season: 1, episodes: [4] })).toBeTruthy();
    expect(keptBy(set, { kind: 'episode', tmdbId: 9, season: 1, episodes: [5] })).toBeUndefined();
    expect(keptBy(set, { kind: 'episode', tmdbId: 9, season: 1, episodes: [2] })).toBeUndefined();
  });
});
