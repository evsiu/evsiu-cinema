// First-fault fast replace (pipeline phase 2, item 6): a file imported minutes ago that faults is judged at once; the replacement is the
// next verified candidate from the earlier triage, with no new search; the healer's re-search goes through the same prefilter.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Healer, healerConfigFromEnv, type LibFile } from '../../server/src/pipeline/healer';
import { MemoryProvenKv, ProvenStore, provenConfigFromEnv } from '../../server/src/pipeline/proven';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { SONARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); });
afterEach(async () => { await w.stop(); });

const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Avatar S01E03', season: 1, episode: 3, ids: { tvdbId: 99 } };
const pf = (extra: Record<string, unknown> = {}) => {
  const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  const { triage } = w.triage();
  return { pf: new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, ...extra }), triage };
};

describe('replaceNext', () => {
  it('grabs the next verified release from the earlier search with NO new search; the failed one is blocklisted and skipped', async () => {
    const a = w.add(103, { title: 'Avatar.S01E03.2160p.WEB-DL-A', indexerId: 1 });
    const b = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-B', indexerId: 1 });
    const { pf: p } = pf();
    expect((await p.searchAndGrab(REQ)).action).toBe('grabbed');
    expect(w.grabbed[0]!.guid).toBe(a.guid);
    // A turns out bad: the healer marks it failed (blocklist) and deletes the file
    w.blocklist.push({ sourceTitle: a.title, episodeIds: [103] });
    const searches = w.callsTo('GET', '/api/v3/release').length;
    const t0 = Date.now();
    const r = await p.replaceNext({ ...REQ, consumer: 'heal' });
    expect(r).toMatchObject({ handled: true, via: 'book' });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(w.callsTo('GET', '/api/v3/release')).toHaveLength(searches);
    expect(w.grabbed.map((g) => g.guid)).toEqual([a.guid, b.guid]);
  });

  it('every remembered release is dead: the normal search runs (and the dead ones are not grabbed)', async () => {
    const a = w.add(103, { title: 'Avatar.S01E03.2160p-A', indexerId: 1 });
    const { pf: p } = pf();
    await p.searchAndGrab(REQ);
    w.blocklist.push({ sourceTitle: a.title, episodeIds: [103] });
    const fresh = w.add(103, { title: 'Avatar.S01E03.1080p-NEW', indexerId: 1 });
    const r = await p.replaceNext({ ...REQ, consumer: 'heal' });
    expect(r.handled).toBe(true);
    expect(r.via).toBe('search');
    expect(w.grabbed.at(-1)!.guid).toBe(fresh.guid);
  });

  it('nothing to replace with: handled false, the healer then falls back to the arr search command', async () => {
    const a = w.add(103, { title: 'Avatar.S01E03.2160p-A', indexerId: 1 });
    const { pf: p } = pf();
    await p.searchAndGrab(REQ);
    w.blocklist.push({ sourceTitle: a.title, episodeIds: [103] });
    const r = await p.replaceNext({ ...REQ, consumer: 'heal' });
    expect(r.handled).toBe(false);
  });
});

describe('the healer re-search goes through the prefilter', () => {
  const file = (o: Partial<LibFile> = {}): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 7, tmdbId: 5, title: 'Avatar', fileId: 55, path: '/tv/Avatar/S01E03.mkv', importedAt: Date.now() - 5 * 60_000, episodeIds: [103], label: 'Avatar S01E03', episodes: [{ season: 1, episode: 3 }], ...o });

  it('a verified replacement is grabbed and no EpisodeSearch command is sent; without one, the command goes out as before', async () => {
    const commands: unknown[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === '/api/v3/command') { commands.push(JSON.parse(String(init?.body))); return new Response('{}', { status: 201 }); }
      if (u.pathname.startsWith('/api/v3/history') || u.pathname.startsWith('/api/v3/episodefile')) return new Response(u.pathname === '/api/v3/history' ? JSON.stringify({ records: [] }) : '{}', { status: 200 });
      return w.fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const a = w.add(103, { title: 'Avatar.S01E03.2160p-A', indexerId: 1 });
    const b = w.add(103, { title: 'Avatar.S01E03.1080p-B', indexerId: 1 });
    const { pf: p } = pf();
    await p.searchAndGrab(REQ);
    w.blocklist.push({ sourceTitle: a.title, episodeIds: [103] });
    let replaceCalls = 0;
    const h = new Healer({ ...healerConfigFromEnv({}) }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: SONARR }], fetchImpl, replace: async (inst, ctx) => { replaceCalls++; return (await p.replaceNext({ kind: inst.kind, app: inst.name, e: inst.e, itemId: ctx.itemId, seriesId: ctx.seriesId, label: ctx.label, season: ctx.season, episode: ctx.episode, consumer: 'heal' })).handled; } });
    await h.heal(file(), 'test');
    expect(replaceCalls).toBe(1);
    expect(commands).toEqual([]);
    expect(w.grabbed.at(-1)!.guid).toBe(b.guid);
    // nothing left to replace with: the arr's own search command
    w.blocklist.push({ sourceTitle: b.title, episodeIds: [103] });
    await h.heal(file({ fileId: 56, path: '/tv/Avatar/S01E03-2.mkv' }), 'test');
    expect(commands).toEqual([{ name: 'EpisodeSearch', episodeIds: [103] }]);
  });
});

describe('ProvenStore first-fault fast path', () => {
  const T0 = Date.parse('2026-11-05T08:00:00Z');
  const f = (importedAt: number): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 1, tmdbId: 99, title: 'Avatar', fileId: 7, path: '/tv/Avatar/S01/e3.mkv', importedAt, episodeIds: [703], label: 'Avatar S01E03', episodes: [{ season: 1, episode: 3 }] });
  const mk = (file: LibFile, nntp: 'dead' | 'alive', cfg = {}) => {
    const demoted: string[] = [];
    let nntpCalls = 0;
    const p = new ProvenStore({ ...provenConfigFromEnv({}), ...cfg }, {
      kv: new MemoryProvenKv(), listFiles: async () => [file], decodeCheck: async () => 'ok',
      nntpVerdict: async () => (nntpCalls++, nntp), demote: async (_f, reason) => void demoted.push(reason), streaming: () => false, onChange: () => undefined, now: () => T0,
    });
    return { p, demoted, calls: () => nntpCalls };
  };
  const faultOnce = async (r: ReturnType<typeof mk>, file: LibFile) => {
    r.p.beginPlay({ playSessionId: 's1', userId: 'u1', itemId: 'i', jfPath: file.path.replace('/tv/', '/media/tv/') });
    await r.p.fault('s1', 'u1', { kind: 'media', detail: 'media error' });
    await new Promise((res) => setTimeout(res, 20));
  };

  it('a file imported 5 minutes ago that faults once and is dead on the provider is demoted at once (one session, not two)', async () => {
    const file = f(T0 - 5 * 60_000);
    const r = mk(file, 'dead');
    await faultOnce(r, file);
    expect(r.demoted).toHaveLength(1);
    expect(r.p.counters.fastReplace).toBe(1);
    expect(r.p.replacing('tv:99:1:3')).toBe(true);
  });

  it('the prober still has to confirm: a fresh file whose articles are alive is left alone', async () => {
    const file = f(T0 - 5 * 60_000);
    const r = mk(file, 'alive');
    await faultOnce(r, file);
    expect(r.calls()).toBe(1);
    expect(r.demoted).toEqual([]);
  });

  it('an old file keeps the two-session rule; PROVEN_FAST_REPLACE_MIN=0 turns the fast path off', async () => {
    const old = f(T0 - 3 * 86_400_000);
    const r = mk(old, 'dead');
    await faultOnce(r, old);
    expect(r.calls()).toBe(0);
    const fresh = f(T0 - 5 * 60_000);
    const off = mk(fresh, 'dead', { fastReplaceAgeMs: 0 });
    await faultOnce(off, fresh);
    expect(off.calls()).toBe(0);
  });
});
