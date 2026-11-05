// Batch 14 · "Clear all downloaded media" (POST /api/admin/clear-media) and "Clear Recently played" (POST /api/recent/clear), against fake
// Jellyfin / Seerr / Radarr / Sonarr. Never live. What the gates are, what is deleted, what is never touched:
//   · a PREVIEW (dryRun) deletes nothing, works in every mode, returns the counts, the list, what is skipped, the gates and a one-time token;
//   · the confirmed run needs JANITOR=on AND FULL_CLEAR_DELETE=on (default off), an admin session, the token for this exact list, and Jellyfin's
//     watch state saved first; every deletion is audited (janitor.fullclear.*);
//   · paths outside the NAS media roots, anything downloading, and what someone is watching are skipped;
//   · the progress ledger (watched / resume / Up Next), Recently played and the image cache are not touched;
//   · "Clear Recently played" empties the row for this profile only, deletes no ledger row, and Up Next still has the show.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClearMediaView, HomeData } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog';
import { loadConfig } from '../../server/src/config';
import type { Janitor } from '../../server/src/janitor';
import * as J from '../fixtures/jellyfin';
import { fakeArrMovie, fakeArrSeries, startFakeArrs, startFakes } from './fakes';

process.env.NODE_ENV = 'test';

const DAY = 86_400_000;
const HARBOR = J.HARBOR_TMDB;
const LOWTIDE = 900101;
let fakes: Awaited<ReturnType<typeof startFakes>>;
let arrs: Awaited<ReturnType<typeof startFakeArrs>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let jan: Janitor;
let admin = '';
let kids = '';
let cacheDir = '';
const SAVED: Record<string, string | undefined> = {};
const H = (s = admin) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;
const clear = async (payload: Record<string, unknown>, s = admin) => app.inject({ method: 'POST', url: '/api/admin/clear-media', headers: H(s), payload });
/** the confirmed run without spending the route's strict rate limit (2 a minute): the same method the route calls */
const direct = async (o: { confirm?: string; dryRun?: boolean; includeWatching?: boolean }): Promise<{ statusCode: number; message?: string; view?: ClearMediaView }> => {
  try {
    return { statusCode: 200, view: await jan.clearAll({ ...o, actor: { id: J.IDS.edison, name: 'Edison', ip: '127.0.0.1' } }) };
  } catch (e) {
    return { statusCode: (e as { status?: number }).status ?? 500, message: (e as Error).message };
  }
};
const audit = (action: string) => catalog.state.audit.list({ limit: 500 }).filter((a) => a.action === action);
const writes = (n: number) => arrs.calls.slice(n).filter((c) => c.method !== 'GET').map((c) => `${c.app} ${c.method} ${c.path}${Object.keys(c.query).length ? `?${new URLSearchParams(c.query)}` : ''}`);
const seed = () => {
  arrs.state.movies = [fakeArrMovie(11, HARBOR, 'Quiet Harbor', Date.now() - 3 * DAY, 6e9), fakeArrMovie(12, 777001, 'Old Film', Date.now() - 9 * DAY, 4e9)];
  // personal media outside the NAS media folders: never listed, never touched
  arrs.state.movies.push({ ...fakeArrMovie(13, 777002, 'Holiday Videos', Date.now() - 30 * DAY), path: '/media/photos/Holiday', movieFile: { id: 130, movieId: 13, path: '/media/photos/Holiday/v.mkv', relativePath: 'v.mkv', size: 1, dateAdded: new Date(Date.now() - 30 * DAY).toISOString() } });
  arrs.state.series = [];
  arrs.state.episodes = [];
  arrs.state.episodeFiles = [];
  fakeArrSeries(arrs.state, 21, LOWTIDE, 990101, 'Low Tide', 6, Date.now() - 5 * DAY);
  arrs.state.radarrQueue = [];
};

beforeAll(async () => {
  for (const k of ['FULL_CLEAR_DELETE', 'JANITOR']) SAVED[k] = process.env[k];
  fakes = await startFakes();
  arrs = await startFakeArrs();
  cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-b14-'));
  writeFileSync(join(cacheDir, 'art.jpg'), 'picture');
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
  for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await app?.close();
  await fakes?.close();
  await arrs?.close();
});

describe('Clear all downloaded media: preview, gates, confirm', () => {
  it('admin only: Kids get 403, no session 401', async () => {
    expect((await clear({ dryRun: true }, kids)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/clear-media', payload: { dryRun: true } })).statusCode).toBe(401);
  });

  it('a dry run counts what would go (skipping personal media), deletes nothing, reports the gates and hands back a token', async () => {
    seed();
    const n = arrs.calls.length;
    const r = await clear({ dryRun: true });
    expect(r.statusCode, r.body).toBe(200);
    const v = r.json() as ClearMediaView;
    expect(v).toMatchObject({ dryRun: true, movies: 2, series: 1, episodeFiles: 6, totalBytes: 6e9 + 4e9 + 6e9 });
    expect(v.items.map((i) => i.title).sort()).toEqual(['Low Tide', 'Old Film', 'Quiet Harbor']);
    expect(v.skipped).toEqual([{ title: 'Holiday Videos', why: 'outside the NAS media folders' }]);
    expect(v.gates).toMatchObject({ janitor: 'on', fullClearDelete: false, canDelete: false, missing: ['FULL_CLEAR_DELETE=on'] });
    expect(v.kept.join(' ')).toMatch(/ledger/i);
    expect(v.confirm).toMatch(/^[0-9a-f]{32}$/);
    expect(writes(n)).toEqual([]); // reads only
    expect(arrs.state.movies).toHaveLength(3);
    expect(audit('janitor.fullclear.preview')[0]).toMatchObject({ ok: true, detail: expect.objectContaining({ movies: 2, series: 1, canDelete: false }) });
  });

  it('the confirmed run is refused while FULL_CLEAR_DELETE is off (the second key), and says what to switch on; nothing is deleted', async () => {
    seed();
    const tok = ((await clear({ dryRun: true })).json() as ClearMediaView).confirm!;
    const n = arrs.calls.length;
    const r = await clear({ confirm: tok });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/FULL_CLEAR_DELETE=on/);
    expect(writes(n)).toEqual([]);
    expect(audit('janitor.fullclear')[0]).toMatchObject({ ok: false, detail: expect.objectContaining({ refused: 'gates closed' }) });
  });

  it('JANITOR=dry or off also keeps it closed, even with FULL_CLEAR_DELETE=on', async () => {
    seed();
    const cfg = jan.cfg as unknown as { fullClearDelete: boolean; mode: string };
    cfg.fullClearDelete = true;
    for (const mode of ['dry', 'off']) {
      cfg.mode = mode;
      const v = (await clear({ dryRun: true })).json() as ClearMediaView;
      expect(v.gates).toMatchObject({ janitor: mode, canDelete: false });
      expect(v.gates.missing[0]).toMatch(/JANITOR=on/);
      const n = arrs.calls.length;
      expect((await direct({ confirm: v.confirm })).statusCode).toBe(409);
      expect(writes(n)).toEqual([]);
    }
    cfg.mode = 'on';
    cfg.fullClearDelete = false;
  });

  it('with both keys on: a wrong / reused / missing token is refused; the right one deletes everything allowed, once', async () => {
    seed();
    const cfg = jan.cfg as unknown as { fullClearDelete: boolean };
    cfg.fullClearDelete = true;
    // the ledger and the art cache before
    catalog.state.ledger.record(J.IDS.edison, { key: `ep:tmdb:${LOWTIDE}:s1e3`, kind: 'episode', tmdb: LOWTIDE, season: 1, episode: 3, title: 'Low Tide', durationSec: 3000, positionSec: 0, played: true, at: Date.now() - DAY, source: 'report' });
    catalog.state.ledger.record(J.IDS.edison, { key: `movie:tmdb:${HARBOR}`, kind: 'movie', tmdb: HARBOR, title: 'Quiet Harbor', durationSec: 60, positionSec: 24, at: Date.now() - 3600_000, source: 'report' });
    const ledgerBefore = JSON.stringify(catalog.state.ledger.all().sort((a, b) => a.key.localeCompare(b.key)));
    const v = (await clear({ dryRun: true })).json() as ClearMediaView;
    expect(v.gates.canDelete).toBe(true);
    // somebody is part-way through Quiet Harbor: it is left alone unless the admin includes what is being watched
    expect(v.skipped.map((s) => s.why)).toContain('someone is watching it');
    expect(v.items.map((i) => i.title)).not.toContain('Quiet Harbor');
    const n = arrs.calls.length;
    expect((await direct({ confirm: 'f'.repeat(32) })).statusCode).toBe(409);
    expect((await direct({})).view).toMatchObject({ dryRun: true }); // no token = a preview, never a delete
    expect(writes(n)).toEqual([]);
    const sn = fakes.calls.length;
    const r = await direct({ confirm: v.confirm });
    expect(r.statusCode, r.message).toBe(200);
    const done = r.view!;
    expect(done).toMatchObject({ dryRun: false, done: 2, errors: [] });
    expect(done.freedBytes).toBe(4e9 + 6e9);
    expect(writes(n).filter((w) => /DELETE/.test(w)).sort()).toEqual(['radarr DELETE /api/v3/movie/12?deleteFiles=true&addImportExclusion=false', 'sonarr DELETE /api/v3/series/21?deleteFiles=true&addImportListExclusion=false']);
    // personal media and the watched film stay
    expect(arrs.state.movies.map((m) => m.title).sort()).toEqual(['Holiday Videos', 'Quiet Harbor']);
    expect(audit('janitor.fullclear.delete-movie')[0]).toMatchObject({ ok: true });
    expect(audit('janitor.fullclear.delete-series')[0]).toMatchObject({ ok: true });
    expect(audit('janitor.fullclear').find((a) => a.ok)).toMatchObject({ detail: expect.objectContaining({ done: 2 }) });
    // Jellyfin's watch state was read into the ledger before anything was deleted
    const firstDelete = arrs.calls.findIndex((c, i) => i >= n && c.method === 'DELETE');
    expect(firstDelete).toBeGreaterThan(n);
    expect(fakes.calls.slice(sn).some((c) => c.server === 'jellyfin')).toBe(true);
    // the token is single use
    expect((await direct({ confirm: v.confirm })).statusCode).toBe(409);
    // the ledger (watched, resume, Up Next) and the picture cache are exactly as they were (Jellyfin's import may only add rows)
    const after = catalog.state.ledger.all();
    for (const row of JSON.parse(ledgerBefore) as { profile: string; key: string; positionSec: number; played: boolean }[]) expect(after.find((r) => r.profile === row.profile && r.key === row.key)).toMatchObject({ positionSec: row.positionSec, played: row.played });
    expect(await import('node:fs').then((f) => f.readFileSync(join(cacheDir, 'art.jpg'), 'utf8'))).toBe('picture');
    expect(arrs.problems).toEqual([]);
    cfg.fullClearDelete = false;
  });

  it('includeWatching removes the film someone is part-way through too', async () => {
    seed();
    const cfg = jan.cfg as unknown as { fullClearDelete: boolean };
    cfg.fullClearDelete = true;
    const v = (await clear({ dryRun: true, includeWatching: true })).json() as ClearMediaView;
    expect(v.items.map((i) => i.title)).toContain('Quiet Harbor');
    const r = (await direct({ confirm: v.confirm, includeWatching: true })).view!;
    expect(r).toMatchObject({ dryRun: false, errors: [] });
    expect(arrs.state.movies.map((m) => m.title)).toEqual(['Holiday Videos']);
    cfg.fullClearDelete = false;
  });

  it('a library that changed between the preview and the confirm needs a new preview', async () => {
    seed();
    const cfg = jan.cfg as unknown as { fullClearDelete: boolean };
    cfg.fullClearDelete = true;
    const v = (await clear({ dryRun: true })).json() as ClearMediaView;
    arrs.state.movies.push(fakeArrMovie(14, 777009, 'New Arrival', Date.now(), 1e9));
    const r = await direct({ confirm: v.confirm });
    expect(r.statusCode).toBe(409);
    expect(r.message).toMatch(/changed since the preview/);
    cfg.fullClearDelete = false;
  });

  it('anything still downloading is skipped', async () => {
    seed();
    arrs.state.radarrQueue = [{ id: 1, movieId: 12 }];
    const v = (await clear({ dryRun: true })).json() as ClearMediaView;
    expect(v.skipped).toContainEqual({ title: 'Old Film', why: 'still downloading' });
    expect(v.items.map((i) => i.title)).not.toContain('Old Film');
  });
});

describe('Clear Recently played (this profile only; the row only)', () => {
  const ep = (profile: string, tmdb: number, e: number, at: number, o: { pos?: number; played?: boolean } = {}) =>
    catalog.state.ledger.record(profile, { key: `ep:tmdb:${tmdb}:s1e${e}`, kind: 'episode', tmdb, season: 1, episode: e, title: `Fixture Series ${tmdb - 970000}`, durationSec: 3000, positionSec: o.pos ?? 0, played: o.played, at, source: 'report' });
  const rowIds = async (s = admin) => ((await app.inject({ method: 'GET', url: '/api/home', headers: H(s) })).json() as HomeData).rows;

  it('Up Next: the most recently played show first, each at the episode to resume; Recently played agrees; the clear empties only that row', async () => {
    const edison = J.IDS.edison;
    // three shows: 970001 finished E2 three days ago, 970002 part-way through E1 a day ago, 970003 finished E1 two hours ago (never E4, which is also on the NAS)
    ep(edison, 970001, 1, Date.now() - 4 * DAY, { played: true });
    ep(edison, 970001, 2, Date.now() - 3 * DAY, { played: true });
    ep(edison, 970002, 1, Date.now() - DAY, { pos: 1200 });
    ep(edison, 970003, 1, Date.now() - 2 * 3600_000, { played: true });
    catalog.touchHome(edison);
    let rows = await rowIds();
    const up = rows.find((r) => r.id === 'upnext')!;
    const mine = up.items.filter((i) => /^tmdb-tv-97000[123]$/.test(i.title.id));
    expect(mine.map((i) => [i.title.id, i.caption])).toEqual([['tmdb-tv-970003', 'Next · S1 · E2'], ['tmdb-tv-970002', 'Resume S1 · E1'], ['tmdb-tv-970001', 'Next · S1 · E3']]);
    const recent = rows.find((r) => r.id === 'recent')!;
    expect(recent.items.map((i) => i.title.id).filter((id) => /^tmdb-tv-97000[123]$/.test(id))).toEqual(['tmdb-tv-970003', 'tmdb-tv-970002', 'tmdb-tv-970001']);
    // another profile's history is its own
    const before = catalog.state.ledger.all().length;
    expect((await app.inject({ method: 'POST', url: '/api/recent/clear', headers: H(kids) })).statusCode).toBe(200);
    expect((await rowIds()).find((r) => r.id === 'recent')?.items.length).toBe(recent.items.length);
    // the clear
    const res = await app.inject({ method: 'POST', url: '/api/recent/clear', headers: H() });
    expect(res.statusCode).toBe(200);
    rows = await rowIds();
    expect(rows.find((r) => r.id === 'recent')).toBeUndefined();
    // watched / resume / Up Next are untouched
    expect(catalog.state.ledger.all().length).toBe(before);
    const up2 = rows.find((r) => r.id === 'upnext')!;
    expect(up2.items.filter((i) => /^tmdb-tv-97000[123]$/.test(i.title.id)).map((i) => i.title.id)).toEqual(['tmdb-tv-970003', 'tmdb-tv-970002', 'tmdb-tv-970001']);
    expect(audit('recent.clear')[0]).toMatchObject({ ok: true });
    // playing a show again brings it back to the row (and only it)
    ep(edison, 970001, 3, Date.now() + 1000, { pos: 600 });
    catalog.touchHome(edison);
    expect((await rowIds()).find((r) => r.id === 'recent')!.items.map((i) => i.title.id).filter((id) => /^tmdb-tv-97000/.test(id))).toEqual(['tmdb-tv-970001']);
  });
});
