// Sports replays stored on the NAS (12 Dec 2026, Edison: replays leave like movies, recordings stay; everything downloaded is visible and a
// delete really deletes): the retention rule, the Sportarr + Jellyfin store, and the janitor / Manage storage paths, against fakes.
// Also the janitor's dead-request sweep (a Seerr request no arr has, which "Requested by You" would otherwise hold forever).
import { describe, expect, it } from 'vitest';
import { replayLeavesAt, replaysDue, sameReplayFile, type ReplayCopy } from '../../shared/replay-retention';
import { ReplayStore, type ReplayJellyfinFile } from '../../server/src/sports/replay-store';
import { Janitor, janitorConfigFromEnv, type JanitorDeps } from '../../server/src/pipeline/janitor';
import type { SeerrClient } from '../../server/src/upstream/seerr';

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse('2026-12-12T18:00:00Z');
const R = { idleDays: 0.5, unstartedDays: 1 };
const copy = (o: Partial<ReplayCopy> = {}): ReplayCopy => ({ id: 'sports:1:169:1', leagueId: 1, eventId: 169, fileId: 1, league: 'Formula 1', title: 'Abu Dhabi Grand Prix - Race', path: '/media/sports/Formula 1/Season 2026/race.mkv', sizeBytes: 6e9, addedAt: NOW - 2 * H, itemIds: ['jf1'], lastPlayedAt: null, playingNow: false, ...o });

describe('replay retention (same windows as films: 12 h after the last play, 24 h unstarted)', () => {
  it('unstarted: leaves 24 h after it arrived', () => {
    expect(replayLeavesAt(copy({ addedAt: NOW }), R)).toBe(NOW + D);
    expect(replaysDue([copy({ addedAt: NOW - 23 * H })], NOW, R)).toEqual([]);
    expect(replaysDue([copy({ addedAt: NOW - 25 * H })], NOW, R).map((x) => x.why)).toEqual(['never started']);
  });
  it('played: leaves 12 h after the last play by anyone, finished or not', () => {
    expect(replayLeavesAt(copy({ addedAt: NOW - 5 * D, lastPlayedAt: NOW - 2 * H }), R)).toBe(NOW + 10 * H);
    expect(replaysDue([copy({ addedAt: NOW - 5 * D, lastPlayedAt: NOW - 13 * H })], NOW, R).map((x) => x.why)).toEqual(['not played for a while']);
  });
  it('playing now (or paused) never leaves; unknown arrival is kept', () => {
    expect(replayLeavesAt(copy({ addedAt: NOW - 9 * D, playingNow: true }), R)).toBeNull();
    expect(replayLeavesAt(copy({ addedAt: null }), R)).toBeNull();
  });
  it('Sportarr and Jellyfin paths match by full path or file name', () => {
    expect(sameReplayFile('/media/sports/F1/a.mkv', '/mnt/media/sports/F1/a.mkv')).toBe(true);
    expect(sameReplayFile('/media/sports/F1/a.mkv', '/media/sports/F1/b.mkv')).toBe(false);
    expect(sameReplayFile(null, '/x')).toBe(false);
  });
});

/** a fake Sportarr: leagues, files per league, DELETE of an event file (the file then reads as gone) */
function fakeSportarr(o: { deleteForgets?: boolean } = {}) {
  const calls: string[] = [];
  const files = [
    { id: 1, eventId: 169, eventTitle: 'Abu Dhabi Grand Prix - Race', filePath: '/media/sports/Formula 1/Season 2026/race.mkv', size: 6645485655, added: '2026-12-11T23:20:39Z', exists: true },
    { id: 4, eventId: 159, eventTitle: 'Las Vegas Grand Prix - Race', filePath: '/media/sports/Formula 1/Season 2026/vegas.mkv', size: 2811658403, added: '2026-12-12T13:58:00Z', exists: true },
  ];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    calls.push(`${m} ${u.pathname}`);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET' && u.pathname === '/api/leagues') return json([{ id: 1, name: 'Formula 1' }]);
    if (m === 'GET' && u.pathname === '/api/leagues/1/files') return json({ leagueId: 1, files });
    let x = u.pathname.match(/^\/api\/events\/(\d+)\/files$/);
    if (m === 'GET' && x) return json(files.filter((f) => f.eventId === Number(x![1])));
    x = u.pathname.match(/^\/api\/events\/(\d+)\/files\/(\d+)$/);
    if (m === 'DELETE' && x) {
      const i = files.findIndex((f) => f.id === Number(x![2]));
      if (i >= 0 && o.deleteForgets !== false) files.splice(i, 1);
      return new Response(null, { status: i >= 0 ? 200 : 404 });
    }
    return json({ message: 'nope' }, 404);
  }) as typeof fetch;
  return { calls, files, fetchImpl };
}

function fakeJf(o: { playing?: string[]; extra?: ReplayJellyfinFile[]; lastPlayed?: Record<string, number> } = {}) {
  const deleted: string[] = [];
  const refreshed: string[] = [];
  let items: ReplayJellyfinFile[] = [
    { id: 'jf-race', path: '/media/sports/Formula 1/Season 2026/race.mkv', name: 'Abu Dhabi Grand Prix - Race', league: 'Formula 1', created: Date.parse('2026-12-11T23:20:17Z'), lastPlayed: o.lastPlayed?.['jf-race'] ?? null },
    { id: 'jf-vegas', path: '/media/sports/Formula 1/Season 2026/vegas.mkv', name: 'Las Vegas Grand Prix - Race', league: 'Formula 1', created: Date.parse('2026-12-12T13:58:20Z'), lastPlayed: o.lastPlayed?.['jf-vegas'] ?? null },
    ...(o.extra ?? []),
  ];
  return {
    deleted, refreshed,
    jf: {
      sportsFiles: async () => items,
      playingNow: async () => new Set(o.playing ?? []),
      deleteItem: async (id: string) => {
        if (!items.some((i) => i.id === id)) throw Object.assign(new Error('Not found'), { response: { status: 404 } });
        items = items.filter((i) => i.id !== id);
        deleted.push(id);
      },
      refreshSportsFolder: async (p: string) => void refreshed.push(p),
    },
  };
}

describe('ReplayStore (Sportarr + Jellyfin)', () => {
  it('lists every replay file, joined to its Jellyfin item, plus files only Jellyfin knows', async () => {
    const sp = fakeSportarr();
    const j = fakeJf({ playing: ['jf-vegas'], extra: [{ id: 'jf-hand', path: '/media/sports/UFC/ufc300.mkv', name: 'UFC 300', league: 'UFC', created: NOW - 3 * D, lastPlayed: null }] });
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: j.jf });
    const l = await store.list();
    expect(l.map((c) => [c.id, c.itemIds, c.sizeBytes, c.playingNow])).toEqual([
      ['sports:1:169:1', ['jf-race'], 6645485655, false],
      ['sports:1:159:4', ['jf-vegas'], 2811658403, true],
      ['sports:jf:jf-hand', ['jf-hand'], 0, false],
    ]);
    expect(l[0]!.addedAt).toBe(Date.parse('2026-12-11T23:20:39Z'));
  });

  it("the app's own plays count as plays", async () => {
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: fakeSportarr().fetchImpl, jf: fakeJf({ lastPlayed: { 'jf-race': NOW - 5 * H } }).jf, lastPlayedInApp: (ids) => (ids.includes('jf-race') ? NOW - H : null) });
    expect((await store.list())[0]!.lastPlayedAt).toBe(NOW - H);
  });

  it('remove: Sportarr forgets the file, Jellyfin deletes item + file, the league is refreshed, then it is read back', async () => {
    const sp = fakeSportarr();
    const j = fakeJf();
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: j.jf });
    const c = (await store.list())[0]!;
    expect(await store.remove(c)).toEqual({ sportarr: true, jellyfinItems: ['jf-race'] });
    expect(sp.calls).toContain('DELETE /api/events/169/files/1');
    expect(j.deleted).toEqual(['jf-race']);
    expect(j.refreshed).toEqual([c.path]);
    expect((await store.list()).map((x) => x.id)).toEqual(['sports:1:159:4']);
  });

  it('remove reports an error when Sportarr still lists the file', async () => {
    const sp = fakeSportarr({ deleteForgets: false });
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: fakeJf().jf });
    await expect(store.remove((await store.list())[0]!)).rejects.toThrow(/still lists/);
  });

  it('a Jellyfin item already gone is not an error; a file only Jellyfin knows is deleted through Jellyfin', async () => {
    const j = fakeJf({ extra: [{ id: 'jf-hand', path: '/media/sports/UFC/ufc300.mkv', name: 'UFC 300', league: 'UFC', created: NOW - 3 * D, lastPlayed: null }] });
    const sp = fakeSportarr();
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: j.jf });
    const hand = (await store.list()).find((c) => c.id === 'sports:jf:jf-hand')!;
    expect(await store.remove(hand)).toEqual({ sportarr: false, jellyfinItems: ['jf-hand'] });
    expect(await store.remove({ ...hand })).toEqual({ sportarr: false, jellyfinItems: [] });
    expect(sp.calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);
  });

  it('a Sportarr that cannot be read throws (a half list never drives a removal)', async () => {
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch, jf: fakeJf().jf });
    await expect(store.list()).rejects.toThrow(/HTTP 500/);
  });
});

/** a janitor with no Radarr / Sonarr content: only the replay and dead-request paths have work */
function janitorWith(o: { env?: Record<string, string>; store?: ReplayStore; seerr?: Partial<SeerrClient>; radarrMovies?: unknown[]; sonarrSeries?: unknown[] }) {
  const audit: { action: string; target?: string; ok?: boolean; detail?: Record<string, unknown> }[] = [];
  const removedKeys: string[][] = [];
  const arrFetch = (async (url: string) => {
    const u = new URL(url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.pathname === '/api/v3/movie') return json(o.radarrMovies ?? []);
    if (u.pathname === '/api/v3/series') return json(o.sonarrSeries ?? []);
    if (u.pathname === '/api/v3/queue') return json({ records: [] });
    if (u.pathname === '/api/v3/rootfolder') return json([{ path: '/media/movies' }, { path: '/media/tv' }]);
    return json([]);
  }) as typeof fetch;
  const deps: JanitorDeps = {
    instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://radarr', apiKey: 'r' } }, { name: 'sonarr', kind: 'sonarr', e: { url: 'http://sonarr', apiKey: 's' } }],
    seerr: (o.seerr as SeerrClient) ?? null,
    ledgerRows: () => [],
    refreshLibrary: async () => 0,
    afterRemoval: (k) => void removedKeys.push(k),
    audit: { add: (e) => void audit.push(e) },
    replays: o.store,
    fetchImpl: arrFetch,
  };
  const jan = new Janitor(janitorConfigFromEnv({ JANITOR: 'on', ...(o.env ?? {}) }), deps);
  jan.clock = () => NOW;
  return { jan, audit, removedKeys };
}

describe('janitor: replays leave on the time rules', () => {
  it('removes the replay whose time is up, keeps the newer one and the one being played', async () => {
    // race arrived 11 Dec 23:20 (18.7 h before NOW): not yet; vegas 4 h ago: not yet. Move the clock a day on.
    const sp = fakeSportarr();
    const j = fakeJf({ playing: ['jf-vegas'] });
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: j.jf });
    const { jan, audit } = janitorWith({ store });
    let out = await jan.run('schedule');
    expect(out.actions.filter((a) => a.action === 'delete-replay')).toEqual([]);
    jan.clock = () => NOW + D;
    out = await jan.run('schedule');
    expect(out.actions.filter((a) => a.action === 'delete-replay').map((a) => [a.title, a.ok, a.dry])).toEqual([['Abu Dhabi Grand Prix - Race', true, false]]);
    expect(j.deleted).toEqual(['jf-race']);
    expect(audit.filter((a) => a.action === 'janitor.delete-replay').map((a) => [a.target, a.ok])).toEqual([['sports:1:169:1', true]]);
    expect(out.freedBytes).toBe(6645485655);
  });

  it('JANITOR=dry only audits; JANITOR_REPLAYS=off leaves replays alone', async () => {
    const sp = fakeSportarr();
    const j = fakeJf();
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: j.jf });
    const dry = janitorWith({ store, env: { JANITOR: 'dry' } });
    dry.jan.clock = () => NOW + 2 * D;
    const out = await dry.jan.run('manual');
    expect(out.actions.filter((a) => a.action === 'delete-replay').every((a) => a.dry)).toBe(true);
    expect(j.deleted).toEqual([]);
    const off = janitorWith({ store, env: { JANITOR_REPLAYS: 'off' } });
    off.jan.clock = () => NOW + 2 * D;
    await off.jan.run('manual');
    expect(j.deleted).toEqual([]);
  });

  it('Sportarr unreadable: an error, nothing removed', async () => {
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: (async () => new Response('x', { status: 503 })) as unknown as typeof fetch, jf: fakeJf().jf });
    const { jan } = janitorWith({ store });
    jan.clock = () => NOW + 5 * D;
    const out = await jan.run('manual');
    expect(out.errors.join(' ')).toMatch(/Sports replays couldn't be read/);
    expect(out.done).toBe(0);
  });
});

describe('Manage storage lists and deletes replays', () => {
  it('replays are rows with a league and a leave time; a played-now one is kept', async () => {
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: fakeSportarr().fetchImpl, jf: fakeJf({ playing: ['jf-vegas'] }).jf });
    const { jan } = janitorWith({ store });
    const v = await jan.manageList();
    const rows = v.items.filter((i) => i.kind === 'replay');
    expect(rows.map((r) => [r.id, r.league, !!r.leavesAt, r.protectedWhy ?? null])).toEqual([
      ['sports:1:169:1', 'Formula 1', true, null],
      ['sports:1:159:4', 'Formula 1', false, 'someone is watching it'],
    ]);
  });

  it('preview, then confirm: the replay is gone from Sportarr and Jellyfin', async () => {
    const sp = fakeSportarr();
    const j = fakeJf();
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: sp.fetchImpl, jf: j.jf });
    const { jan, audit } = janitorWith({ store });
    const actor = { id: 'u1', name: 'Edison' };
    const p = await jan.manageDelete({ ids: ['sports:1:169:1'], dryRun: true, actor });
    expect(p.items.map((i) => [i.id, i.kind])).toEqual([['sports:1:169:1', 'replay']]);
    expect(j.deleted).toEqual([]);
    const r = await jan.manageDelete({ ids: ['sports:1:169:1'], confirm: p.confirm, actor });
    expect(r.errors).toEqual([]);
    expect(r.freedBytes).toBe(6645485655);
    expect(j.deleted).toEqual(['jf-race']);
    expect(sp.calls).toContain('DELETE /api/events/169/files/1');
    expect(audit.some((a) => a.action === 'janitor.manage.delete-replay' && a.ok)).toBe(true);
    expect((await jan.manageList()).items.some((i) => i.id === 'sports:1:169:1')).toBe(false);
  });

  it('a replay someone is watching is skipped unless the admin includes it', async () => {
    const j = fakeJf({ playing: ['jf-race'] });
    const store = new ReplayStore({ url: 'http://sp', apiKey: 'k', fetchImpl: fakeSportarr().fetchImpl, jf: j.jf });
    const { jan } = janitorWith({ store });
    const p = await jan.manageDelete({ ids: ['sports:1:169:1'], dryRun: true, actor: { id: 'u1', name: 'E' } });
    expect(p.skipped).toEqual([{ title: 'Abu Dhabi Grand Prix - Race', why: 'someone is watching it' }]);
  });
});

describe('janitor: requests that can never arrive are cleared', () => {
  const seerrWith = (reqs: unknown[]) => {
    const deleted: string[] = [];
    const seerr: Partial<SeerrClient> = {
      requests: (async () => ({ results: reqs })) as unknown as SeerrClient['requests'],
      movie: (async (id: number) => ({ mediaInfo: { id: 900 + id, requests: [{ id: 33 }] } })) as unknown as SeerrClient['movie'],
      tv: (async (id: number) => ({ mediaInfo: { id: 800 + id, requests: [{ id: 34 }] } })) as unknown as SeerrClient['tv'],
      deleteRequest: (async (id: number) => void deleted.push(`request ${id}`)) as unknown as SeerrClient['deleteRequest'],
      deleteMedia: (async (id: number) => void deleted.push(`media ${id}`)) as unknown as SeerrClient['deleteMedia'],
    };
    return { seerr, deleted };
  };
  const req = (o: { id: number; tmdbId: number; mediaType?: string; status?: number; mediaStatus?: number; createdAt: string; tvdbId?: number }) => ({ id: o.id, status: o.status ?? 2, createdAt: o.createdAt, media: { tmdbId: o.tmdbId, tvdbId: o.tvdbId, mediaType: o.mediaType ?? 'movie', status: o.mediaStatus ?? 3 } });

  it('a processing request no arr has, older than 3 days, is cleared; fresh, arr-held and available ones stay', async () => {
    const { seerr, deleted } = seerrWith([
      req({ id: 33, tmdbId: 10378, createdAt: '2026-10-30T01:21:00Z' }), // dead: not in Radarr
      req({ id: 59, tmdbId: 1236045, createdAt: '2026-11-05T08:43:00Z' }), // Radarr has it (unmonitored, kept by decision)
      req({ id: 159, tmdbId: 1765072, createdAt: '2026-12-12T13:36:00Z' }), // fresh
      req({ id: 77, tmdbId: 969681, createdAt: '2026-12-09T09:37:00Z', status: 5, mediaStatus: 5 }), // available
      req({ id: 34, tmdbId: 555, mediaType: 'tv', tvdbId: 777, createdAt: '2026-11-01T00:00:00Z' }), // Sonarr has it by tvdb id
    ]);
    const { jan, audit, removedKeys } = janitorWith({ seerr, radarrMovies: [{ id: 1, tmdbId: 1236045, title: 'Animals', path: '/media/movies/Animals', hasFile: false, monitored: false }], sonarrSeries: [{ id: 2, tvdbId: 777, title: 'X', path: '/media/tv/X' }] });
    const out = await jan.run('schedule');
    expect(deleted).toEqual(['request 33', `media ${900 + 10378}`]);
    expect(audit.filter((a) => a.action === 'janitor.dead-request').map((a) => [a.target, a.ok])).toEqual([['tmdb-movie-10378', true]]);
    expect(removedKeys).toContainEqual(['movie:10378']);
    expect(out.actions.filter((a) => a.action === 'clear-request')).toHaveLength(1);
  });

  it('dry mode only audits it', async () => {
    const { seerr, deleted } = seerrWith([req({ id: 33, tmdbId: 10378, createdAt: '2026-10-30T01:21:00Z' })]);
    const { jan, audit } = janitorWith({ seerr, env: { JANITOR: 'dry' } });
    await jan.run('manual');
    expect(deleted).toEqual([]);
    expect(audit.filter((a) => a.action === 'janitor.dead-request')[0]?.detail?.dryRun).toBe(true);
  });

  it('Radarr unreadable: nothing is cleared', async () => {
    const { seerr, deleted } = seerrWith([req({ id: 33, tmdbId: 10378, createdAt: '2026-10-30T01:21:00Z' })]);
    const { jan } = janitorWith({ seerr });
    (jan as unknown as { d: JanitorDeps }).d.fetchImpl = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    (jan as unknown as { fetchImpl: typeof fetch }).fetchImpl = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    await jan.run('manual');
    expect(deleted).toEqual([]);
  });
});
