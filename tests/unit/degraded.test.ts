// Degraded-file guard: AltMount (damage_policy "tolerant") imports releases with missing Usenet segments; reads succeed (zero fill)
// so the healer's probe says healthy. The detector asks AltMount's health API; the healer treats a hit as broken.
import { describe, expect, it } from 'vitest';
import { AltMountDetector, altMountConfigFromEnv, degradedReason, parseMissing, recordMatches, type AltMountConfig, type HealthRecord } from '../../server/src/pipeline/degraded';
import { Healer, healerConfigFromEnv, type HealerConfig, type LibFile } from '../../server/src/pipeline/healer';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const iso = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const acfg: AltMountConfig = { url: 'http://am:8080', apiKey: 'KEY', statuses: ['degraded'], auth: 'header', minMissing: 1, timeoutMs: 1000, pageSize: 2, maxPages: 5, pathMap: [] };
const lib = (path: string, extra: Partial<LibFile> = {}): LibFile => ({ app: 'radarr', kind: 'radarr', parentId: 1, title: 'Ocean Waves', fileId: 5, path, importedAt: NOW - 86_400_000, episodeIds: [], label: 'Ocean Waves (1993)', ...extra });
const rec = (o: HealthRecord): HealthRecord => ({ id: 1, status: 'degraded', ...o });

function altmount(records: HealthRecord[], opts: { fail?: number } = {}) {
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ url: u, headers: (init?.headers ?? {}) as Record<string, string> });
    if (opts.fail) return new Response('nope', { status: opts.fail });
    // (this fake ignores the status filter and returns everything: the detector must filter again)
    const off = Number(u.searchParams.get('offset') ?? 0);
    const lim = Number(u.searchParams.get('limit') ?? 50);
    const rows = records;
    return new Response(JSON.stringify({ data: rows.slice(off, off + lim), meta: { count: Math.min(lim, rows.length - off), limit: lim, offset: off, total: rows.length } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('parseMissing', () => {
  it('reads the count from AltMount wording and JSON', () => {
    expect(parseMissing('File degraded: missing segments are within padding caps, skipping repair total_missing=63 longest_run=4')).toBe(63);
    expect(parseMissing(null, '63 missing segments of 13427')).toBe(63);
    expect(parseMissing('{"missing_segments": 12}')).toBe(12);
    expect(parseMissing('missing segments: 7')).toBe(7);
    expect(parseMissing('nothing useful', undefined)).toBeNull();
  });
});

describe('recordMatches', () => {
  it('matches by path tail through the symlink target, or by file name + parent folder', () => {
    const r = rec({ file_path: 'movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv' });
    expect(recordMatches(r, '/media/movies/Ocean Waves (1993)/Ocean Waves.mkv', '/mnt/apps/appdata/evsiu-ondemand/mount/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv')).toBe(true);
    expect(recordMatches(r, '/media/movies/Other (2000)/Ocean.Waves.1993.mkv', null)).toBe(false);
    expect(recordMatches(rec({ library_path: '/media/movies/Ocean Waves (1993)/Ocean Waves.mkv' }), '/media/movies/Ocean Waves (1993)/Ocean Waves.mkv', null)).toBe(true);
    // a bare file name is not enough
    expect(recordMatches(rec({ file_path: 'a.mkv' }), '/x/a.mkv', null)).toBe(false);
  });
});

describe('AltMountDetector', () => {
  it('is disabled without URL and key; env switch off', () => {
    expect(altMountConfigFromEnv({})).toBeNull();
    expect(altMountConfigFromEnv({ ALTMOUNT_URL: 'http://a:1' })).toBeNull();
    expect(altMountConfigFromEnv({ ALTMOUNT_URL: 'http://a:1/', ALTMOUNT_API_KEY: 'k', ALTMOUNT_DEGRADED: 'off' })).toBeNull();
    const c = altMountConfigFromEnv({ ALTMOUNT_URL: 'http://a:1/', ALTMOUNT_API_KEY: 'k', ALTMOUNT_PATH_MAP: '/mnt/am=/mnt/remote' })!;
    expect(c.url).toBe('http://a:1');
    expect(c.pathMap).toEqual([['/mnt/am', '/mnt/remote']]);
    expect(new AltMountDetector(null).enabled).toBe(false);
  });

  it('flags the library file whose symlink target AltMount reports degraded, with the missing count', async () => {
    const a = altmount([rec({ file_path: 'movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv', error_details: 'File degraded: ... total_missing=63 longest_run=4' }), rec({ id: 2, file_path: 'movies/Fine (2000)/Fine.mkv', status: 'healthy' })]);
    const d = new AltMountDetector(acfg, a.fetchImpl, () => NOW, async (p) => (p.includes('Ocean') ? '/mnt/mount/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv' : null));
    const hits = await d.degraded([lib('/media/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv'), lib('/media/movies/Fine (2000)/Fine.mkv', { fileId: 6 })]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ path: '/media/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv', missing: 63 });
    expect(degradedReason(hits[0]!)).toBe('degraded:63 missing');
    // header auth, status filter on the request, API prefix
    expect(a.calls[0]!.url.pathname).toBe('/api/health');
    expect(a.calls[0]!.url.searchParams.get('status')).toBe('degraded');
    expect(a.calls[0]!.headers['X-API-Key']).toBe('KEY');
    expect(a.calls[0]!.headers.Authorization).toBe('Bearer KEY');
    expect(a.calls[0]!.url.search).not.toContain('KEY');
  });

  it('an unknown count still counts (any missing is enough); a known count below the minimum does not', async () => {
    const recs = [rec({ file_path: 'm/A (1)/a.mkv' }), rec({ id: 2, file_path: 'm/B (2)/b.mkv', error_details: 'total_missing=2' })];
    const files = [lib('/lib/A (1)/a.mkv'), lib('/lib/B (2)/b.mkv', { fileId: 6 })];
    const d = new AltMountDetector(acfg, altmount(recs).fetchImpl, () => NOW, async () => null);
    expect((await d.degraded(files)).map((h) => [h.path, h.missing])).toEqual([['/lib/A (1)/a.mkv', null], ['/lib/B (2)/b.mkv', 2]]);
    expect(degradedReason({ missing: null })).toBe('degraded:? missing');
    const d2 = new AltMountDetector({ ...acfg, minMissing: 10 }, altmount(recs).fetchImpl, () => NOW, async () => null);
    expect((await d2.degraded(files)).map((h) => h.path)).toEqual(['/lib/A (1)/a.mkv']);
  });

  it('pages through the list and drops records whose status is not degraded (a filter the API ignored)', async () => {
    const recs = [rec({ file_path: 'm/A (1)/a.mkv' }), rec({ id: 2, file_path: 'm/B (2)/b.mkv', status: 'healthy' }), rec({ id: 3, file_path: 'm/C (3)/c.mkv' })];
    const a = altmount(recs);
    const d = new AltMountDetector(acfg, a.fetchImpl, () => NOW, async () => null);
    const hits = await d.degraded([lib('/l/A (1)/a.mkv'), lib('/l/B (2)/b.mkv', { fileId: 6 }), lib('/l/C (3)/c.mkv', { fileId: 7 })]);
    expect(hits.map((h) => h.path)).toEqual(['/l/A (1)/a.mkv', '/l/C (3)/c.mkv']);
    expect(a.calls.length).toBe(2);
  });

  it('query auth puts the key in ?apikey=; an unreachable / refusing AltMount flags nothing', async () => {
    const a = altmount([rec({ file_path: 'm/A (1)/a.mkv' })]);
    await new AltMountDetector({ ...acfg, auth: 'query' }, a.fetchImpl, () => NOW, async () => null).degraded([lib('/l/A (1)/a.mkv')]);
    expect(a.calls[0]!.url.searchParams.get('apikey')).toBe('KEY');
    expect(a.calls[0]!.headers['X-API-Key']).toBeUndefined();
    const bad = altmount([], { fail: 401 });
    expect(await new AltMountDetector(acfg, bad.fetchImpl, () => NOW, async () => null).degraded([lib('/l/A (1)/a.mkv')])).toEqual([]);
    const boom = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect(await new AltMountDetector(acfg, boom, () => NOW, async () => null).degraded([lib('/l/A (1)/a.mkv')])).toEqual([]);
  });
});

// ---------------- the healer ----------------
const hcfg: HealerConfig = { mode: 'on', intervalMin: 30, recentDays: 14, olderPerSweep: 0, confirmSec: 0, probeBytes: 1024, probeTimeoutMs: 1000, roots: ['/r'], pathMap: [], degradedMode: 'on' };

function radarr(n = 1) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    calls.push(`${m} ${u.pathname}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/movie') return j(Array.from({ length: n }, (_, i) => ({ id: i + 1, tmdbId: 100 + i, title: i === 0 ? 'Ocean Waves' : `Movie ${i}`, year: 1993, movieFile: { id: 50 + i, path: i === 0 ? '/media/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv' : `/media/movies/M${i} (2000)/m${i}.mkv`, dateAdded: iso(1) } })));
    if (u.pathname === '/api/v3/history/movie') return j([{ id: 90, eventType: 'grabbed', movieId: 1 }]);
    return j({});
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const detector = (paths: string[], missing: number | null = 63) => ({ name: 'fake', enabled: true, degraded: async (files: LibFile[]) => files.filter((f) => paths.includes(f.path)).map((f) => ({ path: f.path, missing })) });
const mkHealer = (a: ReturnType<typeof radarr>, d: Parameters<typeof Object>[0] | undefined, extra: Partial<HealerConfig> = {}, probe: (p: string) => Promise<{ ok: boolean; reason?: string }> = async () => ({ ok: true })) => {
  const audit: Record<string, unknown>[] = [];
  const h = new Healer({ ...hcfg, ...extra }, { instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], fetchImpl: a.fetchImpl, probe, degraded: d as never, audit: { add: (e) => { audit.push(e as never); } }, now: () => NOW, sleep: async () => undefined });
  return { h, audit };
};

describe('Healer + label check', () => {
  it('a film that is not what its label says goes the same way: blocklisted, deleted, searched again', async () => {
    const a = radarr(2);
    const h = new Healer(hcfg, { instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], fetchImpl: a.fetchImpl, probe: async () => ({ ok: true }), label: async (f) => (f.fileId === 50 ? 'label: label says 1080p, the picture is 1280x534' : null), now: () => Date.parse(iso(1)) + 3600_000, sleep: async () => undefined });
    const r = await h.sweep();
    expect(r.outcomes).toMatchObject([{ label: 'Ocean Waves (1993)', action: 'healed', detail: 'label: label says 1080p, the picture is 1280x534' }]);
    expect(a.calls).toContain('POST /api/v3/history/failed/90');
    expect(a.calls).toContain('DELETE /api/v3/moviefile/50');
    expect(a.calls).not.toContain('DELETE /api/v3/moviefile/51');
  });
});

describe('Healer + degraded detector', () => {
  const OCEAN = '/media/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv';

  it('a file whose reads all succeed but AltMount calls degraded is blocklisted, deleted and searched again — audited as degraded:<n> missing', async () => {
    const a = radarr(1);
    const { h, audit } = mkHealer(a, detector([OCEAN]));
    const r = await h.sweep();
    expect(r.broken).toBe(0); // the probe saw nothing wrong
    expect(r.degraded).toBe(1);
    expect(r.outcomes).toMatchObject([{ label: 'Ocean Waves (1993)', action: 'healed', detail: 'degraded:63 missing', degraded: true }]);
    expect(a.calls).toContain('POST /api/v3/history/failed/90');
    expect(a.calls).toContain('DELETE /api/v3/moviefile/50');
    expect(a.calls).toContain('POST /api/v3/command');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'heal.file', target: 'Ocean Waves (1993)', detail: { reason: 'degraded:63 missing', degraded: true, path: OCEAN } });
  });

  it('without a detector, or with it disabled, or HEAL_DEGRADED=off, nothing changes', async () => {
    for (const [d, extra] of [[undefined, {}], [{ ...detector([OCEAN]), enabled: false }, {}], [detector([OCEAN]), { degradedMode: 'off' as const }]] as const) {
      const a = radarr(1);
      const { h, audit } = mkHealer(a, d, extra);
      const r = await h.sweep();
      expect(r.outcomes).toEqual([]);
      expect(a.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
      expect(audit).toEqual([]);
    }
  });

  it('degraded dry mode only reports (audit heal.degraded.dry) and touches no arr', async () => {
    const a = radarr(1);
    const { h, audit } = mkHealer(a, detector([OCEAN], null), { degradedMode: 'dry' });
    const r = await h.sweep();
    expect(r.outcomes).toMatchObject([{ action: 'dry', degraded: true, detail: 'degraded:? missing' }]);
    expect(a.calls.some((c) => c.startsWith('DELETE') || c.startsWith('POST'))).toBe(false);
    expect(audit[0]).toMatchObject({ action: 'heal.degraded.dry', detail: { degraded: true, dry: true } });
  });

  it('a file both unreadable and degraded is healed once, as a read failure', async () => {
    const a = radarr(20);
    const { h } = mkHealer(a, detector([OCEAN]), {}, async (p) => ({ ok: !p.includes('Ocean') }));
    const r = await h.sweep();
    expect(r.outcomes.map((o) => [o.label, o.degraded ?? false])).toEqual([['Ocean Waves (1993)', false]]);
    expect(a.calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(1);
  });

  it('a detector that flags most of the library is ignored (wrong path map / changed API)', async () => {
    const a = radarr(6);
    const all = ['/media/movies/Ocean Waves (1993)/Ocean.Waves.1993.mkv', ...Array.from({ length: 5 }, (_, i) => `/media/movies/M${i + 1} (2000)/m${i + 1}.mkv`)];
    const { h } = mkHealer(a, detector(all));
    const r = await h.sweep();
    expect(r.outcomes).toEqual([]);
    expect(a.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('caps healing at 6 files per sweep when many are degraded', async () => {
    const a = radarr(20);
    const bad = Array.from({ length: 8 }, (_, i) => `/media/movies/M${i + 1} (2000)/m${i + 1}.mkv`);
    const { h } = mkHealer(a, detector(bad));
    const r = await h.sweep();
    expect(r.degraded).toBe(8);
    expect(r.outcomes.filter((o) => o.action === 'healed')).toHaveLength(6);
  });

  it('a throwing detector never heals anything', async () => {
    const a = radarr(1);
    const { h } = mkHealer(a, { name: 'x', enabled: true, degraded: async () => { throw new Error('boom'); } });
    const r = await h.sweep();
    expect(r.outcomes).toEqual([]);
    expect(a.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('HEAL_DEGRADED env', () => {
    expect(healerConfigFromEnv({}).degradedMode).toBe('on');
    expect(healerConfigFromEnv({ HEAL_DEGRADED: 'dry' }).degradedMode).toBe('dry');
    expect(healerConfigFromEnv({ HEAL_DEGRADED: 'OFF' }).degradedMode).toBe('off');
  });
});
