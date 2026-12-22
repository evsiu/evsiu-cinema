// Next-copy failover (grab-follow.ts): one dead copy must never end a request while other copies exist (10 Dec 2026, Dune: Part Two).
import { describe, expect, it } from 'vitest';
import { GrabFollower, decide, followConfigFromEnv, type FollowTarget, type HistoryRow } from '../../server/src/pipeline/grab-follow';
import { stageFromArr, type ArrSnapshot } from '../../shared/prepare-stage';

const T0 = Date.parse('2026-12-10T00:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

/** a Radarr / Sonarr that answers history for one item; tests push events into it */
class FakeArr {
  rows: HistoryRow[] = [];
  calls = 0;
  down = false;
  fetch = (async (url: string | URL) => {
    this.calls++;
    if (this.down) return new Response('nope', { status: 503 });
    const u = String(url);
    if (u.includes('/history/movie')) return new Response(JSON.stringify(this.rows));
    return new Response(JSON.stringify({ records: this.rows }));
  }) as unknown as typeof fetch;
}

function world(opts: { retry?: (n: number) => { grabbed: boolean; reason: string } | Promise<{ grabbed: boolean; reason: string }>; max?: number; landedMs?: number } = {}) {
  let now = T0;
  const arr = new FakeArr();
  const retries: number[] = [];
  const audits: string[] = [];
  const f = new GrabFollower({ enabled: true, pollMs: 1000, maxRetries: opts.max ?? 6, windowMs: 15 * 60_000, ...(opts.landedMs !== undefined ? { landedMs: opts.landedMs } : {}) }, {
    fetchImpl: arr.fetch,
    now: () => now,
    sleep: async (ms) => { now += ms; },
    retry: async (_t, n) => { retries.push(n); return opts.retry ? opts.retry(n) : { grabbed: true, reason: 'next copy grabbed' }; },
    audit: { add: (r: { action: string }) => void audits.push(r.action) } as never,
  });
  const target: FollowTarget = { key: 'tmdb-movie-693134|now|', kind: 'radarr', e: { url: 'http://radarr', apiKey: 'k' }, itemId: 72, label: 'Dune: Part Two' };
  return { arr, f, target, retries, audits, at: () => now, set: (t: number) => { now = t; } };
}

describe('decide (pure)', () => {
  it('waits on a grab, acts on a settled failure, stops on an import; ignores events from before the request', () => {
    const now = T0 + 10_000;
    expect(decide([], T0, now, 1500)).toBe('wait');
    expect(decide([{ eventType: 'grabbed', date: iso(T0 + 1000) }], T0, now, 1500)).toBe('wait');
    expect(decide([{ eventType: 'downloadFailed', date: iso(T0 + 2000) }, { eventType: 'grabbed', date: iso(T0 + 1000) }], T0, now, 1500)).toBe('failed');
    // a failure the arr may still answer with its own re-grab: not yet
    expect(decide([{ eventType: 'downloadFailed', date: iso(now - 200) }], T0, now, 1500)).toBe('wait');
    // the newest event is a new grab after the failure: the arr (or we) already moved on
    expect(decide([{ eventType: 'grabbed', date: iso(T0 + 3000) }, { eventType: 'downloadFailed', date: iso(T0 + 2000) }], T0, now, 1500)).toBe('wait');
    expect(decide([{ eventType: 'downloadFolderImported', date: iso(T0 + 4000) }], T0, now, 1500)).toBe('imported');
    // yesterday's 38 failures are not this request's
    expect(decide([{ eventType: 'downloadFailed', date: iso(T0 - 3_600_000) }], T0, now, 1500)).toBe('wait');
  });
});

describe('GrabFollower', () => {
  it('asks background reads to give way while it waits, for the first 3 minutes only', async () => {
    let now = T0;
    const asked: number[] = [];
    const f = new GrabFollower({ enabled: true, pollMs: 1000, maxRetries: 1, windowMs: 10 * 60_000 }, {
      fetchImpl: new FakeArr().fetch, now: () => now, sleep: async (ms) => { now += ms; },
      retry: async () => ({ grabbed: false, reason: '' }), onWaiting: () => asked.push(now - T0),
    });
    await f.follow({ key: 'k', kind: 'radarr', e: { url: 'http://radarr', apiKey: 'k' }, itemId: 1, label: 'x' });
    expect(asked[0]).toBe(0);
    expect(Math.max(...asked)).toBeLessThan(3 * 60_000);
    expect(now - T0).toBeGreaterThan(9 * 60_000);
  });

  it('Dune: the arr\'s own pick fails in seconds, the next live copy is grabbed at once, and the import ends the follow', async () => {
    const w = world({ retry: () => {
      // the retry grabbed the next copy; it imports a minute later
      w.arr.rows = [{ eventType: 'downloadFolderImported', date: iso(w.at() + 60_000) }, { eventType: 'grabbed', date: iso(w.at()) }, ...w.arr.rows];
      return { grabbed: true, reason: 'next copy grabbed' };
    } });
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 4000), sourceTitle: 'Dune.Part.Two.2024.4K.HDR.DV.2160p.WEB-DL.Ita.Eng.x265-NAHOM', data: { message: 'NZB validation failed' } }, { eventType: 'grabbed', date: iso(T0 + 1000) }];
    await w.f.follow(w.target, T0);
    expect(w.retries).toEqual([1]);
    expect(w.audits).toContain('grab.follow.retry');
    expect(w.audits).toContain('grab.follow.recovered');
    expect(w.f.counters).toMatchObject({ retries: 1, imported: 1, recovered: 1 });
    expect(w.f.active(w.target.key)).toBe(false);
  });

  it('the failure a retry answered never triggers a second retry while the new copy is still loading', async () => {
    let n = 0;
    const w = world({ retry: () => ({ grabbed: true, reason: 'x' }) });
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 2000) }];
    const p = w.f.follow(w.target, T0)!;
    // the arr's history still shows only that one failure for a while (the new grab lags): no second retry
    for (; n < 50; n++) await new Promise((r) => setTimeout(r, 0));
    w.f.stop(w.target.key);
    await p;
    expect(w.retries).toEqual([1]);
  });

  it('several dead copies in a row: each failure triggers the next try, up to GRAB_FOLLOW_MAX, then it stops (never a loop)', async () => {
    const w = world({ max: 3 });
    let t = T0 + 2000;
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(t) }];
    // every retry "grabs" another copy that fails a few seconds later
    const f2 = new GrabFollower({ enabled: true, pollMs: 1000, maxRetries: 3, windowMs: 15 * 60_000 }, {
      fetchImpl: w.arr.fetch,
      now: w.at,
      sleep: async (ms) => { w.set(w.at() + ms); },
      retry: async (_t, n) => { w.retries.push(n); t = w.at() + 3000; w.arr.rows = [{ eventType: 'downloadFailed', date: iso(t) }, ...w.arr.rows]; return { grabbed: true, reason: 'x' }; },
      audit: { add: (r: { action: string }) => void w.audits.push(r.action) } as never,
    });
    await f2.follow(w.target, T0);
    expect(w.retries).toEqual([1, 2, 3]);
    expect(w.audits.filter((a) => a === 'grab.follow.exhausted')).toHaveLength(1);
  });

  it('a follow that runs out tells the catalog once, so the status stops saying "Searching" while nothing searches (11 Dec 2026, Clayface)', async () => {
    const gave: string[] = [];
    // every allowed copy failed: a takedown
    let t = T0 + 2000;
    const w = world({ max: 2 });
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(t) }];
    const f2 = new GrabFollower({ enabled: true, pollMs: 1000, maxRetries: 2, windowMs: 15 * 60_000 }, {
      fetchImpl: w.arr.fetch, now: w.at, sleep: async (ms) => { w.set(w.at() + ms); },
      retry: async () => { t = w.at() + 3000; w.arr.rows = [{ eventType: 'downloadFailed', date: iso(t) }, ...w.arr.rows]; return { grabbed: true, reason: 'x' }; },
      onGiveUp: (tg, why) => void gave.push(`${tg.key}:${why}`),
    });
    await f2.follow(w.target, T0);
    expect(gave).toEqual(['tmdb-movie-693134|now|:exhausted']);
    // the retry found nothing to grab
    const gave2: string[] = [];
    const w2 = world();
    const f3 = new GrabFollower({ enabled: true, pollMs: 1000, maxRetries: 6, windowMs: 15 * 60_000 }, {
      fetchImpl: w2.arr.fetch, now: w2.at, sleep: async (ms) => { w2.set(w2.at() + ms); },
      retry: async () => ({ grabbed: false, reason: 'every candidate is gone from the provider' }),
      onGiveUp: (_tg, why, reason) => void gave2.push(`${why}:${reason}`),
    });
    w2.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 2000) }];
    await f3.follow(w2.target, T0);
    expect(gave2).toEqual(['nothing-left:every candidate is gone from the provider']);
    // a cancel before the end says nothing: nobody waits for it
    const gave3: string[] = [];
    const w3 = world();
    let f4!: GrabFollower;
    f4 = new GrabFollower({ enabled: true, pollMs: 1000, maxRetries: 6, windowMs: 15 * 60_000 }, {
      fetchImpl: w3.arr.fetch, now: w3.at, sleep: async (ms) => { w3.set(w3.at() + ms); },
      retry: async () => { f4.stop(w3.target.key); return { grabbed: false, reason: 'x' }; },
      onGiveUp: (_tg, why) => void gave3.push(why),
    });
    w3.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 2000) }];
    await f4.follow(w3.target, T0);
    expect(gave3).toEqual([]);
  });

  it('nothing usable left to grab: one retry, then the arr\'s own state speaks ("no copy") and the follow ends', async () => {
    const w = world({ retry: () => ({ grabbed: false, reason: 'every release checked is gone from the provider' }) });
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 2000) }];
    await w.f.follow(w.target, T0);
    expect(w.retries).toEqual([1]);
    expect(w.f.counters.exhausted).toBe(1);
  });

  it('is "active" only while a retry is being searched (the status must not say "No copy found" then)', async () => {
    let release!: () => void;
    const w = world({ retry: () => new Promise((r) => { release = () => r({ grabbed: false, reason: 'none' }); }) });
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 2000) }];
    const p = w.f.follow(w.target, T0)!;
    for (let i = 0; i < 20 && !w.f.active(w.target.key); i++) await new Promise((r) => setTimeout(r, 0));
    expect(w.f.active(w.target.key)).toBe(true);
    release();
    await p;
    expect(w.f.active(w.target.key)).toBe(false);
  });

  it('a cancel stops the follow before any retry; a second follow of the same key does not start a second loop', async () => {
    const w = world();
    w.arr.rows = [{ eventType: 'grabbed', date: iso(T0 + 1000) }];
    const p = w.f.follow(w.target, T0)!;
    expect(w.f.follow(w.target, T0)).toBeUndefined();
    expect(w.f.stopMatching((k) => k.startsWith('tmdb-movie-693134|'))).toBe(1);
    w.arr.rows = [{ eventType: 'downloadFailed', date: iso(T0 + 3000) }];
    await p;
    expect(w.retries).toEqual([]);
  });

  it('an arr that does not answer decides nothing; the window ends the follow', async () => {
    const w = world();
    w.arr.down = true;
    await w.f.follow(w.target, T0);
    expect(w.retries).toEqual([]);
    expect(w.f.counters.expired).toBe(1);
  });

  it('GRAB_FOLLOW=off / GRAB_FOLLOW_MAX=0 disable it; defaults are on, 2 s, 6 tries, 15 min', () => {
    expect(followConfigFromEnv({})).toEqual({ enabled: true, pollMs: 2000, fastPollMs: 500, fastForMs: 120_000, maxRetries: 6, windowMs: 15 * 60_000, landedMs: 30_000 });
    const off = new GrabFollower(followConfigFromEnv({ GRAB_FOLLOW: 'off' }), { retry: async () => ({ grabbed: true, reason: '' }) });
    expect(off.enabled).toBe(false);
    expect(new GrabFollower(followConfigFromEnv({ GRAB_FOLLOW_MAX: '0' }), { retry: async () => ({ grabbed: true, reason: '' }) }).enabled).toBe(false);
  });
});

describe('stageFromArr with a failover running', () => {
  const snap = (over: Partial<ArrSnapshot> = {}): ArrSnapshot => ({ app: 'radarr', known: true, queue: [], history: [{ eventType: 'grabbed', date: iso(T0) } as never, { eventType: 'downloadFailed', date: iso(T0 + 4000) } as never], search: { name: 'MoviesSearch', status: 'completed', queued: iso(T0 - 1000), ended: iso(T0 - 500) } as never, health: [], now: T0 + 60_000, ...over });
  it('without failover, a failed copy and nothing else becomes "no-release" after 30 s (the old Dune screen)', () => {
    expect(stageFromArr(snap())?.stage).toBe('no-release');
  });
  it('with failover running it says the next copy is being fetched, never "no copy"', () => {
    const r = stageFromArr(snap({ failover: true }));
    expect(r?.stage).toBe('searching');
    expect(r?.message).toMatch(/next one/);
  });
});

// ------------------------------------------------------------------ the pre-filter side of a failover
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type PrefilterOutcome, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';

describe('ReleasePrefilter.failover', () => {
  const pcfg = prefilterConfigFromEnv({});
  const REQ: PrefilterRequest = { kind: 'radarr', app: 'radarr', e: { url: 'http://radarr', apiKey: 'k' }, itemId: 72, label: 'Dune: Part Two', noteKey: 'tmdb-movie-693134|now|', background: true };
  function mk(history: () => unknown[], outcome: (req: PrefilterRequest) => PrefilterOutcome) {
    const posts: unknown[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === 'POST') { posts.push(JSON.parse(String(init.body))); return new Response('{}'); }
      if (u.includes('/history/movie')) return new Response(JSON.stringify(history()));
      return new Response('[]');
    }) as unknown as typeof fetch;
    const pf = new ReleasePrefilter(pcfg, { fetchImpl, memory: new DeadReleaseMemory(pcfg) });
    pf.wait = async () => undefined;
    const seen: PrefilterRequest[] = [];
    pf.searchAndGrab = async (req) => { seen.push(req); return outcome(req); };
    return { pf, seen, posts };
  }

  it('re-runs the request the person made, final (not background), counting only grabs made after the failure', async () => {
    const { pf, seen } = mk(() => [], () => ({ handled: true, action: 'grabbed', reason: 'skipped 1 release the provider no longer has' }));
    (pf as unknown as { reqs: Map<string, PrefilterRequest> }).reqs.set(REQ.noteKey!, REQ);
    const r = await pf.failover(REQ.noteKey!);
    expect(r.grabbed).toBe(true);
    expect(seen[0]).toMatchObject({ itemId: 72, background: false, noRetryMark: true });
    expect(seen[0]!.grabbedAfter).toBeTypeOf('number');
  });

  it('the copy that just failed (grabbed seconds ago by Radarr itself) does not count as "already downloading"', async () => {
    const failedGrabAt = Date.now() - 5_000;
    const { pf } = mk(() => [{ eventType: 'grabbed', date: new Date(failedGrabAt).toISOString(), sourceTitle: 'NAHOM' }], () => ({ handled: false, action: 'fallback', reason: '' }));
    expect(await pf.arrGrabbedSince({ ...REQ, startedAt: Date.now() })).toBe(true); // the old rule: anything in the last 30 s
    expect(await pf.arrGrabbedSince({ ...REQ, startedAt: Date.now(), grabbedAfter: Date.now() })).toBe(false);
  });

  it('nothing usable from our search: the arr\'s own search runs once and its new grab is waited for', async () => {
    let rows: unknown[] = [];
    const { pf, posts } = mk(() => rows, () => { setTimeout(() => { rows = [{ eventType: 'grabbed', date: new Date(Date.now() + 1000).toISOString(), sourceTitle: 'Other.Copy' }]; }, 0); return { handled: false, action: 'fallback', reason: 'every release checked is gone from the provider' }; });
    (pf as unknown as { reqs: Map<string, PrefilterRequest> }).reqs.set(REQ.noteKey!, REQ);
    let ticks = 0;
    pf.wait = async () => { ticks++; await new Promise((r) => setTimeout(r, 1)); };
    const r = await pf.failover(REQ.noteKey!);
    expect(posts).toEqual([{ name: 'MoviesSearch', movieIds: [72] }]);
    expect(r.grabbed).toBe(true);
    expect(ticks).toBeGreaterThan(0);
  });

  it('a request only remembered (its copy was already on its way, no search) can still fail over', async () => {
    const { pf, seen } = mk(() => [], () => ({ handled: true, action: 'grabbed', reason: 'next' }));
    pf.remember(REQ);
    expect(pf.requestOf(REQ.noteKey!)).toMatchObject({ itemId: 72 });
    expect((await pf.failover(REQ.noteKey!)).grabbed).toBe(true);
    expect(seen).toHaveLength(1);
    pf.remember({ ...REQ, noteKey: undefined, itemId: 9 }); // no key: nothing to remember it by
    expect(pf.requestOf('')).toBeUndefined();
  });

  it('a restarted BFF that no longer knows the request does nothing', async () => {
    const { pf } = mk(() => [], () => ({ handled: true, action: 'grabbed', reason: '' }));
    expect(await pf.failover('tmdb-movie-1|now|')).toEqual({ grabbed: false, reason: 'request unknown (restarted?)' });
  });

  describe('a grab that never lands (12 Dec 2026, Weathering with You: the indexer refused the NZB with 429, Radarr logged nothing)', () => {
    it('our grab with no history event after landedMs is treated as failed and the next copy is grabbed', async () => {
      const w = world({ landedMs: 30_000, retry: () => {
        w.arr.rows = [{ eventType: 'downloadFolderImported', date: iso(w.at() + 20_000) }, { eventType: 'grabbed', date: iso(w.at() + 1) }];
        return { grabbed: true, reason: 'next copy grabbed' };
      } });
      await w.f.follow({ ...w.target, expectGrabAt: T0 }, T0 - 15_000);
      expect(w.retries).toEqual([1]);
      expect(w.audits.filter((a) => a === 'grab.follow.not-landed')).toHaveLength(1);
      expect(w.audits).toContain('grab.follow.recovered');
      // the retry is not called before landedMs has passed
      expect(w.at() - T0).toBeGreaterThanOrEqual(30_000);
    });

    it('a grab that shows in the history is never second-guessed, however long the download takes', async () => {
      const w = world({ landedMs: 30_000 });
      w.arr.rows = [{ eventType: 'grabbed', date: iso(T0 + 500) }];
      const p = w.f.follow({ ...w.target, expectGrabAt: T0 }, T0 - 15_000)!;
      for (let i = 0; i < 200; i++) await new Promise((r) => setTimeout(r, 0));
      w.f.stop(w.target.key);
      await p;
      expect(w.retries).toEqual([]);
      expect(w.audits).not.toContain('grab.follow.not-landed');
    });

    it('without expectGrabAt (the arr searched, or nobody grabbed) silence is just waiting, as before', async () => {
      const w = world({ landedMs: 30_000 });
      const p = w.f.follow(w.target, T0)!;
      for (let i = 0; i < 200; i++) await new Promise((r) => setTimeout(r, 0));
      w.f.stop(w.target.key);
      await p;
      expect(w.retries).toEqual([]);
    });

    it('landedMs 0 turns the check off; the env default is 30 s', async () => {
      expect(followConfigFromEnv({}).landedMs).toBe(30_000);
      expect(followConfigFromEnv({ GRAB_FOLLOW_LANDED_SEC: '0' }).landedMs).toBe(0);
      const w = world({ landedMs: 0 });
      const p = w.f.follow({ ...w.target, expectGrabAt: T0 }, T0)!;
      for (let i = 0; i < 200; i++) await new Promise((r) => setTimeout(r, 0));
      w.f.stop(w.target.key);
      await p;
      expect(w.retries).toEqual([]);
    });
  });
});
