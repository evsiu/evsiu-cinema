import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArticleProbe, deadThreshold, fileFor, spread } from '../../server/src/pipeline/article-probe';
import { Healer, type HealerConfig } from '../../server/src/pipeline/healer';
import type { Nzb } from '../../server/src/usenet/nzb';
import type { StatResult } from '../../server/src/usenet/nntp';

const seg = (n: number) => ({ number: n, bytes: 716_800, id: `a${n}@x` });
const nzb = (segs = 100): Nzb => ({
  files: [
    { subject: 's', name: 'Movie.2018.2160p.mkv', par2: false, main: true, bytes: segs * 716_800, segments: Array.from({ length: segs }, (_, i) => seg(i + 1)) },
    { subject: 's', name: 'Movie.2018.2160p.par2', par2: true, main: false, bytes: 1000, segments: [seg(999)] },
  ],
} as unknown as Nzb);

const src = (state: (id: string) => StatResult['state'], asked: string[][] = []) => ({
  statMany: async (ids: string[]) => (asked.push(ids), ids.map((id) => ({ id, state: state(id) }))),
});

describe('ArticleProbe', () => {
  it('spreads samples over the whole file, first and last included', () => {
    expect(spread(100, 4)).toEqual([0, 33, 66, 99]);
    expect(spread(3, 14)).toEqual([0, 1, 2]);
    expect(spread(1, 4)).toEqual([0]);
    expect(spread(0, 4)).toEqual([]);
  });

  it('picks the NZB file of the mount file, else the biggest main video file', () => {
    expect(fileFor(nzb(), '/m/movies/Movie/90-Movie.2018.2160p.mkv')?.name).toBe('Movie.2018.2160p.mkv');
    expect(fileFor(nzb(), '/m/movies/Movie/other.mkv')?.name).toBe('Movie.2018.2160p.mkv');
  });

  it('one lost article of 14 is not a takedown; two are; 1 of 4 is', () => {
    expect(deadThreshold(14)).toBe(2);
    expect(deadThreshold(4)).toBe(1);
  });

  it('a taken-down release is dead; a healthy one is fine; STATs only, 14 ids', async () => {
    const asked: string[][] = [];
    const dead = new ArticleProbe({ nzbDir: '/x', src: src(() => 'missing', asked), loadNzb: async () => nzb() });
    const r = await dead.probe('/m/a/Movie.2018.2160p.mkv', 14);
    expect(r).toMatchObject({ ok: false });
    expect(r?.soft).toBeUndefined();
    expect(asked[0]).toHaveLength(14);
    const ok = new ArticleProbe({ nzbDir: '/x', src: src(() => 'present'), loadNzb: async () => nzb() });
    expect(await ok.probe('/m/a/Movie.2018.2160p.mkv', 4)).toEqual({ ok: true });
  });

  it('a provider that does not answer judges nothing', async () => {
    const p = new ArticleProbe({ nzbDir: '/x', src: src(() => 'error'), loadNzb: async () => nzb() });
    expect((await p.probe('/m/a/Movie.2018.2160p.mkv', 14))?.ok).toBe(true);
    const thrown = new ArticleProbe({ nzbDir: '/x', src: { statMany: async () => { throw new Error('ECONNRESET'); } }, loadNzb: async () => nzb() });
    expect((await thrown.probe('/m/a/Movie.2018.2160p.mkv', 14))?.ok).toBe(true);
  });

  it('no NZB → null (the caller decides)', async () => {
    const p = new ArticleProbe({ nzbDir: '/x', src: src(() => 'present'), loadNzb: async () => null });
    expect(await p.probe('/m/a/x.mkv', 4)).toBeNull();
  });
});

describe('Healer sweep with the article probe', () => {
  const NOW = Date.parse('2026-11-01T12:00:00Z');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heal-art-')));
  mkdirSync(join(root, 'Movie'), { recursive: true });
  writeFileSync(join(root, 'Movie', 'Movie.2018.2160p.mkv'), Buffer.alloc(4096, 1));
  writeFileSync(join(root, 'Movie', 'Other.mkv'), Buffer.alloc(4096, 1));
  const cfg: HealerConfig = { mode: 'dry', intervalMin: 30, recentDays: 14, olderPerSweep: 0, confirmSec: 0, probeBytes: 1024, probeTimeoutMs: 1000, roots: [root], pathMap: [], degradedMode: 'off' };
  const fetchImpl = (async (url: string) => {
    const u = new URL(url);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/movie') return j([
      { id: 1, tmdbId: 1, title: 'Movie', hasFile: true, movieFile: { id: 11, path: join(root, 'Movie', 'Movie.2018.2160p.mkv'), dateAdded: new Date(NOW - 86_400_000).toISOString() } },
      { id: 2, tmdbId: 2, title: 'Other', hasFile: true, movieFile: { id: 12, path: join(root, 'Movie', 'Other.mkv'), dateAdded: new Date(NOW - 86_400_000).toISOString() } },
    ]);
    return j([]);
  }) as unknown as typeof fetch;

  it('asks the provider, never reads the mount for files it has an NZB for, and skips mount reads while somebody watches', async () => {
    const h = new Healer(cfg, { instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], fetchImpl, now: () => NOW, sleep: async () => undefined, streaming: () => false });
    const reads: string[] = [];
    const orig = h.probe.bind(h);
    h.probe = async (p, n, t) => (reads.push(p), orig(p, n, t));
    let watching = false;
    const art = new ArticleProbe({ nzbDir: '/x', src: src(() => 'missing'), loadNzb: async (l) => (l.endsWith('Movie.2018.2160p.mkv') ? nzb() : null) });
    h.attachArticles((l, n) => {
      watching = true; // somebody pressed play while the sweep runs: the next file without an NZB must not be read through the mount
      return art.probe(l, n);
    });
    (h as unknown as { d: { streaming: () => boolean } }).d.streaming = () => watching;
    (h as unknown as { urgent: boolean }).urgent = true; // a stall the player reported: the sweep runs even while somebody watches
    const r = await h.sweep();
    expect(reads).toEqual([]);
    expect(r.probed).toBe(1);
    expect(r.outcomes.map((o) => [o.title, o.action])).toEqual([['Movie', 'dry']]);
  });
});
