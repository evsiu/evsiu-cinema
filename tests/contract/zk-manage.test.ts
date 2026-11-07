// zk-manage · per-profile "Remove" / "Clear all" for Up Next and Recently played, and the admin "Manage storage" list + delete, against fake
// Jellyfin / Seerr / Radarr / Sonarr. Never live. What is guaranteed:
//   · removing from Up Next / Recently played is a per-profile marker: no media, ledger row or watched mark is deleted; it survives a restart of the
//     home snapshot, is the same for every device of the profile, never touches another profile, and playing the title again brings it back;
//   · Undo (restore) brings back exactly what was removed;
//   · Manage storage is admin-only; a delete is two steps (preview with exact titles / bytes / recoverable, then a one-time token);
//     anything somebody is watching, still downloading or outside the NAS media folders is skipped; every step is audited.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HomeData, ManageDeleteView, ManageView } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog';
import { loadConfig } from '../../server/src/config';
import type { Janitor } from '../../server/src/janitor';
import * as J from '../fixtures/jellyfin';
import { fakeArrMovie, fakeArrSeries, startFakeArrs, startFakes } from './fakes';

process.env.NODE_ENV = 'test';

const DAY = 86_400_000;
let fakes: Awaited<ReturnType<typeof startFakes>>;
let arrs: Awaited<ReturnType<typeof startFakeArrs>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let jan: Janitor;
let admin = '';
let kids = '';
const H = (s = admin) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;
const post = (url: string, payload: unknown, s = admin) => app.inject({ method: 'POST', url, headers: H(s), payload: payload as Record<string, unknown> });
const rows = async (s = admin) => ((await app.inject({ method: 'GET', url: '/api/home', headers: H(s) })).json() as HomeData).rows;
const audit = (action: string) => catalog.state.audit.list({ limit: 500 }).filter((a) => a.action === action);
const ep = (profile: string, tmdb: number, e: number, at: number, o: { pos?: number; played?: boolean } = {}) =>
  catalog.state.ledger.record(profile, { key: `ep:tmdb:${tmdb}:s1e${e}`, kind: 'episode', tmdb, season: 1, episode: e, title: `Fixture Series ${tmdb - 970000}`, durationSec: 3000, positionSec: o.pos ?? 0, played: o.played, at, source: 'report' });
const ids = (r: { items: { title: { id: string } }[] } | undefined) => (r?.items ?? []).map((i) => i.title.id).filter((id) => /^tmdb-tv-97000[123]$/.test(id));

beforeAll(async () => {
  fakes = await startFakes();
  arrs = await startFakeArrs();
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-zk-'));
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off' });
  ({ app, catalog } = (await buildApp(cfg, {
    janitorArrs: [{ name: 'radarr', kind: 'radarr', e: { url: arrs.radarrUrl, apiKey: 'rk' } }, { name: 'sonarr', kind: 'sonarr', e: { url: arrs.sonarrUrl, apiKey: 'sk' } }],
  })) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  jan = (app as unknown as { janitor: Janitor }).janitor;
  admin = await login(J.IDS.edison, '1234');
  kids = await login(J.IDS.kids);
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
  await arrs?.close();
});

describe('Up Next and Recently played: remove one, clear all, undo (per profile; nothing deleted)', () => {
  it('Remove from Recently played hides that title only; playing it again brings it back; another profile is unaffected', async () => {
    const edison = J.IDS.edison;
    await rows(); // the profile's home snapshot exists, so touchHome rebuilds it
    ep(edison, 970001, 1, Date.now() - 3 * DAY, { played: true });
    ep(edison, 970002, 1, Date.now() - DAY, { pos: 1200 });
    ep(edison, 970003, 1, Date.now() - 2 * 3600_000, { played: true });
    catalog.touchHome(edison);
    expect(ids((await rows()).find((r) => r.id === 'recent'))).toEqual(['tmdb-tv-970003', 'tmdb-tv-970002', 'tmdb-tv-970001']);
    const before = catalog.state.ledger.all().length;
    expect((await post('/api/recent/remove', { titleId: 'tmdb-tv-970002' })).statusCode).toBe(200);
    expect(ids((await rows()).find((r) => r.id === 'recent'))).toEqual(['tmdb-tv-970003', 'tmdb-tv-970001']);
    // removing from either list removes it from the other too, and no ledger row went
    expect(ids((await rows()).find((r) => r.id === 'upnext'))).not.toContain('tmdb-tv-970002');
    expect(catalog.state.ledger.all().length).toBe(before);
    expect(audit('recent.remove')[0]).toMatchObject({ ok: true, target: 'tmdb-tv-970002' });
    // the marker is stored server side (every device of the profile), and not for anyone else
    expect([...catalog.state.ledger.dismissed('recent', edison).keys()]).toEqual(['tmdb:show:970002']);
    expect([...catalog.state.ledger.dismissed('upnext', edison).keys()]).toEqual(['tmdb:show:970002']);
    expect(catalog.state.ledger.dismissed('recent', J.IDS.kids).size).toBe(0);
    // new watching re-adds it
    await new Promise((r) => setTimeout(r, 15));
    ep(edison, 970002, 1, Date.now(), { pos: 1500 });
    await new Promise((r) => setTimeout(r, 15));
    catalog.touchHome(edison);
    expect(ids((await rows()).find((r) => r.id === 'recent'))).toContain('tmdb-tv-970002');
    // undo of the removal of another title
    await post('/api/recent/remove', { titleId: 'tmdb-tv-970001' });
    expect(ids((await rows()).find((r) => r.id === 'recent'))).not.toContain('tmdb-tv-970001');
    expect((await post('/api/recent/restore', { titleIds: ['tmdb-tv-970001'] })).statusCode).toBe(200);
    expect(ids((await rows()).find((r) => r.id === 'recent'))).toContain('tmdb-tv-970001');
  });

  it('Clear Recently played reports the previous cut-off, and restore puts it back', async () => {
    const edison = J.IDS.edison;
    const shownBefore = ((await rows()).find((x) => x.id === 'recent')?.items ?? []).map((i) => i.title.id);
    const r = await post('/api/recent/clear', {});
    const prev = (r.json() as { prevClearedAt: number }).prevClearedAt;
    expect(prev).toBe(0);
    expect((await rows()).find((x) => x.id === 'recent')).toBeUndefined();
    expect((await post('/api/recent/restore', { clearedAt: prev, titleIds: shownBefore })).statusCode).toBe(200);
    expect(ids((await rows()).find((x) => x.id === 'recent')).length).toBeGreaterThan(0);
    expect(catalog.state.ledger.recentClearedAt(edison)).toBe(0);
  });

  it('Up Next: Remove drops one item, Clear all drops the list, Undo restores it; the media ledger is untouched and new watching re-adds', async () => {
    const edison = J.IDS.edison;
    catalog.touchHome(edison);
    const upBefore = ids((await rows()).find((x) => x.id === 'upnext'));
    expect(upBefore.length).toBeGreaterThanOrEqual(3);
    // Up Next tiles carry the EPISODE's own frame (TMDB still), never the series art
    const upItems = ((await rows()).find((x) => x.id === 'upnext')?.items ?? []).filter((i) => /^tmdb-tv-97000[123]$/.test(i.title.id) && i.episode);
    expect(upItems.length).toBeGreaterThanOrEqual(3);
    for (const i of upItems) {
      expect(i.episode!.still.kind).toBe('url');
      expect(decodeURIComponent((i.episode!.still as { url: string }).url)).toMatch(/\/s\d+e\d+x\d+\.jpg/);
    }
    const ledgerBefore = catalog.state.ledger.all().length;
    expect((await app.inject({ method: 'DELETE', url: '/api/continue/tmdb-tv-970003', headers: H() })).statusCode).toBe(204);
    expect(ids((await rows()).find((x) => x.id === 'upnext'))).not.toContain('tmdb-tv-970003');
    // one list for removal: the same title is gone from Recently played and Ready to play too
    for (const id of ['recent', 'ready']) expect(ids((await rows()).find((x) => x.id === id)), `${id} drops what Up Next removed`).not.toContain('tmdb-tv-970003');
    // clear all: everything visible in the row goes; the response names the ids so the app can offer Undo
    const c = await post('/api/continue/clear', {});
    expect(c.statusCode).toBe(200);
    const cleared = (c.json() as { titleIds: string[] }).titleIds;
    expect(cleared.length).toBeGreaterThan(0);
    expect(ids((await rows()).find((x) => x.id === 'upnext'))).toEqual([]);
    expect(catalog.state.ledger.all().length).toBe(ledgerBefore);
    expect(audit('continue.clear')[0]).toMatchObject({ ok: true });
    // another profile's Up Next is its own
    expect(catalog.state.ledger.dismissed('upnext', J.IDS.kids).size).toBe(0);
    // undo
    expect((await post('/api/continue/restore', { titleIds: [...cleared, 'tmdb-tv-970003'] })).statusCode).toBe(200);
    expect(ids((await rows()).find((x) => x.id === 'upnext')).sort()).toEqual(upBefore.sort());
    // a fresh play of a removed show re-adds it (and only it)
    await app.inject({ method: 'DELETE', url: '/api/continue/tmdb-tv-970001', headers: H() });
    expect(ids((await rows()).find((x) => x.id === 'upnext'))).not.toContain('tmdb-tv-970001');
    await new Promise((r) => setTimeout(r, 15));
    ep(edison, 970001, 2, Date.now(), { pos: 700 });
    catalog.touchHome(edison);
    expect(ids((await rows()).find((x) => x.id === 'upnext'))).toContain('tmdb-tv-970001');
  });

  it('a kids profile can tidy its own lists too, and cannot reach the admin routes', async () => {
    expect((await post('/api/recent/remove', { titleId: 'tmdb-tv-970001' }, kids)).statusCode).toBe(200);
    expect((await post('/api/continue/clear', {}, kids)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/admin/manage', headers: H(kids) })).statusCode).toBe(403);
    expect((await post('/api/admin/manage/delete', { ids: ['radarr:movie:11'], dryRun: true }, kids)).statusCode).toBe(403);
    expect((await post('/api/recent/remove', {})).statusCode).toBe(400);
  });
});

describe('Manage storage (admin): list, preview, delete', () => {
  const seed = () => {
    arrs.state.movies = [fakeArrMovie(11, J.HARBOR_TMDB, 'Quiet Harbor', Date.now() - 3 * DAY, 6e9), fakeArrMovie(12, 777001, 'Old Film', Date.now() - 9 * DAY, 4e9)];
    arrs.state.movies.push({ ...fakeArrMovie(13, 777002, 'Holiday Videos', Date.now() - 30 * DAY), path: '/media/photos/Holiday', movieFile: { id: 130, movieId: 13, path: '/media/photos/Holiday/v.mkv', relativePath: 'v.mkv', size: 1, dateAdded: new Date(Date.now() - 30 * DAY).toISOString() } });
    arrs.state.series = [];
    arrs.state.episodes = [];
    arrs.state.episodeFiles = [];
    fakeArrSeries(arrs.state, 21, 900101, 990101, 'Low Tide', 6, Date.now() - 5 * DAY);
    arrs.state.radarrQueue = [];
    arrs.state.recycleBin = '';
  };
  const list = async () => (await app.inject({ method: 'GET', url: '/api/admin/manage', headers: H() })).json() as ManageView;
  const del = async (payload: Record<string, unknown>) => post('/api/admin/manage/delete', payload);
  const writes = (n: number) => arrs.calls.slice(n).filter((c) => c.method !== 'GET').map((c) => `${c.app} ${c.method} ${c.path}`);

  it('lists films and series inside the NAS folders with size, age and last watched; personal media is counted, never listed', async () => {
    seed();
    const v = await list();
    expect(v.enabled).toBe(true);
    expect(v.items.map((i) => i.title).sort()).toEqual(['Low Tide', 'Old Film', 'Quiet Harbor']);
    expect(v.items.map((i) => i.sizeBytes)).toEqual([...v.items.map((i) => i.sizeBytes)].sort((a, b) => b - a)); // biggest first
    expect(v.outsideRoots).toBe(1);
    expect(v.items.find((i) => i.title === 'Old Film')).toMatchObject({ id: 'radarr:movie:12', sizeBytes: 4e9, kind: 'movie', lastWatchedAt: null, watching: 0 });
    expect(v.totalBytes).toBe(6e9 + 4e9 + v.items.find((i) => i.title === 'Low Tide')!.sizeBytes);
    expect(v.gates).toMatchObject({ fullClearDelete: false, canDelete: false });
    expect(v.recycle).toMatchObject({ recoverable: false });
    expect(v.retentionNote).toMatch(/permanent/i);
  });

  it('a recycle bin on the arrs makes a delete recoverable, and the list says so', async () => {
    arrs.state.recycleBin = '/media/.recycle';
    arrs.state.recycleDays = 14;
    const v = await list();
    expect(v.recycle).toMatchObject({ known: true, recoverable: true, days: 14 });
    expect(v.retentionNote).toMatch(/Recycle Bin/);
    arrs.state.recycleBin = '';
  });

  it('a preview deletes nothing and names exactly what would go; the confirmed run needs the token and deletes only that', async () => {
    seed();
    const n = arrs.calls.length;
    const p = (await del({ ids: ['radarr:movie:12'], dryRun: true })).json() as ManageDeleteView;
    expect(p).toMatchObject({ dryRun: true, totalBytes: 4e9, items: [{ id: 'radarr:movie:12', title: 'Old Film', sizeBytes: 4e9 }], skipped: [] });
    expect(p.confirm).toMatch(/^[0-9a-f]{32}$/);
    expect(writes(n)).toEqual([]);
    expect(audit('janitor.manage.preview')[0]).toMatchObject({ ok: true });
    // without the token: another preview, not a delete
    const again = (await del({ ids: ['radarr:movie:12'] })).json() as ManageDeleteView;
    expect(again.dryRun).toBe(true);
    expect(arrs.state.movies).toHaveLength(3);
    // a token for another list is refused
    const other = (await del({ ids: ['radarr:movie:11'], confirm: p.confirm })).statusCode;
    expect(other).toBe(409);
    const p2 = (await del({ ids: ['radarr:movie:12'], dryRun: true })).json() as ManageDeleteView;
    const r = await del({ ids: ['radarr:movie:12'], confirm: p2.confirm });
    expect(r.statusCode, r.body).toBe(200);
    const done = r.json() as ManageDeleteView;
    expect(done).toMatchObject({ dryRun: false, done: 1, freedBytes: 4e9 });
    expect(arrs.state.movies.map((m) => m.id).sort()).toEqual([11, 13]);
    expect(writes(n)).toContain('radarr DELETE /api/v3/movie/12');
    expect(audit('janitor.manage.delete').find((a) => a.target === undefined)).toMatchObject({ ok: true, detail: expect.objectContaining({ done: 1, freedBytes: 4e9 }) });
    expect(audit('janitor.manage.delete-movie')[0]).toMatchObject({ ok: true, target: 'tmdb-movie-777001' });
    // the token is single use
    expect((await del({ ids: ['radarr:movie:12'], confirm: p2.confirm })).statusCode).toBe(409);
  });

  it('skips what is still downloading, outside the NAS folders, unknown, or being watched; includeWatching opts in to the last', async () => {
    seed();
    arrs.state.radarrQueue = [{ id: 1, movieId: 12 }];
    const watcher = J.IDS.edison;
    catalog.state.ledger.record(watcher, { key: `movie:tmdb:${J.HARBOR_TMDB}`, kind: 'movie', tmdb: J.HARBOR_TMDB, title: 'Quiet Harbor', durationSec: 6000, positionSec: 2000, at: Date.now() - 3600_000, source: 'report' });
    const v = await list();
    expect(v.items.find((i) => i.title === 'Quiet Harbor')).toMatchObject({ protectedWhy: 'someone is watching it', watching: 1 });
    expect(v.items.find((i) => i.title === 'Old Film')).toMatchObject({ protectedWhy: 'still downloading' });
    const p = (await del({ ids: ['radarr:movie:11', 'radarr:movie:12', 'radarr:movie:13', 'radarr:movie:99'], dryRun: true })).json() as ManageDeleteView;
    expect(p.items).toEqual([]);
    expect(p.skipped.map((s) => s.why).sort()).toEqual(['not on the NAS any more, or outside the NAS media folders', 'not on the NAS any more, or outside the NAS media folders', 'someone is watching it', 'still downloading']);
    const w = (await del({ ids: ['radarr:movie:11'], dryRun: true, includeWatching: true })).json() as ManageDeleteView;
    expect(w.items.map((i) => i.title)).toEqual(['Quiet Harbor']);
  });

  it('refuses an empty or oversized selection', async () => {
    expect((await del({ ids: [] })).statusCode).toBe(400);
    expect((await del({ ids: Array.from({ length: jan.deleteMax + 1 }, (_, i) => `radarr:movie:${i}`) })).statusCode).toBe(400);
  });

  it('deletes a series with its files and the same follow-ups as the janitor; the ledger is not touched', async () => {
    seed();
    const ledgerBefore = catalog.state.ledger.all().length;
    const p = (await del({ ids: ['sonarr:series:21'], dryRun: true })).json() as ManageDeleteView;
    expect(p.items[0]).toMatchObject({ title: 'Low Tide', kind: 'series', files: 6 });
    const r = (await del({ ids: ['sonarr:series:21'], confirm: p.confirm })).json() as ManageDeleteView;
    expect(r).toMatchObject({ done: 1 });
    expect(arrs.state.series).toHaveLength(0);
    expect(catalog.state.ledger.all().length).toBe(ledgerBefore);
  });
});
