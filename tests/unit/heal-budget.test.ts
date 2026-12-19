process.env.BLOCKLIST_INDEXER_DAILY = '1000000';
import { beforeEach, describe, expect, it } from 'vitest';
import { BlocklistAuditor, MemoryHealNotes, MemoryRetryStore, blocklistRetryConfigFromEnv, classifyEntry, classifyHealReason, type ArticleProber, type BlocklistArr } from '../../server/src/pipeline/blocklist-audit';
import { Findable } from '../../server/src/catalog/findable';
import { Healer, type HealerConfig, type LibFile } from '../../server/src/pipeline/healer';
import { SharedIndexerBudget, budgetConfigFromEnv, resetSharedIndexerBudget, type BudgetStore } from '../../server/src/pipeline/indexer-budget';
import { MountDownError, MountGuard, type MountFs, type MountSentinel } from '../../server/src/pipeline/mount-guard';
import { NntpArticleProber } from '../../server/src/usenet/nntp-prober';
import { Verifier, verifyConfigFromEnv } from '../../server/src/pipeline/verify';
import { FakeArr } from './pipeline-fakes';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const DAY = 86_400_000;
const iso = (d: number) => new Date(NOW - d * DAY).toISOString();

beforeEach(() => resetSharedIndexerBudget(new SharedIndexerBudget({ now: () => NOW })));

// ---------------------------------------------------------------- A. mount sentinel
class FakeFs implements MountFs {
  dirs = new Map<string, string[]>();
  files = new Set<string>();
  hang = false;
  async readdir(p: string): Promise<string[]> {
    if (this.hang) return new Promise(() => undefined);
    const d = this.dirs.get(p);
    if (!d) throw Object.assign(new Error('not connected'), { code: 'ENOTCONN' });
    return d;
  }
  async stat(p: string): Promise<unknown> {
    if (!this.files.has(p)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return {};
  }
}

describe('MountGuard', () => {
  const mk = (fs: FakeFs, o: Record<string, unknown> = {}) => {
    let t = NOW;
    const g = new MountGuard({ roots: ['/mnt/remote'], fs, now: () => t, okTtlMs: 0, failTtlMs: 0, timeoutMs: 50, ...o });
    return { g, tick: (ms: number) => (t += ms) };
  };
  it('is healthy when the root lists and a last known good file still answers', async () => {
    const fs = new FakeFs();
    fs.dirs.set('/mnt/remote', ['movies']);
    fs.files.add('/mnt/remote/movies/a.mkv');
    const { g } = mk(fs);
    g.noteGood('/mnt/remote/movies/a.mkv');
    expect(await g.check()).toEqual({ ok: true });
  });
  it('fails on ENOTCONN, on an empty (unmounted) mountpoint, and on a hung listing', async () => {
    const fs = new FakeFs();
    const { g } = mk(fs);
    expect((await g.check()).reason).toMatch(/ENOTCONN/);
    fs.dirs.set('/mnt/remote', []);
    expect((await g.check()).reason).toMatch(/empty/);
    fs.dirs.set('/mnt/remote', ['x']);
    fs.hang = true;
    expect((await g.check()).reason).toMatch(/timed out/);
  });
  it('fails when the root lists but every last known good file is gone, but forgives one legitimately deleted file', async () => {
    const fs = new FakeFs();
    fs.dirs.set('/mnt/remote', ['x']);
    fs.files.add('/mnt/remote/a.mkv');
    fs.files.add('/mnt/remote/b.mkv');
    const { g } = mk(fs);
    g.noteGood('/mnt/remote/a.mkv');
    g.noteGood('/mnt/remote/b.mkv');
    fs.files.delete('/mnt/remote/a.mkv'); // deleted by a heal
    expect((await g.check()).ok).toBe(true);
    fs.files.delete('/mnt/remote/b.mkv');
    expect((await g.check()).reason).toMatch(/last known good/);
  });
  it('good paths older than 6 h expire so a library that was legitimately emptied cannot pin the sentinel down', async () => {
    const fs = new FakeFs();
    fs.dirs.set('/mnt/remote', ['x']);
    const { g, tick } = mk(fs);
    g.noteGood('/mnt/remote/gone.mkv');
    expect((await g.check()).ok).toBe(false);
    tick(7 * 3_600_000);
    expect((await g.check()).ok).toBe(true);
  });
});

// ---------------------------------------------------------------- A. healer
const hcfg: HealerConfig = { mode: 'on', intervalMin: 30, recentDays: 14, olderPerSweep: 0, confirmSec: 0, probeBytes: 1024, probeTimeoutMs: 1000, roots: ['/r'], pathMap: [], degradedMode: 'on' };

function arrFetch(opts: { slowDelete?: () => Promise<void>; episodeHasFile?: () => boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    calls.push(`${m} ${u.pathname}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/series') return j([{ id: 1, tmdbId: 99, title: 'Avatar', statistics: { episodeFileCount: 1 } }]);
    if (u.pathname === '/api/v3/episodefile' && m === 'GET') return j([{ id: 10, path: '/tv/a/e10.mkv', dateAdded: iso(1) }]);
    if (u.pathname === '/api/v3/episode') return j([{ id: 710, episodeFileId: 10, seasonNumber: 1, episodeNumber: 10 }]);
    if (u.pathname === '/api/v3/episode/710') return j({ id: 710, monitored: true, hasFile: opts.episodeHasFile?.() ?? false });
    if (u.pathname === '/api/v3/history' && m === 'GET') return j({ records: [{ id: 4, eventType: 'grabbed', episodeId: 710, sourceTitle: 'Avatar.S01E10.1080p' }] });
    if (m === 'DELETE') await opts.slowDelete?.();
    return j({});
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const file = (): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 1, tmdbId: 99, title: 'Avatar', fileId: 10, path: '/tv/a/e10.mkv', importedAt: NOW - DAY, episodeIds: [710], label: 'Avatar S01E10' });
const sentinel = (ok: boolean): MountSentinel & { good: string[]; calls: number } => {
  const s = { good: [] as string[], calls: 0, check: async () => (s.calls++, ok ? { ok: true } : { ok: false, reason: 'ENOTCONN' }), noteGood: (p: string) => void s.good.push(p) };
  return s;
};
const mkHealer = (o: { mount?: MountSentinel; probe?: (p: string) => Promise<{ ok: boolean; reason?: string }>; budget?: SharedIndexerBudget; slowDelete?: () => Promise<void>; notes?: MemoryHealNotes; episodeHasFile?: () => boolean } = {}) => {
  const a = arrFetch({ slowDelete: o.slowDelete, episodeHasFile: o.episodeHasFile });
  const h = new Healer(hcfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: a.fetchImpl, probe: o.probe, mount: o.mount, budget: o.budget, notes: o.notes, now: () => NOW, sleep: async () => undefined });
  return { h, calls: a.calls };
};

describe('A · a dead mount never deletes a healthy library', () => {
  it('a lone file whose read fails (a fresh library has < 5 files) is NOT healed while the sentinel is down, and no strike is counted', async () => {
    const { h, calls } = mkHealer({ mount: sentinel(false), probe: async () => ({ ok: false, reason: 'target missing' }) });
    const r = await h.sweep();
    expect(r.skipped).toMatch(/mount-down/);
    expect(r.outcomes).toEqual([]);
    expect(calls.some((c) => c.startsWith('DELETE') || c.includes('/history/failed') || c.includes('/command'))).toBe(false);
    expect((h as unknown as { strikes: Map<string, number> }).strikes.size).toBe(0);
  });
  it('the same failing file IS healed when the sentinel says the mount is fine (a real takedown)', async () => {
    const { h, calls } = mkHealer({ mount: sentinel(true), probe: async () => ({ ok: false, reason: 'short read at 33%' }) });
    const r = await h.sweep();
    expect(r.outcomes.map((o) => o.action)).toEqual(['healed']);
    expect(calls).toContain('DELETE /api/v3/episodefile/10');
  });
  it('heal() itself refuses (MountDownError) when the sentinel is down: verify and proven demotions are covered', async () => {
    const { h, calls } = mkHealer({ mount: sentinel(false) });
    await expect(h.heal(file(), 'verify:decode error')).rejects.toBeInstanceOf(MountDownError);
    expect(calls).toEqual([]);
  });
  it('heal() takes a per-file lock: two callers for the same file run the heal once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { h, calls } = mkHealer({ mount: sentinel(true), slowDelete: () => gate });
    const a = h.heal(file(), 'verify:x');
    const b = h.heal(file(), 'proven-demote');
    await new Promise((r) => setTimeout(r, 5));
    release();
    await Promise.all([a, b]);
    expect(calls.filter((c) => c.startsWith('DELETE')).length).toBe(1);
    expect(calls.filter((c) => c === 'POST /api/v3/command').length).toBe(1);
    // and after it finished a later heal runs again
    await h.heal(file(), 'again');
    expect(calls.filter((c) => c.startsWith('DELETE')).length).toBe(2);
  });
  it('a successful read tells the sentinel which file is known good', async () => {
    const s = sentinel(true);
    const { h } = mkHealer({ mount: s });
    // the default probe reads the real fs: an unreadable path is simply not noted
    await h.probe('/definitely/not/here.mkv');
    expect(s.good).toEqual([]);
  });
});

describe('A · verify does not act on or record failures while the mount is down', () => {
  it('mountOk=false leaves a failed file unhealed and unrecorded', async () => {
    const healed: string[] = [];
    const v = new Verifier({ ...verifyConfigFromEnv({ VERIFY_MODE: 'on' } as NodeJS.ProcessEnv), minAgeSec: 0, concurrency: 1 }, {
      listFiles: async () => [file()],
      heal: async (f) => void healed.push(f.path),
      mountOk: async () => false,
      runner: { probe: async () => ({ ok: false, reason: 'ffprobe: input/output error' }) } as never,
      now: () => NOW,
    });
    // verifyFile is driven through the real sweep; whatever the runner says, a hard failure must not heal
    v.verifyFile = async (f) => ({ path: f.path, size: 1, mtimeMs: 1, status: 'malware', reason: 'x', checkedAt: NOW, label: f.label, importedAt: f.importedAt });
    await v.sweep();
    expect(healed).toEqual([]);
    expect(v.records()).toEqual([]);
  });
});

describe('A · mount and provider faults are re-verifiable, never permanent hard facts', () => {
  it.each(['ENOTCONN', 'EIO', 'ENOENT', 'ETIMEDOUT', 'target missing', 'transport endpoint is not connected', 'stale file handle', 'Input/output error', 'timeout (x3)'])('%s → timeout class', (r) => {
    expect(classifyHealReason(r)).toBe('timeout');
  });
  it.each(['short read at 33%', 'empty file', 'degraded:12 missing', 'verify:decode error at 120s: invalid data', 'verify:malware'])('%s stays corrupt', (r) => {
    expect(classifyHealReason(r)).toBe('corrupt');
  });
  it('the heal note a mount-fault heal leaves makes the blocklist row verifiable again', async () => {
    const notes = new MemoryHealNotes();
    const { h } = mkHealer({ mount: sentinel(true), notes });
    await h.heal(file(), 'ENOTCONN');
    const cls = classifyEntry({ message: 'Manually marked as failed', sourceTitle: 'Avatar.S01E10.1080p' }, blocklistRetryConfigFromEnv({}), notes);
    expect(cls.verify).toBe(true);
  });
});

// ---------------------------------------------------------------- B. shared indexer budget
describe('B · SharedIndexerBudget', () => {
  const cfgOf = (total: number) => () => budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: String(total) } as NodeJS.ProcessEnv);
  it('defaults to 1500 a day and honours INDEXER_DAILY_TOTAL / INDEXER_CAP_*', () => {
    expect(budgetConfigFromEnv({} as NodeJS.ProcessEnv).total).toBe(1500);
    const c = budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '100', INDEXER_CAP_HEAL: '7' } as NodeJS.ProcessEnv);
    expect(c.total).toBe(100);
    expect(c.consumers.heal.cap).toBe(7);
  });
  it('findable is starved first: it stops at the 30 % reserve while heal and user still spend', () => {
    const b = new SharedIndexerBudget({ config: cfgOf(100), now: () => NOW });
    let f = 0;
    while (b.take('findable').ok) f++;
    expect(f).toBeLessThanOrEqual(27); // its own cap (27 % of the total)
    expect(b.stats().remaining).toBeGreaterThanOrEqual(30);
    // push use up with the prober and heal until only the reserve is left
    while (b.take('prober').ok);
    expect(b.take('heal').ok).toBe(true);
    expect(b.take('user').ok).toBe(true);
  });
  it('findable refuses once remaining would drop below 30 % even inside its own cap', () => {
    const b = new SharedIndexerBudget({ config: () => ({ ...budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '100' } as NodeJS.ProcessEnv) }), now: () => NOW });
    for (let i = 0; i < 65; i++) expect(b.take('user', 1, { at: NOW - 3_600_000 }).ok).toBe(true); // an hour ago: the activity window is over
    for (let i = 0; i < 5; i++) expect(b.take('findable').ok).toBe(true); // 30 left after the fifth
    const r = b.take('findable');
    expect(r).toMatchObject({ ok: false, reason: 'reserve' });
  });
  it('the total is a hard ceiling for everybody, including user, and is rolling over 24 h', () => {
    let t = NOW;
    const b = new SharedIndexerBudget({ config: cfgOf(10), now: () => t });
    for (let i = 0; i < 10; i++) expect(b.take('user').ok).toBe(true);
    expect(b.take('user')).toMatchObject({ ok: false, reason: 'total' });
    t += DAY + 1;
    expect(b.take('user').ok).toBe(true);
  });
  it('findable yields while a user search / heal is active', () => {
    let t = NOW;
    const b = new SharedIndexerBudget({ config: cfgOf(1000), now: () => t });
    expect(b.take('findable').ok).toBe(true);
    b.noteUserActivity(60_000);
    expect(b.take('findable')).toMatchObject({ ok: false, reason: 'yield' });
    expect(b.take('heal').ok).toBe(true);
    t += 61_000;
    expect(b.take('findable').ok).toBe(true);
    b.take('user'); // a user spend marks activity itself
    expect(b.take('findable').reason).toBe('yield');
  });
  it('survives a restart through the store', () => {
    const rows: { key: string; value: string; at: number }[] = [];
    const store: BudgetStore = { load: () => rows.slice(), save: (key, value, at) => void rows.push({ key, value, at }) };
    const a = new SharedIndexerBudget({ config: cfgOf(5), store, now: () => NOW });
    for (let i = 0; i < 5; i++) a.take('user');
    const b = new SharedIndexerBudget({ config: cfgOf(5), store, now: () => NOW });
    expect(b.take('user').ok).toBe(false);
    expect(b.stats().byConsumer.user).toBe(5);
  });
});

describe('B · Findable draws from the shared budget', () => {
  const prowlarr = (searches: URL[]) => (async (u: string) => {
    const url = new URL(u);
    if (url.pathname.endsWith('/indexerstatus')) return { ok: true, status: 200, json: async () => [] };
    if (url.pathname.endsWith('/indexer')) return { ok: true, status: 200, json: async () => [{ id: 2, name: 'The Pirate Bay', enable: true, protocol: 'torrent' }] };
    searches.push(url);
    return { ok: true, status: 200, json: async () => [] };
  }) as unknown as typeof fetch;
  const T = (n: number) => ({ kind: 'movie' as const, title: `Film ${n}`, year: 2020, tmdbId: n });

  it('every availability search is counted in the shared ledger as "findable"', async () => {
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '1000' } as NodeJS.ProcessEnv), now: () => NOW });
    const searches: URL[] = [];
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr(searches), 8, () => NOW, undefined, b);
    await fd.check(T(1));
    await fd.check(T(2));
    expect(searches).toHaveLength(2);
    expect(b.stats().byConsumer.findable).toBe(2);
  });
  it('does not search while the budget is below its 30 % reserve', async () => {
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '100' } as NodeJS.ProcessEnv), now: () => NOW });
    for (let i = 0; i < 75; i++) b.take('user', 1, { at: NOW - 3_600_000 });
    const searches: URL[] = [];
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr(searches), 8, () => NOW, undefined, b);
    expect(await fd.check(T(1))).toBeUndefined();
    expect(searches).toHaveLength(0);
  });
  it('hold() (a person is fetching a title) also makes the budget yield for the others', async () => {
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({} as NodeJS.ProcessEnv), now: () => NOW });
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr([]), 8, () => NOW, undefined, b);
    fd.hold(60_000);
    expect(b.userActive(NOW)).toBe(true);
  });
});

describe('B · the healer re-search is paid from the budget', () => {
  it('a spent budget defers the search (queued), the dead file is still dropped, and the next sweep sends it', async () => {
    let t = NOW;
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '10', INDEXER_CAP_HEAL: '1' } as NodeJS.ProcessEnv), now: () => t });
    b.take('heal'); // the heal cap (1) is already used
    const { h, calls } = mkHealer({ mount: sentinel(true), budget: b });
    await h.heal(file(), 'short read');
    expect(calls).toContain('DELETE /api/v3/episodefile/10');
    expect(calls).not.toContain('POST /api/v3/command');
    t += DAY + 1; // the allowance rolls over
    await h.sweep();
    expect(calls).toContain('POST /api/v3/command');
  });
  it('a deferred search is dropped when the episode has a file again by then (a search would grab an upgrade: another copy)', async () => {
    let t = NOW;
    let has = false;
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '10', INDEXER_CAP_HEAL: '1' } as NodeJS.ProcessEnv), now: () => t });
    b.take('heal');
    const { h, calls } = mkHealer({ mount: sentinel(true), budget: b, episodeHasFile: () => has, probe: async () => ({ ok: false, reason: 'target missing' }) });
    await h.heal(file(), 'short read');
    await h.heal(file(), 'short read');
    has = true; // fetched meanwhile (the person pressed Play)
    t += DAY + 1;
    await h.sweep();
    // the queued search was dropped; the one search sent is this sweep's own heal of the (fake) file it lists again
    expect(calls.filter((c) => c === 'POST /api/v3/command')).toHaveLength(1);
    expect(calls.indexOf('GET /api/v3/episode/710')).toBeLessThan(calls.indexOf('POST /api/v3/command'));
  });
  it('a heal search is counted as consumer "heal" and marks user activity', async () => {
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({} as NodeJS.ProcessEnv), now: () => NOW });
    const { h } = mkHealer({ mount: sentinel(true), budget: b });
    await h.heal(file(), 'short read');
    expect(b.stats().byConsumer.heal).toBe(1);
    expect(b.userActive(NOW)).toBe(true);
  });
});

// ---------------------------------------------------------------- C. prober precheck + alive-then-failed
describe('C · the prober checks the provider before it spends an indexer request', () => {
  const entry = { id: 1, sourceTitle: 'Show.S01E01.x', indexer: 'nzbgeek', seriesId: 1, episodeIds: [11] };
  const arr: BlocklistArr = { name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } };
  it('a provider outage skips the probe: no fetch at all (no NZB grab)', async () => {
    let fetches = 0;
    const p = new NntpArticleProber({ src: { statMany: async () => [], body: async () => ({ state: 'error' }), ping: async () => ({ ok: false, detail: 'connect failed: ECONNREFUSED' }) }, fetchImpl: (async () => (fetches++, new Response('', { status: 500 }))) as unknown as typeof fetch });
    const r = await p.probe(entry, arr);
    expect(r?.verdict).toBe('unknown');
    expect(r?.reason).toMatch(/provider unreachable/);
    expect(fetches).toBe(0);
  });
  it('the precheck result is reused briefly (one ping per sweep, not per entry)', async () => {
    let pings = 0;
    const p = new NntpArticleProber({ src: { statMany: async () => [], body: async () => ({ state: 'error' }), ping: async () => (pings++, { ok: false }) }, fetchImpl: fetch });
    await p.probe(entry, arr);
    await p.probe({ ...entry, sourceTitle: 'other' }, arr);
    expect(pings).toBe(1);
  });
  it('probes per entry per day are capped', async () => {
    let fetches = 0;
    const p = new NntpArticleProber({ maxPerEntryPerDay: 2, now: () => NOW, src: { statMany: async () => [], body: async () => ({ state: 'error' }), ping: async () => ({ ok: true }) }, fetchImpl: (async () => (fetches++, new Response('', { status: 404 }))) as unknown as typeof fetch });
    const reasons: string[] = [];
    for (let i = 0; i < 4; i++) reasons.push((await p.probe(entry, arr))?.reason ?? '');
    expect(reasons.filter((r) => /not again today/.test(r))).toHaveLength(2);
    const grabsAfterTwo = fetches;
    await p.probe(entry, arr);
    expect(fetches).toBe(grabsAfterTwo);
  });
});

describe('C · NntpClient.ping', () => {
  it('is ok on 430 (the server answered) and not ok on a connect error', async () => {
    const { FakeNntp } = await import('./nntp-fakes');
    const { NntpClient } = await import('../../server/src/usenet/nntp');
    const srv = new FakeNntp();
    await srv.start();
    const c = new NntpClient(srv.cfg({ retries: 0 }), { sleep: async () => undefined });
    expect((await c.ping()).ok).toBe(true);
    await c.close();
    await srv.stop();
    const dead = new NntpClient(srv.cfg({ retries: 0 }), { sleep: async () => undefined });
    expect((await dead.ping()).ok).toBe(false);
    await dead.close();
  });
});

describe('C · alive-then-failed twice is final', () => {
  const alive = { verdict: 'alive' as const, reason: 'all segments present', segments: 100, missing: 0, errors: 0, par2: 2, longestRun: 0, bodyChecked: 3, bodyBad: 0 };
  it('after the second alive → un-blocklist → failed again the release stays blocklisted, is audited, and is never probed again', async () => {
    let now = Date.parse('2026-11-02T08:00:00Z');
    const arrFake = new FakeArr(() => now);
    arrFake.episodes.set(11, { id: 11, seriesId: 1, seasonNumber: 1, episodeNumber: 11, monitored: true, hasFile: false, runtime: 22 });
    let probes = 0;
    const prober: ArticleProber = { probe: async () => (probes++, alive) };
    const audits: { action: string }[] = [];
    const store = new MemoryRetryStore();
    const a = new BlocklistAuditor({ ...blocklistRetryConfigFromEnv({}), maxAlive: 99 }, {
      instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], store, fetchImpl: arrFake.fetch, now: () => now, prober, notes: new MemoryHealNotes(),
      research: { movie: async () => 'searched', episodes: async () => 'searched' }, audit: { add: (e) => audits.push(e) }, budget: new SharedIndexerBudget({ now: () => now }),
    });
    const relist = (id: number) => arrFake.blocklist.push({ id, sourceTitle: 'Show.S01E11.alive', indexer: 'nzbgeek', message: 'fast-fail segment check failed', date: new Date(now - 10 * 60_000).toISOString(), seriesId: 1, episodeIds: [11] });
    relist(1);
    await a.sweep(); // alive #1 → un-blocklisted
    expect(arrFake.blocklist).toHaveLength(0);
    now += 3 * 86_400_000; // AltMount failed it again, days later (outside the old 24 h window)
    relist(2);
    await a.sweep(); // alive #2 → un-blocklisted
    expect(arrFake.blocklist).toHaveLength(0);
    expect(probes).toBe(2);
    now += 3 * 86_400_000;
    relist(3);
    const r = await a.sweep(); // failed a second time after being judged alive: final
    expect(arrFake.blocklist).toHaveLength(1);
    expect(probes).toBe(2); // no probe, no indexer request
    expect(r.results[0]).toMatchObject({ outcome: 'alive-unimportable' });
    expect(audits.map((x) => x.action)).toContain('blocklist.verified-alive-unimportable');
    now += 60 * 86_400_000; // and never again, however long it sits there
    await a.sweep();
    await a.sweep();
    expect(probes).toBe(2);
    expect(arrFake.blocklist).toHaveLength(1);
    expect(store.get('v|nzbgeek|show.s01e11.alive')?.unimportable).toBe(true);
  });
  it('an unimportable verdict from before the app could repair the copy gets one more chance: un-blocklisted once, no probe, no search', async () => {
    let now = Date.parse('2026-12-13T09:00:00Z');
    const arrFake = new FakeArr(() => now);
    arrFake.movies.set(5, { id: 5, tmdbId: 31655, monitored: true, hasFile: false });
    let probes = 0;
    let searches = 0;
    const audits: { action: string }[] = [];
    const store = new MemoryRetryStore();
    store.put('v|nzbgeek|the.terror.1963.1080p.bluray.x264-kaka', { n: 0, at: now - 3 * 3_600_000, final: true, unimportable: true, verdict: 'alive', aliveTotal: 2, until: Number.MAX_SAFE_INTEGER, reason: 'verified-alive-but-unimportable' });
    const a = new BlocklistAuditor({ ...blocklistRetryConfigFromEnv({}), maxAlive: 99 }, {
      instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], store, fetchImpl: arrFake.fetch, now: () => now, prober: { probe: async () => (probes++, alive) }, notes: new MemoryHealNotes(),
      research: { movie: async () => (searches++, 'searched'), episodes: async () => (searches++, 'searched') }, audit: { add: (e) => audits.push(e) }, budget: new SharedIndexerBudget({ now: () => now }),
    });
    const list = (id: number) => arrFake.blocklist.push({ id, sourceTitle: 'The.Terror.1963.1080p.BluRay.x264-KaKa', indexer: 'nzbgeek', message: 'fast-fail segment check failed', date: new Date(now - 3 * 3_600_000).toISOString(), movieId: 5 } as never);
    list(163);
    await a.sweep();
    expect(arrFake.blocklist).toHaveLength(0);
    expect(probes).toBe(0);
    expect(searches).toBe(0);
    expect(audits.map((x) => x.action)).toContain('blocklist.repair-retry');
    // it fails again after the repair: straight back to unimportable, never another chance
    now += 3_600_000;
    list(164);
    await a.sweep();
    await a.sweep();
    expect(arrFake.blocklist).toHaveLength(1);
    expect(probes).toBe(0);
    expect(store.get('v|nzbgeek|the.terror.1963.1080p.bluray.x264-kaka')).toMatchObject({ unimportable: true, gen: 4 });
  });
  it('the audit search fallback is paid from the shared budget; spent → deferred, nothing fired', async () => {
    const now = Date.parse('2026-11-02T08:00:00Z');
    const arrFake = new FakeArr(() => now);
    arrFake.episodes.set(11, { id: 11, seriesId: 1, seasonNumber: 1, episodeNumber: 11, monitored: true, hasFile: false, runtime: 22 });
    const b = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({ INDEXER_DAILY_TOTAL: '10', INDEXER_CAP_AUDIT: '0' } as NodeJS.ProcessEnv), now: () => now });
    const a = new BlocklistAuditor({ ...blocklistRetryConfigFromEnv({}) }, {
      instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], store: new MemoryRetryStore(), fetchImpl: arrFake.fetch, now: () => now, prober: { probe: async () => alive }, budget: b,
    });
    arrFake.blocklist.push({ id: 1, sourceTitle: 'Show.S01E11.alive', indexer: 'nzbgeek', message: 'fast-fail segment check failed', date: new Date(now - 10 * 60_000).toISOString(), seriesId: 1, episodeIds: [11] });
    const r = await a.sweep();
    expect(r.results[0]).toMatchObject({ outcome: 'alive' });
    expect(arrFake.calls.some((c) => c.includes('/api/v3/command'))).toBe(false);
  });
});
