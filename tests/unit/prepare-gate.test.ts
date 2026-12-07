// The user-prepare gate, request coalescing and the background jobs that yield to a waiting person.
import { describe, expect, it, vi } from 'vitest';
import { Coalescer, PrepareGate } from '../../server/src/pipeline/prepare-gate';
import { BlocklistAuditor, blocklistRetryConfigFromEnv, MemoryRetryStore } from '../../server/src/pipeline/blocklist-audit';
import { Verifier, verifyConfigFromEnv } from '../../server/src/pipeline/verify';
import { Healer, healerConfigFromEnv } from '../../server/src/pipeline/healer';

describe('PrepareGate', () => {
  it('is busy between begin and end, and expires by itself', () => {
    let t = 0;
    const g = new PrepareGate(240_000, () => t);
    expect(g.busy()).toBe(false);
    g.begin('a');
    expect(g.busy()).toBe(true);
    g.end('a');
    expect(g.busy()).toBe(false);
    g.begin('b');
    t = 241_000;
    expect(g.busy()).toBe(false); // a forgotten tab never starves the jobs
  });
  it('idle() waits for the end of the request, and gives up at its deadline', async () => {
    let t = 0;
    const g = new PrepareGate(10 * 60_000, () => t);
    g.begin('a');
    const sleep = async (ms: number) => { t += ms; if (t >= 2_000) g.end('a'); };
    expect(await g.idle(5_000, sleep)).toBe(true);
    g.begin('b');
    expect(await g.idle(1_000, async (ms) => void (t += ms))).toBe(false);
  });
});

describe('Coalescer', () => {
  it('two requests for the same item inside the window run once; a failure is not remembered; the window opens after the first finishes', async () => {
    let t = 0;
    const c = new Coalescer<number>(15_000, () => t);
    const fn = vi.fn(async () => 1);
    const a = c.run('k', fn);
    t = 6_000;
    const b = c.run('k', fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(a.shared).toBe(false);
    expect(b.shared).toBe(true);
    await a.p;
    t = 6_000 + 14_000;
    expect(c.run('k', fn).shared).toBe(true); // 14 s after it finished
    t = 6_000 + 16_000;
    expect(c.run('k', fn).shared).toBe(false);
    expect(fn).toHaveBeenCalledTimes(2);
    const bad = vi.fn(async () => { throw new Error('x'); });
    const r1 = c.run('bad', bad);
    await r1.p.catch(() => undefined);
    await Promise.resolve();
    expect(c.run('bad', bad).shared).toBe(false);
  });

  it('a slow first request still absorbs a retry that arrives after the window', async () => {
    let t = 0;
    const c = new Coalescer<number>(15_000, () => t);
    let done!: () => void;
    const slow = vi.fn(() => new Promise<number>((r) => { done = () => r(1); }));
    c.run('k', slow);
    t = 40_000;
    expect(c.run('k', slow).shared).toBe(true);
    expect(slow).toHaveBeenCalledTimes(1);
    done();
  });
});

describe('background AltMount jobs yield while a person waits', () => {
  it('the blocklist auditor does not list, probe, un-blocklist or search while busy, and runs when idle', async () => {
    let busy = true;
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => { calls.push(String(url)); return new Response(JSON.stringify({ records: [] }), { status: 200 }); }) as unknown as typeof fetch;
    const a = new BlocklistAuditor(blocklistRetryConfigFromEnv({}), { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], store: new MemoryRetryStore(), fetchImpl, busy: () => busy });
    const r = await a.sweep();
    expect(r.skipped).toBe('user-prepare-active');
    expect(calls).toHaveLength(0);
    expect(a.counters.yielded).toBe(1);
    busy = false;
    const r2 = await a.sweep();
    expect(r2.skipped).toBeUndefined();
    expect(calls.length).toBeGreaterThan(0);
  });

  it('the post-import verifier and the healer sweep skip their tick while busy', async () => {
    const listFiles = vi.fn(async () => []);
    const v = new Verifier({ ...verifyConfigFromEnv({ VERIFY_MODE: 'dry' }) }, { listFiles, heal: async () => undefined, busy: () => true });
    expect((await v.sweep()).skipped).toBe('user-prepare-active');
    expect(listFiles).not.toHaveBeenCalled();
    const h = new Healer({ ...healerConfigFromEnv({ HEALER: 'on' }) }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], busy: () => true, fetchImpl: (async () => { throw new Error('must not be called'); }) as unknown as typeof fetch });
    expect((await h.sweep()).skipped).toBe('user-prepare-active');
  });

  it('a blocklisted release of a dead group is held (not un-blocklisted)', async () => {
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
      if (String(url).includes('/blocklist')) return new Response(JSON.stringify({ records: [{ id: 1, sourceTitle: 'A.S01E04-playWEB', message: 'fast-fail segment check failed', date: old, seriesId: 7, episodeIds: [104], indexer: 'NZBgeek' }] }), { status: 200 });
      return new Response(JSON.stringify({ id: 104, monitored: true, hasFile: false }), { status: 200 });
    }) as unknown as typeof fetch;
    const a = new BlocklistAuditor(blocklistRetryConfigFromEnv({}), { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], store: new MemoryRetryStore(), fetchImpl, holdRetry: () => 'group playweb is dead' });
    const r = await a.sweep();
    expect(r.retried).toBe(0);
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    expect(a.counters.held).toBe(1);
  });
});
