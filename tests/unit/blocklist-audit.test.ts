import { describe, expect, it } from 'vitest';
import { BlocklistAuditor, MemoryRetryStore, blocklistRetryConfigFromEnv, releaseKey, type BlocklistRetryConfig } from '../../server/src/blocklist-audit';
import { FakeArr } from './pipeline-fakes';

const T0 = Date.parse('2026-11-02T08:00:00Z');
const MIN = 60_000;
const FF = 'fast-fail segment check failed: no regular files were successfully processed (all files failed validation)';

function setup(over: Partial<BlocklistRetryConfig> = {}, prober?: ConstructorParameters<typeof BlocklistAuditor>[1]['prober']) {
  let now = T0;
  const arr = new FakeArr(() => now);
  arr.episodes.set(11, { id: 11, seriesId: 1, seasonNumber: 1, episodeNumber: 11, monitored: true, hasFile: false, runtime: 22 });
  arr.movies.set(7, { id: 7, tmdbId: 700, monitored: true, hasFile: false });
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  const store = new MemoryRetryStore();
  const cfg = { ...blocklistRetryConfigFromEnv({}), ...over };
  const researched: string[] = [];
  const a = new BlocklistAuditor(cfg, {
    instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }, { name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }],
    store, fetchImpl: arr.fetch, now: () => now, prober,
    audit: { add: (e) => audits.push(e) },
    research: { movie: async (id) => (researched.push(`movie:${id}`), 'searched'), episodes: async (sid, ids) => (researched.push(`ep:${sid}:${ids}`), 'searched') },
  });
  const add = (id: number, o: Partial<{ title: string; msg: string; ageMin: number; ep: number[]; movie: number }> = {}) =>
    arr.blocklist.push({ id, sourceTitle: o.title ?? `Avatar.S01E11.AMZN.WEBRip.x265-${id}`, indexer: 'nzbgeek', message: o.msg ?? FF, date: new Date(T0 - (o.ageMin ?? 10) * MIN).toISOString(), ...(o.movie ? { movieId: o.movie } : { seriesId: 1, episodeIds: o.ep ?? [11] }) });
  return { a, arr, audits, store, add, researched, setNow: (t: number) => (now = t) };
}

describe('BlocklistAuditor', () => {
  it('config defaults are the documented ones and env overrides them', () => {
    const c = blocklistRetryConfigFromEnv({});
    expect([c.mode, c.everyMin, c.cooldownMs, c.maxRetries, c.perSweep]).toEqual(['on', 10, 5 * MIN, 1, 5]);
    const e = blocklistRetryConfigFromEnv({ BLOCKLIST_RETRY: 'dry', BLOCKLIST_RETRY_COOLDOWN_MIN: '1', BLOCKLIST_RETRY_PER_SWEEP: '2', BLOCKLIST_RETRY_MATCH: 'foo' });
    expect([e.mode, e.cooldownMs, e.perSweep, e.transient.test('xx FOO')]).toEqual(['dry', MIN, 2, true]);
    expect(blocklistRetryConfigFromEnv({ BLOCKLIST_RETRY_MATCH: '(' }).transient.test(FF)).toBe(true); // a bad regex falls back
  });

  it('un-blocklists a fast-fail release once, searches again, and audits it', async () => {
    const s = setup();
    s.add(5);
    const r = await s.a.sweep();
    expect(r.retried).toBe(1);
    expect(s.arr.blocklist).toHaveLength(0);
    expect(s.arr.calls).toContain('DELETE /api/v3/blocklist/5');
    expect(s.researched).toEqual(['ep:1:11']);
    expect(s.audits.map((x) => [x.action, x.detail?.outcome, x.detail?.n])).toEqual([['blocklist.retry', 'retried', 1]]);
    expect(s.store.get(releaseKey({ indexer: 'nzbgeek', sourceTitle: 'Avatar.S01E11.AMZN.WEBRip.x265-5' }))?.n).toBe(1);
  });

  it('the second failure of the same release stays blocklisted for good', async () => {
    const s = setup();
    s.add(5);
    await s.a.sweep();
    // the retry failed the same way: a NEW blocklist row for the same release
    s.add(6, { title: 'Avatar.S01E11.AMZN.WEBRip.x265-5' });
    const r = await s.a.sweep();
    expect(r.retried).toBe(0);
    expect(s.arr.blocklist.map((b) => b.id)).toEqual([6]);
    expect(s.arr.calls.filter((c) => c.startsWith('DELETE /api/v3/blocklist')).length).toBe(1);
  });

  it('waits for the cooldown, ignores old failures and hard / manual verdicts', async () => {
    const s = setup();
    s.add(1, { ageMin: 2 }); // too fresh
    s.add(2, { ageMin: 60 * 24 * 5 }); // too old
    s.add(3, { msg: 'Manually marked as failed' });
    s.add(4, { msg: 'fast-fail: missing articles 40/40' });
    s.add(5, { msg: 'Import failed: executable file found' });
    s.add(6, { msg: '' });
    const r = await s.a.sweep();
    expect(r.retried).toBe(0);
    expect(s.arr.blocklist).toHaveLength(6);
    s.setNow(T0 + 4 * MIN); // the fresh one has now cooled for 6 minutes
    expect((await s.a.sweep()).retried).toBe(1);
    expect(s.arr.blocklist.map((b) => b.id)).not.toContain(1);
  });

  it('only for wanted titles: a monitored episode without a file; not one that has its file or is unmonitored', async () => {
    const s = setup();
    s.arr.episodes.set(12, { id: 12, seriesId: 1, seasonNumber: 1, episodeNumber: 12, monitored: true, hasFile: true, runtime: 22 });
    s.arr.episodes.set(13, { id: 13, seriesId: 1, seasonNumber: 1, episodeNumber: 13, monitored: false, hasFile: false, runtime: 22 });
    s.add(1, { ep: [12] });
    s.add(2, { ep: [13] });
    s.add(3, { ep: [11] });
    const r = await s.a.sweep();
    expect(r.retried).toBe(1);
    expect(s.arr.blocklist.map((b) => b.id).sort()).toEqual([1, 2]);
    expect(s.researched).toEqual(['ep:1:11']);
  });

  it('works for Radarr movies too (search by TMDB id)', async () => {
    const s = setup();
    s.add(9, { movie: 7, title: 'Ocean.Waves.1993.1080p' });
    expect((await s.a.sweep()).retried).toBe(1);
    expect(s.researched).toEqual(['movie:700']);
  });

  it('rate limits: at most N per sweep, oldest first; the rest wait for the next sweep', async () => {
    const s = setup({ perSweep: 2 });
    for (let i = 1; i <= 5; i++) s.add(i, { ageMin: 10 + i });
    const r = await s.a.sweep();
    expect(r.retried).toBe(2);
    expect(s.arr.blocklist.map((b) => b.id).sort()).toEqual([1, 2, 3]); // ids 5 and 4 were the oldest
    expect((await s.a.sweep()).retried).toBe(2);
  });

  it('a prober that says the articles are gone keeps the release blocklisted and never asks again', async () => {
    const s = setup({}, { probe: async () => ({ sampled: 40, missing: 40 }) });
    s.add(5);
    expect((await s.a.sweep()).retried).toBe(0);
    expect(s.arr.blocklist).toHaveLength(1);
    expect(s.audits[0].detail?.outcome).toBe('dead');
    s.audits.length = 0;
    await s.a.sweep();
    expect(s.audits).toHaveLength(0);
    expect(s.arr.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('a prober that cannot tell (null) or finds the articles lets the retry go ahead', async () => {
    for (const p of [null, { sampled: 40, missing: 0 }]) {
      const s = setup({}, { probe: async () => p });
      s.add(5);
      expect((await s.a.sweep()).retried).toBe(1);
    }
  });

  it('dry mode only reports (once), off does nothing', async () => {
    const s = setup({ mode: 'dry' });
    s.add(5);
    await s.a.sweep();
    await s.a.sweep();
    expect(s.arr.blocklist).toHaveLength(1);
    expect(s.audits.map((x) => x.detail?.outcome)).toEqual(['dry']);
    const o = setup({ mode: 'off' });
    o.add(5);
    expect((await o.a.sweep()).skipped).toBe('off');
    expect(o.arr.calls).toHaveLength(0);
  });

  it('a failing DELETE gives the retry back; a failing search is recorded, the release is already free', async () => {
    const s = setup();
    s.add(5);
    s.arr.failRoute = /^DELETE \/api\/v3\/blocklist/;
    const r = await s.a.sweep();
    expect(r.retried).toBe(0);
    expect(r.results[0].outcome).toBe('error');
    s.arr.failRoute = undefined;
    expect((await s.a.sweep()).retried).toBe(1); // not burned
  });

  it('falls back to the arr search command when the Researcher is rate limited', async () => {
    const s = setup();
    const a2 = new BlocklistAuditor(s.a.cfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], store: new MemoryRetryStore(), fetchImpl: s.arr.fetch, now: () => T0, research: { movie: async () => 'rate-limited', episodes: async () => 'rate-limited' } });
    s.add(5);
    await a2.sweep();
    expect(s.arr.commands).toEqual([{ name: 'EpisodeSearch', episodeIds: [11] }]);
  });
});
