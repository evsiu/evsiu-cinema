// Dead release-group memory + release pre-filter (server/src/pipeline/release-prefilter.ts); Sonarr is faked.
import { IMPORT_REPAIR_SINCE } from '../../server/src/usenet/rar-set';
import { describe, expect, it } from 'vitest';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, releaseGroupOf, releaseSig, type ArrRelease, type PrefilterConfig } from '../../server/src/pipeline/release-prefilter';
import { checkArrRequest } from '../contract/arr-spec';

const H = 3_600_000;
const E = { url: 'http://sonarr', apiKey: 'SECRET-KEY' };
const cfg = (o: Partial<PrefilterConfig> = {}): PrefilterConfig => ({ ...prefilterConfigFromEnv({}), refreshMs: 0, ...o });

describe('releaseGroupOf', () => {
  it('uses Sonarr\'s releaseGroup, else the tail after the last dash', () => {
    expect(releaseGroupOf('Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb')).toBe('ntb');
    expect(releaseGroupOf('Show.S01E02.1080p.WEB-DL.H.264-playWEB')).toBe('playweb');
    expect(releaseGroupOf('anything', 'AndreMor')).toBe('andremor');
    expect(releaseGroupOf('Show.S01E02.1080p.WEB-DL')).toBe('');
    expect(releaseGroupOf('Show.S01E02.1080p.WEB-DL.DUAL.5.1')).toBe('');
  });
});

describe('DeadReleaseMemory', () => {
  const c = { ttlMs: 24 * H, minFails: 2, minFailsMovies: 3, maxEntries: 3 };
  it('a group is dead only after failing for 2 distinct episodes of the same series', () => {
    let t = IMPORT_REPAIR_SINCE + H;
    const m = new DeadReleaseMemory(c, undefined, () => t);
    m.note('sonarr', 'series:1', 'playweb', 10, 'x-playWEB', t);
    m.note('sonarr', 'series:1', 'playweb', 10, 'x-playWEB', t); // same episode twice (the double grab) counts once
    expect(m.hasDead('sonarr', 'series:1')).toBe(false);
    m.note('sonarr', 'series:1', 'playweb', 11, 'y-playWEB', t);
    expect([...m.deadGroups('sonarr', 'series:1')]).toEqual(['playweb']);
    expect(m.hasDead('sonarr', 'series:2')).toBe(false); // other series: untouched
    t += 25 * H; // 24 h later it is forgotten
    expect(m.hasDead('sonarr', 'series:1')).toBe(false);
  });
  it('matches by group or as a whole word in the title; persists; is bounded', () => {
    const t = Date.now();
    const rows = new Map<string, string>();
    const store = { load: () => [...rows].map(([key, value]) => ({ key, value, at: t })), save: (k: string, v: string) => void rows.set(k, v), remove: (k: string) => void rows.delete(k) };
    const m = new DeadReleaseMemory(c, store);
    for (const id of [1, 2]) m.note('sonarr', 's', 'andremor', id, 'Show S01 AndreMor MULTI SKST', t);
    expect(m.match('sonarr', 's', 'Show.S01E03.AndreMor.MULTI.1080p')).toBe('andremor');
    expect(m.match('sonarr', 's', 'Show.S01E03.1080p-NTb')).toBeUndefined();
    expect(new DeadReleaseMemory(c, store).hasDead('sonarr', 's')).toBe(true); // survives a restart
    for (const g of ['a1', 'b2', 'c3', 'd4']) m.note('sonarr', 's', g, 1, g, t);
    expect(m.size).toBeLessThanOrEqual(3);
    expect(rows.size).toBeLessThanOrEqual(3);
  });
  it('failed imports from before the misnamed-RAR repair existed are no evidence: ignored, and old rows are forgotten (13 Dec 2026)', () => {
    const before = IMPORT_REPAIR_SINCE - H;
    const rows = new Map<string, string>([['radarr|movies|kaka', JSON.stringify({ app: 'radarr', scope: 'movies', group: 'kaka', ids: [1, 2, 3], samples: [], firstAt: before, lastAt: before })]]);
    const store = { load: () => [...rows].map(([key, value]) => ({ key, value, at: before })), save: (k: string, v: string) => void rows.set(k, v), remove: (k: string) => void rows.delete(k) };
    const m = new DeadReleaseMemory(c, store, () => IMPORT_REPAIR_SINCE + 2 * H);
    expect(m.hasDead('radarr', 'movies')).toBe(false);
    expect(rows.size).toBe(0);
    for (const id of [1, 2, 3]) m.note('radarr', 'movies', 'kaka', id, 'x-KaKa', before + 2 * H - 3 * H);
    expect(m.hasDead('radarr', 'movies')).toBe(false);
  });
  it('movies need 3 distinct movies', () => {
    const t = Date.now();
    const m = new DeadReleaseMemory(c, undefined, () => t);
    m.note('radarr', 'movies', 'bad', 1, 'a', t);
    m.note('radarr', 'movies', 'bad', 2, 'b', t);
    expect(m.hasDead('radarr', 'movies')).toBe(false);
    m.note('radarr', 'movies', 'bad', 3, 'c', t);
    expect(m.hasDead('radarr', 'movies')).toBe(true);
  });
});

// ---- a fake Sonarr ----
const rel = (title: string, o: Partial<ArrRelease> = {}): ArrRelease => ({ guid: `https://nzb/${title}?apikey=LEAK`, indexerId: 3, indexer: 'NZBgeek', title, size: 1_500_000_000, protocol: 'usenet', approved: true, rejected: false, downloadAllowed: true, ...o });
const failMsg = 'fast-fail segment check failed: no regular files were successfully processed';
function fakeSonarr(opts: { releases: ArrRelease[]; blocklist?: { sourceTitle: string; episodeIds: number[]; message?: string; date?: string }[]; searchFails?: boolean; grabFails?: boolean; history?: () => { eventType: string; date: string; sourceTitle: string }[] }) {
  const calls: { method: string; path: string; query: string; body?: unknown }[] = [];
  const fetchImpl = (async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname, query: u.search, body });
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    if (u.pathname === '/api/v3/blocklist') return ok({ records: (opts.blocklist ?? []).map((b, i) => ({ id: i, date: new Date().toISOString(), message: failMsg, ...b })) });
    if (u.pathname === '/api/v3/history' && opts.history) return ok({ records: opts.history() });
    if (u.pathname === '/api/v3/release' && method === 'GET') return opts.searchFails ? new Response('boom', { status: 500 }) : ok(opts.releases);
    if (u.pathname === '/api/v3/release' && method === 'POST') return opts.grabFails ? new Response('no', { status: 404 }) : ok({});
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const deadBlocklist = [
  { sourceTitle: 'Avatar.S01E01.1080p.WEB-DL-playWEB', episodeIds: [101] },
  { sourceTitle: 'Avatar.S01E02.1080p.WEB-DL-playWEB', episodeIds: [102] },
  { sourceTitle: 'Avatar.S01E01.AndreMor.MULTI.SKST-AndreMor', episodeIds: [101] },
  { sourceTitle: 'Avatar.S01E02.AndreMor.MULTI.SKST-AndreMor', episodeIds: [102] },
];
function build(f: ReturnType<typeof fakeSonarr>, c: Partial<PrefilterConfig> = {}) {
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  const config = cfg(c);
  const memory = new DeadReleaseMemory(config);
  const pf = new ReleasePrefilter(config, { fetchImpl: f.fetchImpl, memory, audit: { add: (e) => void audits.push(e) } });
  return { pf, audits, memory };
}
const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: E, seriesId: 7, itemId: 103, label: 'Avatar S01E03' };

describe('ReleasePrefilter', () => {
  it('no dead groups known: no interactive search, the caller runs the normal EpisodeSearch', async () => {
    const f = fakeSonarr({ releases: [rel('Avatar.S01E03-NTb')] });
    const { pf } = build(f);
    const out = await pf.searchAndGrab(REQ);
    expect(out.handled).toBe(false);
    expect(f.calls.some((c) => c.path === '/api/v3/release')).toBe(false);
  });

  it('drops dead groups and grabs the first release left, in Sonarr\'s order', async () => {
    const f = fakeSonarr({
      blocklist: deadBlocklist,
      releases: [rel('Avatar.S01E03.1080p.WEB-DL-playWEB'), rel('Avatar.S01E03.AndreMor.MULTI.SKST', { releaseGroup: 'AndreMor' }), rel('Avatar.S01E03.1080p.WEB-DL.DDP5.1-NTb', { guid: 'g-ntb', indexerId: 9 }), rel('Avatar.S01E03.720p-OTHER')],
    });
    const { pf, audits } = build(f);
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { group: 'ntb', rank: 2 }, dropped: { count: 2 } });
    const post = f.calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ guid: 'g-ntb', indexerId: 9 });
    expect(f.calls.find((c) => c.path === '/api/v3/release' && c.method === 'GET')!.query).toBe('?episodeId=103');
    // every request matches the Sonarr OpenAPI contract
    for (const c of f.calls) expect(checkArrRequest('sonarr', c.method, c.path, new URLSearchParams(c.query), c.body)).toEqual([]);
    // audited without secrets
    const a = audits.find((x) => x.action === 'release.prefilter.grab')!;
    expect(JSON.stringify(a)).not.toMatch(/LEAK|SECRET-KEY|apikey/i);
  });

  it('the arr grabbed it itself while we searched (its own search-on-add): grabs nothing, and the caller must not search again', async () => {
    let grabbedAt = '';
    const f = fakeSonarr({
      blocklist: deadBlocklist,
      releases: [rel('Avatar.S01E03.1080p.WEB-DL.DDP5.1-NTb', { guid: 'g-ntb', indexerId: 9 })],
      // a grab from before this search (the one a heal replaces) does not count; one made during it does
      history: () => [{ eventType: 'grabbed', date: grabbedAt || new Date(Date.now() - 3_600_000).toISOString(), sourceTitle: 'Avatar.S01E03.1080p.WEB-DL.DDP5.1-NTb' }],
    });
    const { pf } = build(f);
    grabbedAt = new Date().toISOString();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'skipped' });
    expect(f.calls.some((c) => c.path === '/api/v3/release' && c.method === 'POST')).toBe(false);
    for (const c of f.calls) expect(checkArrRequest('sonarr', c.method, c.path, new URLSearchParams(c.query), c.body)).toEqual([]);
  });

  it('an older grab in the arr history does not stop a new grab (a heal replacing a bad file)', async () => {
    const f = fakeSonarr({
      blocklist: deadBlocklist,
      releases: [rel('Avatar.S01E03.1080p.WEB-DL.DDP5.1-NTb', { guid: 'g-ntb', indexerId: 9 })],
      history: () => [{ eventType: 'grabbed', date: new Date(Date.now() - 3_600_000).toISOString(), sourceTitle: 'Avatar.S01E03.1080p.WEB-DL-playWEB' }],
    });
    const { pf } = build(f);
    expect(await pf.searchAndGrab(REQ)).toMatchObject({ handled: true, action: 'grabbed' });
  });

  it('never grabs a rejected, blocklisted, torrent or season-pack release, nor one already grabbed for this item', async () => {
    const f = fakeSonarr({
      blocklist: [...deadBlocklist, { sourceTitle: 'Avatar.S01E03.BLOCKED-GRP', episodeIds: [103], message: 'Manually marked as failed' }],
      releases: [rel('Avatar.S01E03-playWEB'), rel('Avatar.S01E03.rej-GRPA', { rejected: true, approved: false }), rel('Avatar.S01E03.BLOCKED-GRP'), rel('Avatar.S01E03.tor-GRPB', { protocol: 'torrent' }), rel('Avatar.S01.COMPLETE-GRPC', { fullSeason: true }), rel('Avatar.S01E03.good-GRPD', { guid: 'g-good' })],
    });
    const { pf } = build(f);
    const first = await pf.searchAndGrab(REQ);
    expect(first.picked?.title).toBe('Avatar.S01E03.good-GRPD');
    // the same request again: that release was grabbed already, nothing else is usable → falls back (no second POST of it)
    const second = await pf.searchAndGrab(REQ);
    expect(second.handled).toBe(false);
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('falls back to the automatic search when the interactive search errors, finds nothing usable, or the grab is refused', async () => {
    for (const o of [{ searchFails: true }, { releases: [rel('Avatar.S01E03-playWEB')] }, { releases: [rel('Avatar.S01E03-OK')], grabFails: true }]) {
      const f = fakeSonarr({ blocklist: deadBlocklist, releases: [], ...o });
      const { pf, audits } = build(f);
      const out = await pf.searchAndGrab(REQ);
      expect(out.handled).toBe(false);
      expect(out.action).toBe('fallback');
      expect(audits.some((a) => a.action === 'release.prefilter.fallback')).toBe(true);
    }
  });

  it('RELEASE_PREFILTER=off does nothing; dry searches and audits but grabs nothing', async () => {
    const off = fakeSonarr({ blocklist: deadBlocklist, releases: [rel('x-OK')] });
    expect((await build(off, { mode: 'off' }).pf.searchAndGrab(REQ)).handled).toBe(false);
    expect(off.calls).toHaveLength(0);
    expect(prefilterConfigFromEnv({ RELEASE_PREFILTER: 'off' }).mode).toBe('off');
    const dry = fakeSonarr({ blocklist: deadBlocklist, releases: [rel('Avatar.S01E03-OK')] });
    const d = build(dry, { mode: 'dry' });
    const out = await d.pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: false, action: 'dry', picked: { group: 'ok' } });
    expect(dry.calls.some((c) => c.method === 'POST')).toBe(false);
    expect(d.audits.some((a) => a.action === 'release.prefilter.dry')).toBe(true);
  });

  it('failures older than 24 h and manual / non-import failures do not make a group dead', async () => {
    const old = new Date(Date.now() - 30 * H).toISOString();
    const f = fakeSonarr({ blocklist: [
      { sourceTitle: 'A.S01E01-oldgrp', episodeIds: [1], date: old }, { sourceTitle: 'A.S01E02-oldgrp', episodeIds: [2], date: old },
      { sourceTitle: 'A.S01E01-manual', episodeIds: [1], message: 'Manually marked as failed' }, { sourceTitle: 'A.S01E02-manual', episodeIds: [2], message: 'Manually marked as failed' },
    ], releases: [] });
    const { pf, memory } = build(f);
    await pf.refresh(REQ);
    expect(memory.hasDead('sonarr', 'series:7')).toBe(false);
  });

  it('holdsRetry: the blocklist auditor leaves a dead group\'s release alone', async () => {
    const f = fakeSonarr({ blocklist: deadBlocklist, releases: [] });
    const { pf } = build(f);
    await pf.refresh(REQ);
    expect(pf.holdsRetry('sonarr', 'sonarr', { sourceTitle: 'Avatar.S01E04-playWEB', seriesId: 7 })).toMatch(/playweb/);
    expect(pf.holdsRetry('sonarr', 'sonarr', { sourceTitle: 'Avatar.S01E04-NTb', seriesId: 7 })).toBeUndefined();
  });

  it('release signatures: guid hash and title+size', () => {
    expect(releaseSig({ guid: 'a', title: 'T', size: 5 })).toHaveLength(2);
  });
});
