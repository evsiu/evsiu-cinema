// A film's other versions through the whole server: listed on the page, fetched by Play, played with a place of their own, carried on from
// Continue Watching (server/src/pipeline/cuts.ts). The film's own copy and place are never touched.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HomeData, PlaybackSession, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { Cuts, type CutStore } from '../../server/src/pipeline/cuts';
import type { StatusResponse } from '../../shared/api';
import { IDS, meridian } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const FILM = 'tmdb-movie-900001';
const EXT = `${FILM}-extended`;
/** the version's own item in Jellyfin; as on the first real server, it was looked up and carries the film's name and TMDB id */
const COPY = 'aaaaaaaabbbbccccddddeeeeeeee7001';
/** a version of a film that is not in the library itself (tmdb-movie-900002) */
const ALONE = 'aaaaaaaabbbbccccddddeeeeeeee7002';
const DC = `${FILM}-directors`;
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
const sid: Record<string, string> = {};
const H = (who = 'edison') => ({ 'x-evsiu-session': sid[who]! });
const mount = mkdtempSync(join(tmpdir(), 'cuts-'));
const file = join(mount, 'complete', 'evsiu-cut-900001-extended-1', 'film.mkv');
const store = (rows: Record<string, unknown> = {}): CutStore => {
  const m = new Map(Object.entries(rows).map(([k, v]) => [k, JSON.stringify(v)]));
  return { all: () => [...m].map(([key, value]) => ({ key, value })), put: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
};
const get = async <T>(url: string, who?: string) => (await app.inject({ url, headers: H(who) })).json() as T;
const play = (id: string, who?: string) => app.inject({ method: 'POST', url: `/api/play/${id}`, headers: H(who), payload: { lane: 'now' } });
const report = (p: PlaybackSession, positionSec: number, event: string) => app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: p.itemId, mediaSourceId: p.mediaSourceId, playSessionId: p.playSessionId, positionSec, event } });
let searches = 0;

beforeAll(async () => {
  fakes = await startFakes({ extraJellyfinItems: [
    { ...meridian, Id: COPY, Path: '/mnt/x/complete/evsiu-cut-900001-extended-1/film.mkv', RunTimeTicks: 160 * 60 * 10_000_000, UserData: undefined },
    { ...meridian, Id: ALONE, Name: 'Ashfall', Path: '/mnt/x/complete/evsiu-cut-900002-directors-1/film.mkv', ProviderIds: { Tmdb: '900002' }, UserData: undefined },
  ] });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-cuts-'));
  const b = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent' }));
  app = b.app;
  catalog = b.catalog!;
  await app.ready();
  sid.edison = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  sid.kids = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'x');
  catalog.cuts = new Cuts({ enabled: true, mount, prowlarr: { url: 'http://p', apiKey: 'k' }, altmount: { url: 'http://a', apiKey: 'k' } }, {
    fetchImpl: (async () => new Response('no', { status: 500 })) as unknown as typeof fetch,
    known: store(),
    // the extended version is already here (as an item of its own); the director's cut is not
    copies: store({ '900001~extended': { tmdbId: 900001, cut: 'extended', status: 'ready', path: file, itemId: COPY, runtimeSec: 160 * 60, at: Date.now() } }),
    hedge: { search: async () => (searches++, { hits: ['The.Long.Meridian.2026.2160p.WEB-A', 'The.Long.Meridian.2026.EXTENDED.2160p.WEB-B', 'The.Long.Meridian.2026.Directors.Cut.1080p.WEB-C'].map((title) => ({ title, guid: title, indexerId: 1, size: 9e9, downloadUrl: 'http://p/x', source: 'prowlarr' })), complete: true, perIndexer: [], ms: 1, late: Promise.resolve([]) }) } as never,
    listItem: async () => undefined,
    sleep: async () => {},
  });
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
  rmSync(mount, { recursive: true, force: true });
});

describe('a film with several versions', () => {
  it('the page says it has not looked yet, looks once, and then lists them', async () => {
    expect((await get<TitleDetail>(`/api/title/movie/${FILM}`)).cutsPending).toBe(true);
    const r = await get<TitleDetail>(`/api/title/movie/${FILM}/cuts`);
    expect(r.cuts?.map((c) => [c.label, c.titleId, c.availability?.state])).toEqual([
      // the library's file is 134 min, the film is listed at 118, and nothing in its name says why
      ['Longer version', FILM, undefined], ['Theatrical', `${FILM}-theatrical`, 'ondemand'], ['Director’s Cut', DC, 'ondemand'], ['Extended', EXT, 'ready'],
    ]);
    await get(`/api/title/movie/${FILM}/cuts`);
    expect(searches).toBe(1);
    const page = await get<TitleDetail>(`/api/title/movie/${FILM}`);
    expect(page.cutsPending).toBeUndefined();
    expect(page.cuts).toHaveLength(4);
    // the same choice when the page was opened by its library id
    expect((await get<TitleDetail>(`/api/title/movie/jf-${IDS.meridian}`)).cuts?.map((c) => c.titleId)).toEqual([FILM, `${FILM}-theatrical`, DC, EXT]);
  });

  it('the listed length is the theatrical version’s, never shown for another one that was not read yet', async () => {
    const hit = (title: string) => ({ title, guid: title, indexerId: 1, size: 9e9, downloadUrl: 'http://p/x', source: 'prowlarr' }) as never;
    await catalog.cuts!.learn(900002, [hit('Ashfall.2026.Directors.Cut.2160p.WEB-A'), hit('Ashfall.2026.EXTENDED.1080p.WEB-B')]);
    const t = await get<TitleDetail>('/api/title/movie/tmdb-movie-900002');
    expect(t.runtimeMin).toBeGreaterThan(0);
    const own = t.cuts!.find((c) => c.titleId === 'tmdb-movie-900002')!;
    expect(own.id).not.toBe('theatrical');
    expect(own.runtimeMin).toBeUndefined();
  });

  it('a version in Jellyfin is never taken for the film itself, although it carries its TMDB id', async () => {
    const idx = await catalog.tmdbIndex();
    expect(idx.all('movie:900001').map((x) => x.id)).toContain(IDS.meridian);
    expect(idx.all('movie:900001').map((x) => x.id)).not.toContain(COPY);
    expect(idx.all('movie:900002')).toEqual([]);
    const t = await get<TitleDetail>('/api/title/movie/tmdb-movie-900002');
    expect(t.jellyfinId).toBeUndefined();
    expect(t.availability.state).not.toBe('ready');
    const found = await app.inject({ url: '/api/search?q=ashfall', headers: H() });
    expect(found.statusCode).toBe(200);
    expect(found.body).not.toContain(ALONE);
  });

  it('a version is a title of its own for the player', async () => {
    const t = await get<TitleDetail>(`/api/title/movie/${EXT}`);
    expect(t).toMatchObject({ id: EXT, title: 'The Long Meridian · Extended', runtimeMin: 160, availability: { state: 'ready' } });
    expect(t.cuts).toBeUndefined();
    expect((await get<StatusResponse>(`/api/status/${EXT}`)).event.step).toBe('ready');
  });

  it('plays its own file, and keeps a place of its own', async () => {
    const film = (await play(FILM)).json() as PlaybackSession;
    const r = await play(EXT);
    expect(r.statusCode).toBe(200);
    const p = r.json() as PlaybackSession;
    expect(p).toMatchObject({ itemId: COPY, titleId: EXT, title: 'The Long Meridian · Extended', startSec: 0 });
    expect(film.itemId).not.toBe(p.itemId);
    await report(p, 0, 'start');
    await report(p, 3000, 'progress');
    await report(p, 3000, 'stop');
    expect((await play(EXT)).json().startSec).toBeGreaterThan(2900);
    const t = await get<TitleDetail>(`/api/title/movie/${FILM}`);
    expect(t.cut).toBe('extended');
    expect(t.cuts!.find((c) => c.id === 'extended')!.user?.positionSec).toBe(3000);
    expect(t.user?.positionSec, 'the film’s own place is untouched').not.toBe(3000);
    expect((await play(FILM)).json().startSec).toBe(film.startSec);
  });

  it('Continue Watching has one tile for the film, which carries on in that version', async () => {
    const up = (await get<HomeData>('/api/home')).rows.flatMap((r) => (r.id === 'up-next' || /continue/i.test(r.title) ? r.items : [])).map((i) => i as { title: { title: string; tmdbId?: number; cut?: string } });
    const mine = up.filter((i) => i.title?.tmdbId === 900001);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.title).toMatchObject({ title: 'The Long Meridian', cut: 'extended' });
  });

  it('Play on a version that is not here starts fetching it, and says when it could not', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: DC } });
    expect(r.statusCode).toBe(200);
    expect((await play(DC)).statusCode).toBe(409);
    await expect.poll(async () => (await get<StatusResponse>(`/api/status/${DC}`)).event.step).toBe('failed');
    expect((await get<TitleDetail>(`/api/title/movie/${DC}`)).availability.state, 'Play can be pressed again').toBe('ondemand');
  });

  it('a kids profile is not offered versions, and cannot play one', async () => {
    const t = await get<TitleDetail>(`/api/title/movie/${FILM}`, 'kids');
    expect(t.cuts ?? t.cutsPending).toBeUndefined();
    expect((await play(EXT, 'kids')).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/title/movie/${EXT}`, headers: H('kids') })).statusCode).toBe(403);
  });

  it('marking the film watched ends the version too', async () => {
    await app.inject({ method: 'POST', url: '/api/watched', headers: H(), payload: { titleId: FILM, watched: true } });
    expect((await get<TitleDetail>(`/api/title/movie/${FILM}`)).cut).toBeUndefined();
  });

  it('a file that went away: Play loads it again instead of failing', async () => {
    rmSync(file);
    const r = await play(EXT);
    expect(r.statusCode).toBe(410);
    expect(r.json()).toMatchObject({ code: 'file_missing' });
    expect((await get<StatusResponse>(`/api/status/${EXT}`)).availability.state).toBe('ondemand');
  });
});
