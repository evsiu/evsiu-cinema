// Resolve-ahead (server/src/pipeline/resolve-ahead.ts): search + triage only, then Play grabs the verified release with no search.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { ResolveAhead, resolveConfigFromEnv, type ResolveRequest } from '../../server/src/pipeline/resolve-ahead';
import { PROWLARR, SONARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); });
afterEach(async () => { await w.stop(); });

const budget = (resolveCap = 100) => new SharedIndexerBudget({ config: () => ({ total: 1000, consumers: { user: { priority: 0, reserve: 0, cap: 1000 }, research: { priority: 1, reserve: 0, cap: 1 }, heal: { priority: 1, reserve: 0, cap: 1 }, prober: { priority: 2, reserve: 0, cap: 1 }, audit: { priority: 2, reserve: 0, cap: 1 }, keeper: { priority: 2, reserve: 0, cap: 1 }, findable: { priority: 3, reserve: 0, cap: 1 }, resolve: { priority: 3, reserve: 0, cap: resolveCap }, canary: { priority: 3, reserve: 0, cap: 1 } } }) });
const REQ: ResolveRequest = { key: 'tv:5:1:3', profile: 'edison', reason: 'title-open', label: 'Avatar S01E03', query: { kind: 'tv', tvdbId: 99, season: 1, episode: 3 } };
const mk = (env: Record<string, string> = {}, resolveCap = 100) => {
  const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 600, afterMs: 100 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget(resolveCap) });
  const { triage } = w.triage();
  const audit: { action: string; detail?: Record<string, unknown> }[] = [];
  const r = new ResolveAhead({ ...resolveConfigFromEnv(env as never) }, { hedge, triage, audit: { add: (e) => audit.push(e) } });
  return { r, hedge, triage, audit };
};
const arrPostsOrWrites = () => w.calls.filter((c) => c.method !== 'GET' && c.host !== 'prowlarr:9696');

describe('resolve', () => {
  it('an indexer that was not asked is no "not found": the next look searches again, also when another source answered with nothing (26 Dec 2026)', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    let held = true;
    const b = budget();
    const take = b.take.bind(b);
    b.take = ((...a: Parameters<typeof take>) => (held ? { ok: false } : take(...a))) as typeof b.take;
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 600, afterMs: 100 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: b });
    hedge.addSource({ id: -1, name: 'Spotnet', search: async () => [] });
    const r = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: w.triage().triage });
    expect(await r.resolve(REQ)).toMatchObject({ action: 'skipped', why: 'indexer budget' });
    held = false;
    expect((await r.resolve(REQ)).action).toBe('resolved');
  });

  it('a background ask (next episode on a Home left open) reuses its answer for 2 h; a title opened by hand after 20 min', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    let t = 1_000_000;
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 600, afterMs: 100 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const r = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: w.triage().triage, now: () => t });
    const bg = { ...REQ, reason: 'next-episode' as const };
    expect((await r.resolve(bg)).action).toBe('resolved');
    t += 60 * 60_000;
    expect((await r.resolve(bg)).action).toBe('cached');
    expect(r.peek(bg.key)).toBe(true); // Play can still use it
    expect((await r.resolve(REQ)).action).toBe('resolved');
  });

  it('a background ask that finds nothing backs off (10, 20, 40 min ... up to 6 h); a title opened by hand keeps the flat 10 min (Percy Jackson S03E07, 11 Dec)', async () => {
    w.addIndexer(1, 'NZBgeek');
    let t = 1_000_000;
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 600, afterMs: 100 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const r = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: w.triage().triage, now: () => t });
    const bg = { ...REQ, reason: 'next-episode' as const };
    const min = 60_000;
    expect((await r.resolve(bg)).action).toBe('none'); // nothing posted yet
    t += 11 * min;
    expect((await r.resolve(bg)).action).toBe('none'); // 2nd failure: next look in 20 min
    t += 11 * min;
    expect((await r.resolve(bg)).why).toBe('looked recently, nothing healthy');
    t += 10 * min;
    expect((await r.resolve(bg)).action).toBe('none'); // 3rd: 40 min
    t += 30 * min;
    expect((await r.resolve(bg)).action).toBe('skipped');
    for (let i = 0; i < 12; i++) { t += 6 * 60 * min + 1; await r.resolve(bg); } // many failures: capped at 6 h, never longer
    t += 6 * 60 * min + 1;
    expect((await r.resolve(bg)).action).toBe('none');
    const searchesBefore = w.prowlarrSearches.length;
    // a person opening the title is never made to wait out the background backoff beyond the flat 10 min
    t += 10 * min + 1;
    expect((await r.resolve(REQ)).action).toBe('none');
    expect(w.prowlarrSearches.length).toBeGreaterThan(searchesBefore);
    // once a copy exists and is found, the run resets
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    t += 6 * 60 * min + 1;
    expect((await r.resolve(bg)).action).toBe('resolved');
    r.take(bg.key);
  });

  it('finds and verifies a release by ID and writes nothing: no grab, no arr call at all', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-DEAD', indexerId: 1, allDead: true });
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    const { r, audit } = mk();
    const out = await r.resolve(REQ);
    expect(out.action).toBe('resolved');
    expect(out.pick?.title).toContain('GOOD');
    expect(out.ms).toBeLessThan(1500);
    expect(w.grabbed).toHaveLength(0);
    expect(w.calls.filter((c) => /sonarr|radarr/.test(c.host))).toHaveLength(0);
    expect(arrPostsOrWrites()).toHaveLength(0);
    expect(audit.map((a) => a.action)).toContain('resolve.ahead');
    // a second ask is answered from memory
    expect((await r.resolve(REQ)).action).toBe('cached');
    expect(w.prowlarrSearches).toHaveLength(1);
  });

  it('Play after resolve: the verified release is grabbed with NO arr search (the stage saved is the whole search + triage)', async () => {
    w.addIndexer(1, 'NZBgeek');
    const good = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    const { r, triage } = mk();
    await r.resolve(REQ);
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, resolved: r });
    const searchesBefore = w.callsTo('GET', '/api/v3/release').length;
    const t0 = Date.now();
    const out = await pf.searchAndGrab({ kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: REQ.label, season: 1, episode: 3, resolveKey: REQ.key, ids: { tvdbId: 99 } });
    expect(out).toMatchObject({ handled: true, action: 'grabbed', resolved: true, searchMs: 0 });
    expect(Date.now() - t0).toBeLessThan(400);
    expect(w.callsTo('GET', '/api/v3/release')).toHaveLength(searchesBefore);
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: good.guid, via: 'push' })]);
    // consumed: a second Play searches normally
    expect(r.peek(REQ.key)).toBe(false);
  });

  it('the arr rejects the resolved release: the normal search and triage follow', async () => {
    w.addIndexer(1, 'NZBgeek');
    const a = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-A', indexerId: 1 });
    const b = w.add(103, { title: 'Avatar.S01E03.720p.WEB-DL-B', indexerId: 1 });
    const { r, triage } = mk({ RESOLVE_KEEP: '1' });
    await r.resolve(REQ);
    w.pushRejects.add(a.guid);
    w.pushRejects.add(b.guid);
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, resolved: r });
    const out = await pf.searchAndGrab({ kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: REQ.label, season: 1, episode: 3, resolveKey: REQ.key, ids: { tvdbId: 99 } });
    // the first (resolved) push is rejected, then the arr's own list is searched: its releases are grabbed through /release (guid), not rejected
    expect(w.callsTo('GET', '/api/v3/release').length).toBeGreaterThanOrEqual(1);
    expect(out.resolved).toBeUndefined();
  });

  it('nothing healthy: honest "none", and the same item is not searched again for the cooldown', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p-DEAD', indexerId: 1, allDead: true });
    const { r } = mk();
    expect((await r.resolve(REQ)).action).toBe('none');
    const second = await r.resolve(REQ);
    expect(second.action).toBe('skipped');
    expect(w.prowlarrSearches).toHaveLength(1);
  });
});

describe('guard rails', () => {
  it('per-profile rate limit: 6 a minute by default, another profile unaffected', async () => {
    w.addIndexer(1, 'NZBgeek');
    const { r } = mk({ RESOLVE_PER_PROFILE_MIN: '2' });
    const res = [];
    for (let i = 0; i < 4; i++) res.push((await r.resolve({ ...REQ, key: `tv:5:1:${10 + i}`, query: { ...REQ.query, episode: 10 + i } })).action);
    expect(res.filter((x) => x === 'skipped')).toHaveLength(2);
    expect(r.counters.rateLimited).toBe(2);
    expect((await r.resolve({ ...REQ, profile: 'other', key: 'tv:9:1:1' })).action).not.toBe('skipped');
  });

  it('kill switch: off does nothing, dry only audits', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p-A', indexerId: 1 });
    const off = mk({ RESOLVE_AHEAD: 'off' });
    expect((await off.r.resolve(REQ)).action).toBe('skipped');
    const dry = mk({ RESOLVE_AHEAD: 'dry' });
    expect((await dry.r.resolve(REQ)).action).toBe('dry');
    expect(dry.audit.map((a) => a.action)).toEqual(['resolve.ahead.dry']);
    expect(w.prowlarrSearches).toHaveLength(0);
  });

  it('the resolve budget caps indexer spend: when the consumer is exhausted nothing is searched, user searches are unaffected', async () => {
    w.addIndexer(1, 'NZBgeek'); w.addIndexer(2, 'Crawler');
    w.add(103, { title: 'Avatar.S01E03.1080p-A', indexerId: 1 });
    const { r } = mk({}, 1);
    const out = await r.resolve(REQ);
    // 2 indexers, a cap of 1: one is asked, the other refused
    expect(w.prowlarrSearches).toHaveLength(1);
    expect(['resolved', 'none']).toContain(out.action);
    const out2 = await r.resolve({ ...REQ, key: 'tv:5:1:4', query: { ...REQ.query, episode: 4 } });
    expect(out2.action).toBe('skipped');
    expect(out2.why).toBe('indexer budget');
    expect(w.prowlarrSearches).toHaveLength(1);
  });

  it('concurrent resolves of one item share a single search; in-flight cap', async () => {
    w.addIndexer(1, 'NZBgeek', { delayMs: 150 });
    w.add(103, { title: 'Avatar.S01E03.1080p-A', indexerId: 1 });
    const { r } = mk({ RESOLVE_MAX_INFLIGHT: '1' });
    const [a, b, c] = await Promise.all([r.resolve(REQ), r.resolve(REQ), r.resolve({ ...REQ, key: 'tv:5:1:7', query: { ...REQ.query, episode: 7 } })]);
    expect(a.action).toBe('resolved');
    expect(b.action).toBe('resolved');
    expect(c).toMatchObject({ action: 'skipped', why: 'busy' });
    expect(w.prowlarrSearches).toHaveLength(1);
  });

  it('without Prowlarr or triage it is skipped quietly (fails open)', async () => {
    const r = new ResolveAhead(resolveConfigFromEnv({} as never), {});
    expect(r.enabled).toBe(false);
    expect((await r.resolve(REQ)).action).toBe('skipped');
  });
});

describe('resolve: quality first and Play waiting for a running resolve (10 Dec 2026)', () => {
  const MOVIE: ResolveRequest = { key: 'movie:929590', profile: 'edison', reason: 'play-focus', label: 'Civil War (2024)', query: { kind: 'movie', tmdbId: 929590 } };

  it('a film whose fast indexers have no 4K waits for the slow indexer that has it', async () => {
    w.addIndexer(1, 'Fast');
    w.addIndexer(2, 'Slow', { delayMs: 900 });
    w.add(500, { title: 'Civil.War.2024.1080p.WEB-DL.DDP5.1-FAST', indexerId: 1 });
    w.add(500, { title: 'Civil.War.2024.2160p.WEB-DL.DDP5.1.DV.HDR-SLOW', indexerId: 2 });
    const { r } = mk();
    const out = await r.resolve(MOVIE);
    expect(out.action).toBe('resolved');
    expect(out.pick?.title).toContain('2160p');
  });

  it('a film with no 4K in the ID search remembers nothing: Play runs the full search rather than grab a lesser copy', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(500, { title: 'Civil.War.2024.1080p.WEB-DL.DDP5.1-ONLY', indexerId: 1 });
    const { r } = mk();
    const out = await r.resolve(MOVIE);
    expect(out.action).toBe('none');
    expect(out.why).toContain('2160p');
    expect(r.peek(MOVIE.key)).toBe(false);
  });

  it('pressed Play: the early resolve is paid from the person\'s share, so a spent resolve share does not stop it', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    const { r } = mk({}, 0);
    expect((await r.resolve({ ...REQ, key: 'tv:5:1:9' })).action).toBe('skipped');
    expect((await r.resolve({ ...REQ, consumer: 'user' })).action).toBe('resolved');
  });

  it('Play while the resolve is still searching waits for it: one indexer search, no arr search, the verified copy is grabbed', async () => {
    w.addIndexer(1, 'NZBgeek', { delayMs: 300 });
    const good = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD', indexerId: 1 });
    const { r, triage } = mk();
    const running = r.resolve(REQ);
    expect(r.pending(REQ.key)).toBeDefined();
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, resolved: r });
    const searchesBefore = w.callsTo('GET', '/api/v3/release').length;
    const out = await pf.searchAndGrab({ kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: REQ.label, season: 1, episode: 3, resolveKey: REQ.key, ids: { tvdbId: 99 } });
    await running;
    expect(out).toMatchObject({ handled: true, action: 'grabbed', resolved: true });
    expect(w.callsTo('GET', '/api/v3/release')).toHaveLength(searchesBefore);
    expect(w.prowlarrSearches).toHaveLength(1);
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: good.guid })]);
  });
  it('a resolve still searching after the head start no longer holds Play: the own search runs alongside and grabs (Beetlejuice Beetlejuice, 10 Dec 2026: 8 s dead wait)', async () => {
    const good = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-GOOD' });
    const { triage } = w.triage();
    let done!: () => void;
    const slow = new Promise<void>((r) => { done = r; });
    const resolved = { take: () => undefined, pending: () => slow };
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0, resolveHeadStartMs: 200, resolveWaitMs: 8_000 };
    const audits: { action: string; detail?: Record<string, unknown> }[] = [];
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, resolved, audit: { add: (e) => void audits.push(e) } });
    const t0 = Date.now();
    const out = await pf.searchAndGrab({ kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: REQ.label, season: 1, episode: 3, resolveKey: REQ.key, ids: { tvdbId: 99 } });
    done();
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: good.guid })]);
    expect(audits.find((a) => a.action === 'release.prefilter.resolve-wait')?.detail).toMatchObject({ answered: false, ownSearch: true });
  });
});
