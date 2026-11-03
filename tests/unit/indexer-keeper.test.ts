import { describe, expect, it } from 'vitest';
import { IndexerKeeper, keeperConfigFromEnv } from '../../server/src/indexer-keeper';
import { stageFromArr } from '../../shared/prepare-stage';

const cfg = { enabled: true, everySec: 180, minGapMs: 90_000, longTermGapMs: 3_600_000 };

function fakeArr(health: { source: string; type: string; message: string }[]) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (path === '/api/v3/health') return json(health);
    if (path === '/api/v3/indexer') return json([{ id: 1, name: 'NZBgeek (Prowlarr)', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true }, { id: 2, name: 'Off', enableRss: false, enableAutomaticSearch: false, enableInteractiveSearch: false }, { id: 3, name: 'Usenet-Crawler (Prowlarr)', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true }]);
    if (path === '/api/v3/indexer/test') return json({});
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('indexer keeper', () => {
  it('tests nothing while the arr is healthy', async () => {
    const a = fakeArr([]);
    const k = new IndexerKeeper(cfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://x', apiKey: 'k' } }], fetchImpl: a.fetchImpl });
    const r = await k.tick();
    expect(r[0]!.unavailable).toBe(false);
    expect(a.calls.filter((c) => c.includes('test'))).toHaveLength(0);
  });
  it('tests every enabled indexer when the back-off health warning shows, once per gap; long-term failing ones wait longer', async () => {
    let t = 10_000_000;
    const a = fakeArr([
      { source: 'IndexerSearchCheck', type: 'warning', message: 'All search-capable indexers are temporarily unavailable due to recent indexer errors' },
      { source: 'IndexerLongTermStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures for more than 6 hours: Usenet-Crawler (Prowlarr)' },
    ]);
    const k = new IndexerKeeper(cfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://x', apiKey: 'k' } }], fetchImpl: a.fetchImpl, now: () => t });
    const r1 = await k.tick();
    expect(r1[0]!.cleared).toEqual(['NZBgeek (Prowlarr)', 'Usenet-Crawler (Prowlarr)']);
    t += 60_000;
    const r2 = await k.tick();
    expect(r2[0]!.tested).toEqual([]); // inside the gap
    t += 40_000;
    const r3 = await k.tick();
    expect(r3[0]!.tested).toEqual(['NZBgeek (Prowlarr)']); // the long-term one waits an hour
  });
  it('env: INDEXER_KEEPER=off disables', () => {
    expect(keeperConfigFromEnv({ INDEXER_KEEPER: 'off' } as NodeJS.ProcessEnv).enabled).toBe(false);
  });
});

describe('prepare stage with arr indexers in back-off', () => {
  const snap = (health: { source: string; type: string; message: string }[]) => ({
    app: 'sonarr' as const, known: true, queue: [], history: [], episodeScoped: true,
    search: { name: 'EpisodeSearch', status: 'completed', message: 'Episode search completed. 0 reports downloaded.', queued: new Date(0).toISOString(), ended: new Date(0).toISOString() },
    health, now: Date.now(),
  });
  it('a completed 0-report search while indexers are in back-off is NOT "no release"', () => {
    const r = stageFromArr(snap([{ source: 'IndexerSearchCheck', type: 'warning', message: 'All search-capable indexers are temporarily unavailable due to recent indexer errors' }]));
    expect(r!.stage).toBe('indexers-down');
    expect(r!.message).toMatch(/not a missing title/);
  });
  it('the same search with healthy indexers is "no release"', () => {
    expect(stageFromArr(snap([]))!.stage).toBe('no-release');
  });
});
