// Audit fixes (2026-10-17) at the BFF, against fake Jellyfin / Seerr: trailer / preview plays aren't screens and
// ephemeral sessions end with their stop, the Live TV guide failing is "unavailable" (not "no channels"), a profile
// edit reaches its live sessions, "Notify me" can be cancelled and carries the title's kind, app PIN length.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminProfile, PlaybackSession, Profile, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog';
import { loadConfig } from '../../server/src/config';
import { Live8Store, kindFor } from '../../server/src/routes8';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';
const H = (s = sid) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string; profile: Profile };
const play = (s: string, titleId: string, payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url: `/api/play/${titleId}`, headers: H(s), payload });
const report = (s: string, p: PlaybackSession, event: 'start' | 'progress' | 'stop') =>
  app.inject({ method: 'POST', url: '/api/playback/report', headers: H(s), payload: { itemId: p.itemId, mediaSourceId: p.mediaSourceId, playSessionId: p.playSessionId, positionSec: 2, event } });

beforeAll(async () => {
  fakes = await startFakes({ localTrailers: [J.IDS.meridian] });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-audit-'));
  ({ app, catalog } = (await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, STATE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off',
  }))) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  sid = (await login(J.IDS.edison, '1234')).session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('screens: trailers / previews never count, ephemeral sessions end with their stop', () => {
  let mia: AdminProfile;
  it('a 1-screen profile can watch a film while trailer previews start and stop around it', async () => {
    mia = (await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(), payload: { name: 'Mia', pin: '2468', limits: { maxStreams: 1 } } })).json();
    const m1 = (await login(mia.id, '2468')).session;
    const m2 = (await login(mia.id, '2468')).session;
    // two trailer previews first (the hero, a title page): neither is a screen
    for (let i = 0; i < 2; i++) {
      const t = await play(m1, 'tmdb-movie-900001', { extra: 'trailer', maxBitrateMbps: 12 });
      expect(t.statusCode).toBe(200);
      expect(t.json()).toMatchObject({ ephemeral: true, preview: true });
    }
    const film = await play(m1, 'tmdb-movie-900001');
    expect(film.statusCode).toBe(200);
    // a trailer's progress report (an old client) still doesn't make it a screen
    const t3 = (await play(m2, 'tmdb-movie-900001', { extra: 'trailer' })).json() as PlaybackSession;
    expect((await report(m2, t3, 'progress')).statusCode).toBe(200);
    const second = await play(m2, 'tmdb-movie-900001');
    expect(second.statusCode).toBe(429);
    expect(second.json()).toMatchObject({ code: 'stream_limit' });
    expect(second.json().error).toMatch(/^Mia is already watching on 1 screen/);
    // the film's stop frees the screen at once (no 90 s wait)
    await report(m1, film.json() as PlaybackSession, 'stop');
    expect((await play(m2, 'tmdb-movie-900001')).statusCode).toBe(200);
  });

  it('a Live TV stop closes Jellyfin’s live stream and frees the screen', async () => {
    const ch = (await play(sid, `jf-${J.CHANNEL_IDS.racing}`)).json() as PlaybackSession;
    expect(ch.ephemeral).toBe(true);
    expect(ch.preview).toBeUndefined();
    expect((await report(sid, ch, 'stop')).statusCode).toBe(200);
    expect(fakes.state.closedLiveStreams).toContain('ls-1002');
  });

  it('a rename reaches the profile’s live sessions (no stale name until the next sign-in)', async () => {
    const m3 = (await login(mia.id, '2468')).session;
    const r = await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${mia.id}`, headers: H(), payload: { name: 'Mia R' } });
    expect(r.statusCode).toBe(200);
    expect(catalog.sessions.get(m3)?.profile.name).toBe('Mia R');
    expect(catalog.sessions.get(m3)?.username).toBe('Mia R');
    // the stream-limit message (and audit actor names) use it at once
    const busy = (await play(m3, 'tmdb-movie-900001')).json();
    expect(busy.error).toMatch(/^Mia R is already watching/);
  });
});

describe('Live TV unavailable ≠ no channels', () => {
  it('Jellyfin Live TV failing is a 502 the guide shows as unavailable; Sports still answers', async () => {
    // a profile whose guide isn't cached yet (the channel test above warmed Edison's)
    const k = (await login(J.IDS.kids)).session;
    fakes.state.liveTvDown = true;
    try {
      const r = await app.inject({ method: 'GET', url: '/api/live?hours=3', headers: H(k) });
      expect(r.statusCode).toBe(502);
      expect(r.json()).toMatchObject({ code: 'live_unavailable', error: expect.stringMatching(/^Live TV unavailable/) });
      expect((await app.inject({ method: 'GET', url: '/api/sports', headers: H() })).statusCode).toBe(200);
    } finally {
      fakes.state.liveTvDown = false;
    }
  });
});

describe('Notify me: cancel, and the kind travels with it', () => {
  it('a pending watch shows on the title page; DELETE /api/notify/:id cancels it', async () => {
    const title = () => app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900002', headers: H() }).then((r) => r.json() as TitleDetail);
    expect((await title()).user?.notify).toBeUndefined();
    expect((await app.inject({ method: 'POST', url: '/api/notify', headers: H(), payload: { titleId: 'tmdb-movie-900002', title: 'Ashfall', kind: 'movie' } })).statusCode).toBe(200);
    expect((await title()).user?.notify).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: '/api/notify/tmdb-movie-900002', headers: H() })).statusCode).toBe(200);
    expect((await title()).user?.notify).toBeUndefined();
  });

  it('watches and notifications keep the kind (old databases get the column)', () => {
    const db = new DatabaseSync(':memory:');
    // a round-8 database: the tables without `kind`
    db.exec(`CREATE TABLE c8_watch (profile TEXT NOT NULL, title_id TEXT NOT NULL, lane TEXT NOT NULL DEFAULT 'now', season INTEGER, episode_id TEXT, name TEXT, seerr_user INTEGER, created_at INTEGER NOT NULL, notified_at INTEGER, PRIMARY KEY (profile, title_id, lane));
      CREATE TABLE c8_notifications (id TEXT PRIMARY KEY, profile TEXT NOT NULL, title_id TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
      INSERT INTO c8_notifications (id, profile, title_id, message, at) VALUES ('old', 'p', 'jf-x', 'Old one', 1)`);
    const store = new Live8Store(db);
    store.addWatch({ profile: 'p', titleId: 'jf-abc', lane: 'now', kind: 'show', createdAt: 5 });
    expect(store.pendingWatches()[0]).toMatchObject({ titleId: 'jf-abc', kind: 'show' });
    const n = store.addNotification('p', 'jf-abc', 'Low Tide is ready', 10, 'show');
    expect(n.kind).toBe('show');
    expect(store.notifications('p').map((x) => [x.id === n.id ? 'new' : x.id, x.kind])).toEqual([['new', 'show'], ['old', undefined]]);
    expect(kindFor('tmdb-tv-5')).toBe('show');
    expect(kindFor('jf-abc')).toBeUndefined();
    expect(kindFor('jf-abc', 'movie')).toBe('movie');
  });
});

describe('app PIN length', () => {
  it('the profile list says how long an app PIN is (the pad submits at that length)', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/profiles/${J.IDS.edison}/app-pin`, payload: { password: '1234', pin: '135790' } });
    expect(r.statusCode).toBe(200);
    const list = (await app.inject({ method: 'GET', url: '/api/profiles' })).json() as Profile[];
    expect(list.find((p) => p.id === J.IDS.edison)).toMatchObject({ pinKind: 'pin', pinLength: 6 });
    expect(list.find((p) => p.id === J.IDS.kids)?.pinLength).toBeUndefined();
    expect((await login(J.IDS.edison, '135790')).profile.name).toBe('Edison');
  });
});
