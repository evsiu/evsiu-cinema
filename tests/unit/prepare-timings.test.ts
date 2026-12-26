// Persisted stage timings (30 days), the tracker's replacing state, and the Ready probe.
import { describe, expect, it } from 'vitest';
import { PrepareTimings, attemptsFromHistory } from '../../server/src/pipeline/prepare-timings';
import { PrepareTracker } from '../../server/src/pipeline/prepare-track';
import { ReadyProbe, readyProbeConfigFromEnv } from '../../server/src/pipeline/ready-probe';

const D = 86_400_000;
const memStore = () => {
  const rows = new Map<string, { value: string; at: number }>();
  return { rows, store: { load: () => [...rows].map(([key, v]) => ({ key, ...v })), save: (k: string, value: string, at: number) => void rows.set(k, { value, at }), remove: (k: string) => void rows.delete(k), prune: (before: number) => { for (const [k, v] of rows) if (v.at < before) rows.delete(k); } } };
};

describe('PrepareTimings', () => {
  it('records stages, decisions and attempts, survives a restart, and forgets after 30 days', () => {
    let t = 1_000_000;
    const { store, rows } = memStore();
    const tm = new PrepareTimings(store, () => t);
    tm.start('tmdb-tv-1|now|tmdbep-1-1-3', { titleId: 'tmdb-tv-1', episodeId: 'tmdbep-1-1-3', kind: 'episode' });
    t += 2_000; tm.step('tmdb-tv-1|now|tmdbep-1-1-3', 'searching', 2_000);
    t += 5_000; tm.decision('tmdb-tv-1|now|tmdbep-1-1-3', { action: 'grabbed', reason: 'x', searchMs: 4_000, grabMs: 800 });
    t += 15_000; tm.step('tmdb-tv-1|now|tmdbep-1-1-3', 'mounted', 22_000); tm.step('tmdb-tv-1|now|tmdbep-1-1-3', 'library', 23_000); tm.step('tmdb-tv-1|now|tmdbep-1-1-3', 'ready', 24_000);
    const rec = tm.finish('tmdb-tv-1|now|tmdbep-1-1-3', 'ready', [{ release: 'a', group: 'ntb', startedAt: 1, outcome: 'imported', durMs: 9000 }])!;
    expect(rec.stages).toMatchObject({ request: 0, search: 2_000, grab: 7_000, sourceChosen: 6_200, import: 22_000, refresh: 23_000, ready: 24_000 });
    expect(rec.totalMs).toBe(22_000);
    const again = new PrepareTimings(store, () => t);
    expect(again.list()).toHaveLength(1);
    expect(again.list()[0]!.attempts[0]!.group).toBe('ntb');
    t += 31 * D;
    const later = new PrepareTimings(store, () => t);
    expect(later.list({ days: 60 })).toHaveLength(0);
    expect(rows.size).toBe(1); // (pruned on the next write)
    later.start('k', { titleId: 't', kind: 'movie' });
    expect(rows.size).toBeLessThanOrEqual(2);
  });

  it('a record still open when the process died is closed as restarted', () => {
    const { store } = memStore();
    const a = new PrepareTimings(store);
    a.start('k', { titleId: 't', kind: 'movie' });
    expect(new PrepareTimings(store).list()[0]).toMatchObject({ outcome: 'cancelled', flags: ['process-restarted'] });
  });

  it('attemptsFromHistory: grab → failed / imported with durations and the arr\'s reason', () => {
    const at = (s: number) => new Date(1_700_000_000_000 + s * 1000).toISOString();
    const a = attemptsFromHistory([
      { eventType: 'downloadFailed', sourceTitle: 'A-playWEB', date: at(8), data: { message: 'fast-fail segment check failed' } },
      { eventType: 'grabbed', sourceTitle: 'A-playWEB', date: at(0) },
      { eventType: 'grabbed', sourceTitle: 'A-NTb', date: at(12) },
      { eventType: 'downloadFolderImported', sourceTitle: 'A-NTb', date: at(30) },
    ]);
    expect(a).toEqual([
      { release: 'A-playWEB', group: 'playweb', startedAt: 1_700_000_000_000, outcome: 'failed', durMs: 8000, reason: 'fast-fail segment check failed' },
      { release: 'A-NTb', group: 'ntb', startedAt: 1_700_000_012_000, outcome: 'imported', durMs: 18000 },
    ]);
  });
});

describe('PrepareTracker: replacing and listener', () => {
  const ev = (step: 'searching' | 'ready', progress = 0.5) => ({ step, progress, message: step });
  it('a Ready that stops being Ready for 4 s is reported as a replacement and does not teach the estimate twice', () => {
    let t = 0;
    const saved: unknown[] = [];
    const tr = new PrepareTracker({ load: () => ({}), save: (h) => void saved.push(h) }, () => t);
    const seen: string[] = [];
    tr.listener = { onStart: () => void seen.push('start'), onStep: (_k, s) => void seen.push(s), onFinish: (_k, _kind, o) => void seen.push(`finish:${o}`) };
    tr.start('k|now|');
    t = 3_000; tr.observe('k|now|', 'movie', ev('searching'));
    t = 20_000; expect(tr.observe('k|now|', 'movie', ev('ready', 1)).step).toBe('ready');
    expect(tr.recentReady('k|now|')).toBe(20_000);
    t = 25_000; expect(tr.observe('k|now|', 'movie', ev('searching')).replacingSince).toBeUndefined(); // first sighting: maybe a glitch
    t = 30_000; const r = tr.observe('k|now|', 'movie', ev('searching'));
    expect(r.step).toBe('searching');
    expect(r.replacingSince).toBe(25_000);
    t = 60_000; expect(tr.observe('k|now|', 'movie', ev('ready', 1)).replacingSince).toBeUndefined();
    expect(saved).toHaveLength(1); // learned once
    expect(seen[0]).toBe('start');
    expect(seen).toContain('finish:ready');
  });
});

describe('ReadyProbe', () => {
  const arrFetch = (hasFile = true, dateAdded = new Date().toISOString()) => (async (url: string) => {
    const u = new URL(url);
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    if (u.pathname === '/api/v3/series') return ok([{ id: 7, tmdbId: 55, title: 'Avatar' }]);
    if (u.pathname === '/api/v3/episode') return ok([{ id: 103, seasonNumber: 1, episodeNumber: 3, hasFile, episodeFileId: hasFile ? 900 : undefined }]);
    if (u.pathname === '/api/v3/episodefile/900') return ok({ id: 900, path: '/mnt/remote/Avatar/S01E03.mkv', dateAdded });
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  const q = { kind: 'tv' as const, tmdbId: 55, season: 1, episode: 3 as const };
  const mk = (probe: (p: string, n: number, t: number) => Promise<{ ok: boolean; reason?: string; soft?: boolean }>, heal?: () => Promise<unknown>, f = arrFetch()) => {
    const healed: string[] = [];
    const rp = new ReadyProbe(readyProbeConfigFromEnv({ READY_PROBE_CAP_SEC: '1' }), { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: f, probe, heal: async (_f, r) => { healed.push(r); await heal?.(); } });
    return { rp, healed };
  };

  it('a readable file is Ready (and the verdict is cached per file)', async () => {
    let n = 0;
    const { rp } = mk(async () => (n++, { ok: true }));
    expect((await rp.check(q)).verdict).toBe('ok');
    await rp.check(q);
    expect(n).toBe(1);
  });
  it('a short read is a failed grab: the file is healed (next release) and the verdict is bad', async () => {
    const { rp, healed } = mk(async () => ({ ok: false, reason: 'short read at 33%' }));
    const v = await rp.check(q);
    expect(v).toMatchObject({ verdict: 'bad', healed: true });
    expect(healed[0]).toMatch(/ready-probe: short read/);
  });
  it('a readable film that is not what its label says is a failed grab too; a label check that hangs or fails is no evidence', async () => {
    const go = async (label: () => Promise<string | null>) => {
      const healed: string[] = [];
      const rp = new ReadyProbe(readyProbeConfigFromEnv({}), { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: arrFetch(), probe: async () => ({ ok: true }), label, heal: async (_f, r) => { healed.push(r); } });
      return { v: (await rp.check(q)).verdict, healed };
    };
    expect(await go(async () => 'label: label says 1080p, the picture is 1280x534')).toMatchObject({ v: 'bad', healed: [expect.stringContaining('label says 1080p')] });
    expect(await go(async () => null)).toMatchObject({ v: 'ok', healed: [] });
    expect(await go(async () => { throw new Error('x'); })).toMatchObject({ v: 'ok', healed: [] });
  });
  it('a slow read or the time cap fails open (Ready), never heals', async () => {
    const slow = mk(async () => new Promise(() => undefined));
    const v = await slow.rp.check(q);
    expect(v.verdict).toBe('slow');
    expect(slow.healed).toHaveLength(0);
    const soft = mk(async () => ({ ok: false, soft: true, reason: 'timeout' }));
    expect((await soft.rp.check(q)).verdict).toBe('slow');
  });
  it('old files, missing files, arr errors and READY_PROBE=off are skipped', async () => {
    expect((await mk(async () => ({ ok: true }), undefined, arrFetch(true, new Date(Date.now() - 3 * 3600_000).toISOString())).rp.check(q)).verdict).toBe('skip');
    expect((await mk(async () => ({ ok: true }), undefined, arrFetch(false)).rp.check(q)).verdict).toBe('skip');
    expect((await mk(async () => ({ ok: true }), undefined, (async () => { throw new Error('down'); }) as unknown as typeof fetch).rp.check(q)).verdict).toBe('skip');
    expect(readyProbeConfigFromEnv({ READY_PROBE: 'off' }).mode).toBe('off');
  });
  it('a file the app cannot see (library folder not mounted) is skipped, never healed', async () => {
    const { rp, healed } = mk(async () => ({ ok: false, skipped: true, reason: 'library path not visible to the app' }));
    expect((await rp.check(q)).verdict).toBe('skip');
    expect(healed).toHaveLength(0);
  });
  it('stops replacing one item after READY_PROBE_MAX_HEALS bad copies in a row and lets the next one through', async () => {
    let fileId = 900;
    const f = (async (url: string) => {
      const u = new URL(url);
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (u.pathname === '/api/v3/series') return ok([{ id: 7, tmdbId: 55, title: 'Avatar' }]);
      if (u.pathname === '/api/v3/episode') return ok([{ id: 103, seasonNumber: 1, episodeNumber: 3, hasFile: true, episodeFileId: fileId }]);
      if (u.pathname.startsWith('/api/v3/episodefile/')) return ok({ id: fileId, path: `/mnt/remote/Avatar/S01E03.${fileId}.mkv`, dateAdded: new Date().toISOString() });
      return new Response('?', { status: 404 });
    }) as unknown as typeof fetch;
    const { rp, healed } = mk(async () => ({ ok: false, reason: 'target missing' }), undefined, f);
    const verdicts: string[] = [];
    for (let i = 0; i < 4; i++) { verdicts.push((await rp.check(q)).verdict); fileId++; }
    expect(verdicts).toEqual(['bad', 'bad', 'bad', 'slow']);
    expect(healed).toHaveLength(3);
    expect(rp.counters.giveup).toBe(1);
  });
});
