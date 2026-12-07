import { describe, expect, it } from 'vitest';
import { IndexerKeeper, keeperConfigFromEnv, keeperGapMs } from '../../server/src/pipeline/indexer-keeper';
import { stageFromArr } from '../../shared/prepare-stage';

const cfg = { enabled: true, everySec: 180, minGapMs: 90_000, longTermGapMs: 3_600_000 };

function fakeArr(health: { source: string; type: string; message: string }[], failTest: string[] = []) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (path === '/api/v3/health') return json(health);
    if (path === '/api/v3/indexer') return json([{ id: 1, name: 'NZBgeek (Prowlarr)', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true }, { id: 2, name: 'Off', enableRss: false, enableAutomaticSearch: false, enableInteractiveSearch: false }, { id: 3, name: 'Usenet-Crawler (Prowlarr)', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true }]);
    if (path === '/api/v3/indexer/test') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string };
      return failTest.includes(body.name ?? '') ? new Response('429', { status: 429 }) : json({});
    }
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

describe('indexer keeper: named indexers and exponential spacing', () => {
  const inst = [{ name: 'sonarr', kind: 'sonarr' as const, e: { url: 'http://x', apiKey: 'k' } }];
  it('tests only the indexers named in the health message', async () => {
    const a = fakeArr([{ source: 'IndexerStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures: NZBgeek (Prowlarr)' }]);
    const k = new IndexerKeeper(cfg, { instances: inst, fetchImpl: a.fetchImpl, now: () => 10_000_000 });
    const r = await k.tick();
    expect(r[0]!.tested).toEqual(['NZBgeek (Prowlarr)']);
  });
  it('spaces a chronically failing indexer 90 s, 3 min, 9 min, 27 min, then 30 min, and resets on a clean health', async () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => keeperGapMs(90_000, n))).toEqual([90_000, 180_000, 540_000, 1_620_000, 1_800_000, 1_800_000]);
    let t = 10_000_000;
    const health = [{ source: 'IndexerStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures: Usenet-Crawler (Prowlarr)' }];
    const a = fakeArr(health, ['Usenet-Crawler (Prowlarr)']);
    const k = new IndexerKeeper(cfg, { instances: inst, fetchImpl: a.fetchImpl, now: () => t });
    const tests = () => a.calls.filter((c) => c.includes('indexer/test')).length;
    await k.tick();
    expect(tests()).toBe(1);
    t += 100_000; // 90 s would have passed, 3 min has not
    await k.tick();
    expect(tests()).toBe(1);
    t += 90_000;
    await k.tick();
    expect(tests()).toBe(2);
    t += 400_000; // < 9 min
    await k.tick();
    expect(tests()).toBe(2);
    t += 150_000;
    await k.tick();
    expect(tests()).toBe(3);
    // health goes clean (the fake serves the same array: mutate it), then a new incident starts at the short gap
    health.length = 0;
    await k.tick();
    health.push({ source: 'IndexerStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures: Usenet-Crawler (Prowlarr)' });
    t += 1000;
    await k.tick();
    expect(tests()).toBe(4);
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
