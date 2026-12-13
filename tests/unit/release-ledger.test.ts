// Known-good / known-bad release ledger and its use by the pre-filter (server/src/pipeline/release-ledger.ts); Sonarr is faked.
import { describe, expect, it } from 'vitest';
import { ReleaseLedger, itemKeyOf, ledgerConfigFromEnv } from '../../server/src/pipeline/release-ledger';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type ArrRelease } from '../../server/src/pipeline/release-prefilter';
import { IMPORT_REPAIR_SINCE } from '../../server/src/usenet/rar-set';
import { checkArrRequest } from '../contract/arr-spec';

const D = 86_400_000;
const mk = (now: () => number = Date.now, audit: string[] = []) => {
  const rows = new Map<string, string>();
  const store = { load: () => [...rows].map(([key, value]) => ({ key, value, at: now() })), save: (k: string, v: string) => void rows.set(k, v), remove: (k: string) => void rows.delete(k) };
  return { rows, store, ledger: new ReleaseLedger(ledgerConfigFromEnv({}), store, now, (a) => void audit.push(a)) };
};

describe('ReleaseLedger', () => {
  it('a failed import from before the misnamed-RAR repair existed is no evidence: not marked, and old rows are forgotten (13 Dec 2026)', () => {
    const before = IMPORT_REPAIR_SINCE - 3_600_000;
    const now = () => IMPORT_REPAIR_SINCE + 3_600_000;
    const rows = new Map<string, string>([['b|radarr|tmdb:31655|the.terror.1963.1080p.bluray.x264-kaka|movie', JSON.stringify({ app: 'radarr', scope: 'tmdb:31655', item: 'movie', title: 'The.Terror.1963.1080p.BluRay.x264-KaKa', group: 'kaka', at: before, src: 'history' })]]);
    const store = { load: () => [...rows].map(([key, value]) => ({ key, value, at: before })), save: (k: string, v: string) => void rows.set(k, v), remove: (k: string) => void rows.delete(k) };
    const l = new ReleaseLedger(ledgerConfigFromEnv({}), store, now);
    expect(l.isBad('radarr', 'tmdb:31655', 'The.Terror.1963.1080p.BluRay.x264-KaKa')).toBe(false);
    expect(rows.size).toBe(0);
    l.ingestHistory('radarr', 'tmdb:31655', [{ eventType: 'downloadFailed', sourceTitle: 'The.Terror.1963.1080p.BluRay.x264-KaKa', date: new Date(before).toISOString() }], () => 'movie');
    expect(l.isBad('radarr', 'tmdb:31655', 'The.Terror.1963.1080p.BluRay.x264-KaKa')).toBe(false);
    l.ingestHistory('radarr', 'tmdb:31655', [{ eventType: 'downloadFailed', sourceTitle: 'The.Terror.1963.1080p.BluRay.x264-KaKa', date: new Date(now()).toISOString() }], () => 'movie');
    expect(l.isBad('radarr', 'tmdb:31655', 'The.Terror.1963.1080p.BluRay.x264-KaKa')).toBe(true);
  });
  it('good per item, persisted; a failure removes it; bad entries expire after 10 days', () => {
    let t = Date.now();
    const audit: string[] = [];
    const { ledger, store } = mk(() => t, audit);
    ledger.markGood('sonarr', 'tmdb:1', 'S01E02', 'Avatar.S01E02.1080p-NTb', { src: 'history', size: 100 });
    expect(ledger.goodFor('sonarr', 'tmdb:1', 'S01E02')?.group).toBe('ntb');
    expect(ledger.goodFor('sonarr', 'tmdb:1', 'S01E03')).toBeUndefined();
    expect(new ReleaseLedger(ledgerConfigFromEnv({}), store, () => t).goodFor('sonarr', 'tmdb:1', 'S01E02')).toBeDefined(); // survives a restart
    ledger.markBad('sonarr', 'tmdb:1', 'S01E02', 'Avatar.S01E02.1080p-NTb', 'history', t);
    expect(ledger.goodFor('sonarr', 'tmdb:1', 'S01E02')).toBeUndefined();
    ledger.markGood('sonarr', 'tmdb:1', 'S01E02', 'Avatar.S01E02.1080p-NTb', { src: 'history' }); // a failure on record wins
    expect(ledger.goodFor('sonarr', 'tmdb:1', 'S01E02')).toBeUndefined();
    t += 11 * D;
    expect(ledger.isBad('sonarr', 'tmdb:1', 'Avatar.S01E02.1080p-NTb')).toBe(false);
    expect(audit).toContain('release.ledger.good');
    expect(audit).toContain('release.ledger.bad');
  });

  it('group reputation: trusted after importing for another item; distrusted after failing for 2 items and never imported', () => {
    const { ledger } = mk();
    ledger.markGood('sonarr', 's', 'S01E01', 'A.S01E01-NTb', { src: 'history' });
    ledger.markBad('sonarr', 's', 'S01E01', 'A.S01E01-playWEB', 'history');
    expect(ledger.distrustedGroups('sonarr', 's').size).toBe(0);
    ledger.markBad('sonarr', 's', 'S01E02', 'A.S01E02-playWEB', 'history');
    expect([...ledger.distrustedGroups('sonarr', 's')]).toEqual(['playweb']);
    expect([...ledger.trustedGroups('sonarr', 's').keys()]).toEqual(['ntb']);
    expect(ledger.hasReputation('sonarr', 's')).toBe(true);
    expect(ledger.hasReputation('sonarr', 'other')).toBe(false);
  });

  it('ingests history: imported = good (with size from the grab), downloadFailed = bad', () => {
    const { ledger } = mk();
    const now = new Date().toISOString();
    ledger.ingestHistory('sonarr', 's', [
      { eventType: 'grabbed', downloadId: 'd1', sourceTitle: 'A.S01E02-NTb', date: now, data: { size: '1500000000', indexer: 'NZBgeek' } },
      { eventType: 'downloadFolderImported', downloadId: 'd1', sourceTitle: 'A.S01E02-NTb', date: now },
      { eventType: 'downloadFailed', sourceTitle: 'A.S01E02-playWEB', date: now },
    ], () => 'S01E02');
    expect(ledger.goodFor('sonarr', 's', 'S01E02')).toMatchObject({ size: 1_500_000_000, indexer: 'NZBgeek' });
    expect(ledger.isBad('sonarr', 's', 'A.S01E02-playWEB')).toBe(true);
  });

  it('RELEASE_LEDGER=off records and returns nothing', () => {
    const l = new ReleaseLedger(ledgerConfigFromEnv({ RELEASE_LEDGER: 'off' }));
    l.markGood('sonarr', 's', 'S01E01', 'A-NTb', { src: 'history' });
    expect(l.goodFor('sonarr', 's', 'S01E01')).toBeUndefined();
    expect(l.enabled).toBe(false);
  });
});

// ---- the pre-filter with the ledger ----
const rel = (title: string, o: Partial<ArrRelease> = {}): ArrRelease => ({ guid: `g-${title}`, indexerId: 3, indexer: 'NZBgeek', title, size: 1_500_000_000, protocol: 'usenet', approved: true, rejected: false, downloadAllowed: true, qualityWeight: 100, ...o });
function sonarr(o: { releases?: ArrRelease[]; history?: unknown[]; episodeHistory?: unknown[]; pushRejected?: boolean; blocklist?: unknown[] }) {
  const calls: { method: string; path: string; query: string; body?: unknown }[] = [];
  const fetchImpl = (async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    calls.push({ method, path: u.pathname, query: u.search, body: init?.body ? JSON.parse(init.body) : undefined });
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    if (u.pathname === '/api/v3/blocklist') return ok({ records: o.blocklist ?? [] });
    if (u.pathname === '/api/v3/history/series') return ok(o.history ?? []);
    if (u.pathname === '/api/v3/history') return ok({ records: o.episodeHistory ?? [] });
    if (u.pathname === '/api/v3/release/push') return ok([{ title: 'x', rejected: !!o.pushRejected, approved: !o.pushRejected }]);
    if (u.pathname === '/api/v3/release' && method === 'GET') return ok(o.releases ?? []);
    if (u.pathname === '/api/v3/release') return ok({});
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: { url: 'http://s', apiKey: 'K' }, seriesId: 7, itemId: 103, label: 'Avatar S01E03', ledgerScope: 'tmdb:55', season: 1, episode: 3 };
const setup = (f: ReturnType<typeof sonarr>, seed?: (l: ReleaseLedger) => void) => {
  const audits: string[] = [];
  const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  const { ledger } = mk();
  seed?.(ledger);
  const pf = new ReleasePrefilter(cfg, { fetchImpl: f.fetchImpl, memory: new DeadReleaseMemory(cfg), ledger, audit: { add: (e) => void audits.push(e.action) } });
  return { pf, ledger, audits };
};
const grabbed = { eventType: 'grabbed', sourceTitle: 'Avatar.S01E03.1080p-NTb', data: { downloadUrl: 'https://nzbgeek/getnzb?apikey=SECRET', publishedDate: '2026-11-01T00:00:00Z' } };

describe('pre-filter + ledger', () => {
  it('a re-request of an item that imported before pushes that release straight back: no search at all', async () => {
    const f = sonarr({ episodeHistory: [grabbed] });
    const { pf, audits } = setup(f, (l) => l.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'verify', verified: true }));
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, via: 'ledger-push' });
    expect(f.calls.some((c) => c.path === '/api/v3/release' && c.method === 'GET')).toBe(false); // no search
    const push = f.calls.find((c) => c.path === '/api/v3/release/push')!;
    expect(push.body).toMatchObject({ title: 'Avatar.S01E03.1080p-NTb', protocol: 'usenet' });
    for (const c of f.calls) expect(checkArrRequest('sonarr', c.method, c.path, new URLSearchParams(c.query), c.body)).toEqual([]);
    expect(audits).toContain('release.ledger.push');
    expect(JSON.stringify(audits)).not.toContain('SECRET');
  });

  it('the stored NZB goes back first: no arr history needed (the item was deleted and re-added) and no indexer asked (9 Dec, Wildwood)', async () => {
    const f = sonarr({ episodeHistory: [] });
    const { ledger } = mk();
    ledger.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'verify', verified: true });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const asked: string[] = [];
    const audits: { action: string; detail?: unknown }[] = [];
    const pf = new ReleasePrefilter(cfg, { fetchImpl: f.fetchImpl, memory: new DeadReleaseMemory(cfg), ledger, audit: { add: (e) => void audits.push(e) }, localNzb: { urlFor: async (r) => (asked.push(r), `http://nas:8473/api/hooks/nzb/${encodeURIComponent(r)}.nzb?token=T`) } });
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, via: 'ledger-push' });
    expect(out.reason).toMatch(/stored NZB/);
    expect(asked).toEqual(['Avatar.S01E03.1080p-NTb']);
    const push = f.calls.find((c) => c.path === '/api/v3/release/push')!;
    expect(push.body).toMatchObject({ title: 'Avatar.S01E03.1080p-NTb', protocol: 'usenet', downloadUrl: 'http://nas:8473/api/hooks/nzb/Avatar.S01E03.1080p-NTb.nzb?token=T' });
    expect(f.calls.some((c) => c.path === '/api/v3/release' && c.method === 'GET')).toBe(false);
    for (const c of f.calls) expect(checkArrRequest('sonarr', c.method, c.path, new URLSearchParams(c.query), c.body)).toEqual([]);
    expect(audits.find((a) => a.action === 'release.ledger.push')?.detail).toMatchObject({ from: 'local' });
  });

  it('knownLocal: a played-before item with its NZB stored needs no resolve-ahead search; anything else does', async () => {
    const { ledger } = mk();
    ledger.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'verify', verified: true });
    ledger.markGood('radarr', 'tmdb:791523', 'movie', 'Wildwood.2026.2160p-BYNDR', { src: 'proven', verified: true });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const stored = new Set(['Avatar.S01E03.1080p-NTb', 'Wildwood.2026.2160p-BYNDR']);
    const pf = new ReleasePrefilter(cfg, { memory: new DeadReleaseMemory(cfg), ledger, localNzb: { urlFor: async (r) => (stored.has(r) ? `http://x/${r}.nzb` : null) } });
    expect(await pf.knownLocal('sonarr', 'tmdb:55', 1, 3)).toBe('Avatar.S01E03.1080p-NTb');
    expect(await pf.knownLocal('radarr', 'tmdb:791523')).toBe('Wildwood.2026.2160p-BYNDR');
    expect(await pf.knownLocal('sonarr', 'tmdb:55', 1, 4)).toBeNull();
    stored.clear();
    expect(await pf.knownLocal('radarr', 'tmdb:791523')).toBeNull();
    expect(await new ReleasePrefilter(cfg, { memory: new DeadReleaseMemory(cfg), ledger }).knownLocal('radarr', 'tmdb:791523')).toBeNull();
  });

  it('a refused push is on the record with the arr\'s reason', async () => {
    const f = sonarr({ episodeHistory: [], pushRejected: true, releases: [] });
    const { ledger } = mk();
    ledger.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'verify', verified: true });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const audits: { action: string; detail?: Record<string, unknown> }[] = [];
    const pf = new ReleasePrefilter(cfg, { fetchImpl: f.fetchImpl, memory: new DeadReleaseMemory(cfg), ledger, audit: { add: (e) => void audits.push(e as never) }, localNzb: { urlFor: async (r) => `http://nas:8473/api/hooks/nzb/${r}.nzb?token=T` } });
    await pf.searchAndGrab(REQ);
    const a = audits.find((x) => x.action === 'release.ledger.push-refused');
    expect(a?.detail).toMatchObject({ title: 'Avatar.S01E03.1080p-NTb', local: true });
    expect(JSON.stringify(a)).not.toContain('token=');
  });

  it('a pushed film grabbed again by Radarr\'s own search-on-add: the later queue row is dropped (never blocklisted), a queued MoviesSearch cancelled (9 Dec, Spider-Verse)', async () => {
    const calls: { method: string; path: string; query: string }[] = [];
    let queue: { id: number; movieId: number }[] = [];
    const fetchImpl = (async (url: string, init?: { method?: string }) => {
      const u = new URL(url);
      const method = init?.method ?? 'GET';
      calls.push({ method, path: u.pathname, query: u.search });
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (u.pathname === '/api/v3/release/push') { queue = [{ id: 89, movieId: 67 }, { id: 90, movieId: 67 }]; return ok([{ title: 'x', approved: true }]); }
      if (u.pathname === '/api/v3/queue' && method === 'GET') return ok({ records: queue });
      if (u.pathname.startsWith('/api/v3/queue/') && method === 'DELETE') { queue = queue.filter((r) => `/api/v3/queue/${r.id}` !== u.pathname); return ok({}); }
      if (u.pathname === '/api/v3/command' && method === 'GET') return ok([{ id: 5, name: 'MoviesSearch', status: 'queued', body: { movieIds: [67] } }, { id: 6, name: 'MoviesSearch', status: 'queued', body: { movieIds: [1] } }]);
      if (u.pathname.startsWith('/api/v3/command/') && method === 'DELETE') return ok({});
      if (u.pathname === '/api/v3/history/movie') return ok([]);
      if (u.pathname === '/api/v3/blocklist') return ok({ records: [] });
      return ok([]);
    }) as unknown as typeof fetch;
    const { ledger } = mk();
    ledger.markGood('radarr', 'tmdb:324857', 'movie', 'Spider-Verse.2018.2160p-MgB', { src: 'proven', verified: true });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0, oneGrabPollMs: 5 };
    const pf = new ReleasePrefilter(cfg, { fetchImpl, memory: new DeadReleaseMemory(cfg), ledger, localNzb: { urlFor: async (r) => `http://nas:8473/api/hooks/nzb/${r}.nzb?token=T` } });
    const out = await pf.searchAndGrab({ kind: 'radarr', app: 'radarr', e: { url: 'http://r', apiKey: 'K' }, itemId: 67, label: 'Spider-Verse', ledgerScope: 'tmdb:324857' });
    expect(out).toMatchObject({ handled: true, via: 'ledger-push' });
    await new Promise((r) => setTimeout(r, 300));
    const del = calls.filter((c) => c.method === 'DELETE');
    expect(del.map((c) => c.path)).toContain('/api/v3/queue/90');
    expect(del.map((c) => c.path)).not.toContain('/api/v3/queue/89');
    expect(del.find((c) => c.path === '/api/v3/queue/90')!.query).toContain('blocklist=false');
    expect(del.map((c) => c.path)).toContain('/api/v3/command/5');
    expect(del.map((c) => c.path)).not.toContain('/api/v3/command/6');
  });

  it('no stored NZB: the arr history link is used as before', async () => {
    const f = sonarr({ episodeHistory: [grabbed] });
    const { ledger } = mk();
    ledger.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'verify', verified: true });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(cfg, { fetchImpl: f.fetchImpl, memory: new DeadReleaseMemory(cfg), ledger, localNzb: { urlFor: async () => null } });
    expect(await pf.searchAndGrab(REQ)).toMatchObject({ handled: true, via: 'ledger-push' });
    expect(f.calls.find((c) => c.path === '/api/v3/release/push')!.body).toMatchObject({ downloadUrl: 'https://nzbgeek/getnzb?apikey=SECRET' });
  });

  it('the arr rejecting the push (profile, cutoff, blocklist) falls through to the search, still preferring the remembered release', async () => {
    const f = sonarr({ episodeHistory: [grabbed], pushRejected: true, releases: [rel('Avatar.S01E03-OTHER', { guid: 'g1' }), rel('Avatar.S01E03.1080p-NTb', { guid: 'g2' })] });
    const { pf } = setup(f, (l) => l.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'history' }));
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, via: 'ledger-pick' });
    expect(f.calls.find((c) => c.method === 'POST' && c.path === '/api/v3/release')!.body).toMatchObject({ guid: 'g2' });
  });

  it('never pushes or picks a blocklisted remembered release', async () => {
    const f = sonarr({ episodeHistory: [grabbed], blocklist: [{ sourceTitle: 'Avatar.S01E03.1080p-NTb', message: 'x', date: new Date().toISOString(), episodeIds: [103] }], releases: [rel('Avatar.S01E03.1080p-NTb', { guid: 'g2' }), rel('Avatar.S01E03-OK', { guid: 'g3' })] });
    const { pf } = setup(f, (l) => l.markGood('sonarr', 'tmdb:55', 'S01E03', 'Avatar.S01E03.1080p-NTb', { src: 'history' }));
    const out = await pf.searchAndGrab(REQ);
    expect(f.calls.some((c) => c.path === '/api/v3/release/push')).toBe(false);
    expect(out.picked?.title).toBe('Avatar.S01E03-OK');
  });

  it('series reputation: a group that imported for other episodes goes first, but only inside the top quality tier', async () => {
    const f = sonarr({ releases: [rel('A.S01E03.x-OTHER', { guid: 'a' }), rel('A.S01E03.y-NTb', { guid: 'b' }), rel('A.S01E03.z-NTb', { guid: 'c', qualityWeight: 50 })] });
    const { pf } = setup(f, (l) => l.markGood('sonarr', 'tmdb:55', 'S01E01', 'A.S01E01-NTb', { src: 'history' }));
    const out = await pf.searchAndGrab({ ...REQ, season: 1, episode: 3 });
    expect(out).toMatchObject({ via: 'reputation', picked: { group: 'ntb', title: 'A.S01E03.y-NTb' } });
    // a trusted group in a LOWER tier is not promoted above the top tier
    const f2 = sonarr({ releases: [rel('A.S01E03.x-OTHER', { guid: 'a' }), rel('A.S01E03.z-NTb', { guid: 'c', qualityWeight: 50 })] });
    const out2 = await setup(f2, (l) => l.markGood('sonarr', 'tmdb:55', 'S01E01', 'A.S01E01-NTb', { src: 'history' })).pf.searchAndGrab(REQ);
    expect(out2.picked?.title).toBe('A.S01E03.x-OTHER');
  });

  it('series-level distrust skips groups that failed on two items (ledger, 10 days), nothing known → normal search', async () => {
    const f = sonarr({ releases: [rel('A.S01E03-playWEB', { guid: 'a' }), rel('A.S01E03-NTb', { guid: 'b' })] });
    const { pf } = setup(f, (l) => { l.markBad('sonarr', 'tmdb:55', 'S01E01', 'A.S01E01-playWEB', 'history'); l.markBad('sonarr', 'tmdb:55', 'S01E02', 'A.S01E02-playWEB', 'history'); });
    expect((await pf.searchAndGrab(REQ)).picked?.group).toBe('ntb');
    const none = sonarr({ releases: [rel('A-NTb')] });
    expect((await setup(none).pf.searchAndGrab(REQ)).handled).toBe(false);
    expect(none.calls.some((c) => c.path === '/api/v3/release')).toBe(false);
  });
});
