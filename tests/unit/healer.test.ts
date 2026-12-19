import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Healer, type HealerConfig } from '../../server/src/pipeline/healer';

const cfg: HealerConfig = { mode: 'on', intervalMin: 30, recentDays: 14, olderPerSweep: 2, confirmSec: 0, probeBytes: 1024, probeTimeoutMs: 1000, roots: ['/r'], pathMap: [], degradedMode: 'on' };
const NOW = Date.parse('2026-11-01T12:00:00Z');
const iso = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

function fakeArr() {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    calls.push(`${m} ${u.pathname}${u.search}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/series') return j([{ id: 1, tmdbId: 99, title: 'Avatar', statistics: { episodeFileCount: 2 } }]);
    if (u.pathname === '/api/v3/episodefile') return j([{ id: 10, path: '/tv/a/e10.mkv', dateAdded: iso(1) }, { id: 11, path: '/tv/a/e11.mkv', dateAdded: iso(1) }]);
    if (u.pathname === '/api/v3/episode') return j([{ id: 710, episodeFileId: 10, seasonNumber: 1, episodeNumber: 10 }, { id: 711, episodeFileId: 11, seasonNumber: 1, episodeNumber: 11 }]);
    if (u.pathname === '/api/v3/history' && m === 'GET') return j({ records: [{ id: 5, eventType: 'downloadFolderImported' }, { id: 4, eventType: 'grabbed', episodeId: 710 }, { id: 3, eventType: 'grabbed', episodeId: 999 }] });
    if (u.pathname === '/api/v3/movie') return j([]);
    return j({});
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const mk = (probe: (p: string) => Promise<{ ok: boolean; reason?: string; soft?: boolean }>, extra: Partial<HealerConfig> = {}) => {
  const a = fakeArr();
  const h = new Healer({ ...cfg, ...extra }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: a.fetchImpl, probe, now: () => NOW, sleep: async () => undefined });
  return { h, calls: a.calls };
};

describe('Healer', () => {
  it('blocklists the grabbed release, deletes the dead file and searches again — only for the dead one', async () => {
    const { h, calls } = mk(async (p) => ({ ok: !p.includes('e10') }), { olderPerSweep: 0 });
    // 1 dead of 2 probed (50 %) but below the 5-file outage floor
    const r = await h.sweep();
    expect(r.probed).toBe(2);
    expect(r.broken).toBe(1);
    expect(r.outcomes.map((o) => [o.label, o.action])).toEqual([['Avatar S01E10', 'healed']]);
    expect(calls).toContain('POST /api/v3/history/failed/4');
    expect(calls).toContain('DELETE /api/v3/episodefile/10');
    expect(calls).toContain('POST /api/v3/command');
    expect(calls.some((c) => c.includes('episodefile/11') && c.startsWith('DELETE'))).toBe(false);
  });
  it('a transient failure that recovers on the second look is left alone', async () => {
    const seen = new Map<string, number>();
    const { h, calls } = mk(async (p) => {
      const n = (seen.get(p) ?? 0) + 1;
      seen.set(p, n);
      return { ok: !(p.includes('e10') && n === 1) };
    });
    const r = await h.sweep();
    expect(r.broken).toBe(0);
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });
  it('a read that is only SLOW is never healed on one sweep (AltMount sweeps make a healthy library look like that), only after three in a row', async () => {
    const { h, calls } = mk(async (p) => (p.includes('e10') ? { ok: false, reason: 'timeout', soft: true } : { ok: true }), { olderPerSweep: 0 });
    const a = await h.sweep();
    const b = await h.sweep();
    expect(a.broken + b.broken).toBe(0);
    expect(a.slow).toBe(1);
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    const c = await h.sweep();
    expect(c.broken).toBe(1);
    expect(calls).toContain('DELETE /api/v3/episodefile/10');
  });
  it('a slow file that reads fine again loses its strikes', async () => {
    let slow = true;
    const { h, calls } = mk(async (p) => (p.includes('e10') && slow ? { ok: false, reason: 'timeout', soft: true } : { ok: true }), { olderPerSweep: 0 });
    await h.sweep();
    await h.sweep();
    slow = false;
    await h.sweep();
    slow = true;
    await h.sweep();
    await h.sweep();
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });
  it('waits while somebody watches: no probe reads, and a sweep stops when a play starts mid-way', async () => {
    const probed: string[] = [];
    let watching = true;
    const a = fakeArr();
    const h = new Healer({ ...cfg, olderPerSweep: 0 }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: a.fetchImpl, probe: async (p) => (probed.push(p), (watching = true), { ok: false, reason: 'EIO' }), streaming: () => watching, now: () => NOW, sleep: async () => undefined });
    expect((await h.sweep()).skipped).toBe('streaming');
    expect(probed).toHaveLength(0);
    watching = false;
    const r = await h.sweep();
    // the first probe ran; the play that started during it stops the sweep before the second file, and nothing is healed from half a sweep
    expect(r.skipped).toBe('streaming');
    expect(probed).toHaveLength(1);
    expect(a.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });
  it('a stall the player reported still sweeps while it plays', async () => {
    const probed: string[] = [];
    const a = fakeArr();
    const h = new Healer({ ...cfg, olderPerSweep: 0 }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: a.fetchImpl, probe: async (p) => (probed.push(p), { ok: true }), streaming: () => true, now: () => NOW, sleep: async () => undefined });
    h.kick();
    await vi.waitFor(() => expect(probed).toHaveLength(2));
  });
  it('a hard read error is still healed at once', async () => {
    const { h, calls } = mk(async (p) => (p.includes('e10') ? { ok: false, reason: 'EIO' } : { ok: true }), { olderPerSweep: 0 });
    expect((await h.sweep()).broken).toBe(1);
    expect(calls).toContain('DELETE /api/v3/episodefile/10');
  });
  it('treats a mass failure as an outage and touches nothing', async () => {
    const arr = fakeArr();
    const many = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === '/api/v3/episodefile') return new Response(JSON.stringify([1, 2, 3, 4, 5].map((i) => ({ id: i, path: `/tv/x/${i}.mkv`, dateAdded: iso(1) }))), { status: 200 });
      return arr.fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const h = new Healer(cfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: many, probe: async () => ({ ok: false }), now: () => NOW, sleep: async () => undefined });
    const r = await h.sweep();
    expect(r.outage).toBe(true);
    expect(r.outcomes).toEqual([]);
    expect(arr.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });
  it('dry mode only reports; files younger than 3 minutes are never probed', async () => {
    const { h, calls } = mk(async () => ({ ok: false }), { mode: 'dry', olderPerSweep: 0 });
    const r = await h.sweep();
    expect(r.outcomes.every((o) => o.action === 'dry')).toBe(true);
    expect(calls.some((c) => c.startsWith('DELETE') || c.startsWith('POST'))).toBe(false);
  });
  it('radarr: blocklists the grab of THIS movie (the per-movie history), never the newest grab of another movie', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}`);
      if (u.pathname === '/api/v3/history/movie') return new Response(JSON.stringify([{ id: 90, eventType: 'grabbed', movieId: 7 }, { id: 80, eventType: 'downloadFolderImported', movieId: 7 }, { id: 70, eventType: 'grabbed', movieId: 7 }]), { status: 200 });
      if (u.pathname === '/api/v3/history') return new Response(JSON.stringify({ records: [{ id: 999, eventType: 'grabbed', movieId: 8 }] }), { status: 200 });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const h = new Healer(cfg, { instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], fetchImpl, probe: async () => ({ ok: true }), now: () => NOW, sleep: async () => undefined });
    await h.heal({ app: 'radarr', kind: 'radarr', parentId: 7, title: 'The Drama', fileId: 55, path: '/m/d.mkv', importedAt: NOW, episodeIds: [], label: 'The Drama' });
    expect(calls).toContain('POST /api/v3/history/failed/90');
    expect(calls.some((c) => c.includes('failed/999'))).toBe(false);
    expect(calls).toContain('DELETE /api/v3/moviefile/55');
    expect(calls).toContain('POST /api/v3/command');
  });
});

describe('Healer.probe on a real folder', () => {
  const setup = () => {
    const base = mkdtempSync(join(tmpdir(), 'heal-'));
    const remote = join(base, 'remote');
    const lib = join(base, 'media', 'tv', 'Shoresy');
    mkdirSync(remote, { recursive: true });
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(remote, 'ok.mkv'), Buffer.alloc(64 * 1024, 1));
    symlinkSync(join(remote, 'ok.mkv'), join(lib, 'e1.mkv'));
    symlinkSync(join(remote, 'gone.mkv'), join(lib, 'e2.mkv'));
    const h = new Healer({ ...cfg, roots: [remote] }, { instances: [] });
    return { base, lib, h };
  };
  it('a readable link into the mount is ok; a dangling link is a dead file', async () => {
    const { lib, h } = setup();
    expect(await h.probe(join(lib, 'e1.mkv'), 4, 1000)).toMatchObject({ ok: true });
    expect(await h.probe(join(lib, 'e2.mkv'), 4, 1000)).toMatchObject({ ok: false, reason: 'target missing' });
  });
  it('a library path the app cannot see at all (folder not mounted into the container) is skipped, not judged', async () => {
    const { base, h } = setup();
    const r = await h.probe(join(base, 'not-mounted', 'tv', 'Shoresy', 'e1.mkv'), 4, 1000);
    expect(r).toMatchObject({ ok: false, skipped: true });
    expect(r.soft).toBeFalsy();
  });
});
