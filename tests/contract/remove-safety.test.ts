// Removing a title must never pull it out from under somebody, and never leave half of it behind:
//   · Play (or Download) right after taking a title off a row cancels the removal that was waiting;
//   · a title that is being saved to a device right now is held;
//   · a request that arrives while the title is being removed waits for the end of the removal;
//   · downloads still running for it end with it; one title's removal never reads the whole library;
//   · "Clear all" removes one title after another.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DownloadView } from '../../shared/downloads';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import type { Janitor } from '../../server/src/pipeline/janitor';
import * as J from '../fixtures/jellyfin';
import { fakeArrMovie, fakeArrSeries, startFakeArrs, startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const HOUR = 3_600_000;
const FILM = 900001;
const ID = `tmdb-movie-${FILM}`;
const me = { id: J.IDS.edison, name: 'Edison' };
let fakes: Awaited<ReturnType<typeof startFakes>>;
let arrs: Awaited<ReturnType<typeof startFakeArrs>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let jan: Janitor;
let sid = '';
let grace: string | undefined;
const H = () => ({ 'x-evsiu-session': sid });
const writes = (n: number) => arrs.calls.slice(n).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const offRow = (id = ID) => app.inject({ method: 'DELETE', url: `/api/continue/${id}`, headers: H() });
const play = () => app.inject({ method: 'POST', url: `/api/play/${ID}`, headers: H(), payload: { caps: { h264: true, aac: true } } });

beforeAll(async () => {
  grace = process.env.OFFLOAD_GRACE_SEC;
  process.env.OFFLOAD_GRACE_SEC = '0.3';
  fakes = await startFakes();
  arrs = await startFakeArrs();
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-rm-')), WEB_DIR: '/nonexistent', HEADSTORE: 'off' });
  ({ app, catalog } = (await buildApp(cfg, {
    janitorArrs: [
      { name: 'radarr', kind: 'radarr', e: { url: arrs.radarrUrl, apiKey: 'rk' } },
      { name: 'sonarr', kind: 'sonarr', e: { url: arrs.sonarrUrl, apiKey: 'sk' } },
    ],
  })) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  jan = (app as unknown as { janitor: Janitor }).janitor;
  sid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.edison, pin: '1234' } })).json() as { session: string }).session;
});
afterAll(async () => {
  if (grace === undefined) delete process.env.OFFLOAD_GRACE_SEC;
  else process.env.OFFLOAD_GRACE_SEC = grace;
  await app?.close();
  await fakes?.close();
  await arrs?.close();
});
beforeEach(() => {
  arrs.state.movies = [fakeArrMovie(1, FILM, 'The Long Meridian', Date.now() - HOUR)];
  arrs.state.series = [];
  arrs.state.episodes = [];
  arrs.state.episodeFiles = [];
  arrs.state.radarrQueue = [];
});

describe('a Kids profile', () => {
  it('takes a title off its own row; the file stays on the server', async () => {
    const kid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.kids } })).json() as { session: string }).session;
    const n = arrs.calls.length;
    const r = await app.inject({ method: 'DELETE', url: `/api/continue/${ID}`, headers: { 'x-evsiu-session': kid } });
    expect(r.statusCode).toBeLessThan(500);
    await wait(900); // past the undo time (0.3 s here)
    expect(writes(n)).toEqual([]);
    expect(arrs.state.movies).toHaveLength(1);
  });
});

describe('a title somebody wants after all', () => {
  it('Play inside the undo time cancels the removal', async () => {
    const n = arrs.calls.length;
    expect((await offRow()).statusCode).toBe(204);
    const s = (await play()).json() as PlaybackSession;
    expect(s.playSessionId).toBeTruthy();
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: 5, event: 'stop' } });
    await wait(700);
    expect(writes(n)).toEqual([]);
    expect(arrs.state.movies).toHaveLength(1);
  });
  it('without a Play it does leave', async () => {
    expect((await offRow()).statusCode).toBe(204);
    await expect.poll(() => arrs.state.movies.length, { timeout: 5000 }).toBe(0);
  });
  it('a title being saved to a device is held until the copy is whole', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/downloads', headers: H(), payload: { titleId: ID, deviceId: 'ipad', deviceName: 'iPad', quality: 'standard' } });
    const d = (r.json() as { download: DownloadView }).download;
    const n = arrs.calls.length;
    expect(await jan.removeTitle('movie', FILM, me, { forProfile: J.IDS.edison })).toMatchObject({ removed: 0, kept: expect.stringContaining('saved to a device') });
    expect(writes(n)).toEqual([]);
    await app.inject({ method: 'POST', url: `/api/downloads/${d.id}/complete`, headers: H(), payload: { bytes: 1 } });
    expect(await jan.removeTitle('movie', FILM, me, { forProfile: J.IDS.edison })).toMatchObject({ removed: 1 });
  });
  it('a request during the removal waits for its end', async () => {
    const order: string[] = [];
    const real = catalog.removalOf!;
    let end = () => {};
    const removal = new Promise<void>((r) => (end = r)).then(() => void order.push('removed'));
    catalog.removalOf = (k, id) => (k === 'movie' && id === J.HARBOR_TMDB ? removal : real(k, id));
    try {
      Object.assign(fakes.state.harbor, { state: 'evicted', generation: 1, polls: 0 });
      catalog.invalidateIndex();
      const asked = app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: `tmdb-movie-${J.HARBOR_TMDB}` } }).then((r) => (order.push('requested'), r));
      await wait(150);
      expect(order).toEqual([]);
      end();
      expect((await asked).statusCode).toBe(200);
      expect(order).toEqual(['removed', 'requested']);
    } finally {
      catalog.removalOf = real;
    }
  });
});

describe('a removal is whole, and light', () => {
  it('ends the downloads still running for the title, and only those', async () => {
    arrs.state.radarrQueue = [{ id: 71, movieId: 1 }, { id: 72, movieId: 99 }] as never;
    const n = arrs.calls.length;
    await jan.removeTitle('movie', FILM, me);
    expect(writes(n)).toEqual(['DELETE /api/v3/queue/71', 'DELETE /api/v3/movie/1']);
    expect(arrs.calls.find((c) => c.path.endsWith('/queue/71'))!.query).toMatchObject({ removeFromClient: 'true', blocklist: 'false' });
  });
  it('reads one title, not the library', async () => {
    for (let i = 0; i < 12; i++) fakeArrSeries(arrs.state, 200 + i, 700_000 + i, 800_000 + i, `Show ${i}`, 2, Date.now() - HOUR);
    let n = arrs.calls.length;
    await jan.removeTitle('tv', 700_003, me);
    const reads = arrs.calls.slice(n).filter((c) => c.method === 'GET');
    expect(reads.filter((c) => c.app === 'radarr')).toEqual([]);
    expect(new Set(reads.filter((c) => /episode/.test(c.path)).map((c) => c.query.seriesId))).toEqual(new Set(['203']));
    n = arrs.calls.length;
    await jan.removeTitle('movie', FILM, me);
    const film = arrs.calls.slice(n).filter((c) => c.method === 'GET');
    expect(film.filter((c) => c.app === 'sonarr')).toEqual([]);
    expect(film.filter((c) => c.path === '/api/v3/movie').every((c) => c.query.tmdbId === String(FILM))).toBe(true);
  });
  it('every Radarr / Sonarr call is in their published API', () => {
    expect(arrs.problems).toEqual([]);
  });
});
