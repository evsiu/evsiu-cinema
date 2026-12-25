// Round 11 · changing your profile picture, against the fake Jellyfin: every profile may change its own name / avatar
// (PATCH /api/profiles/me), nobody else's unless admin; unknown ids are rejected; a name change (or the unchanged
// avatar an editor sends back) never wipes an uploaded photo; the Jellyfin user image is the app's own tile, uploaded
// once; a Jellyfin failure comes back as a warning; other signed-in devices see the new picture via GET /api/me.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminProfile, Profile } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { renderAvatarPng } from '../../server/src/catalog/profiles';
import * as J from '../fixtures/jellyfin';
import { startFakes, type Call } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let admin = '';
let kids = '';
let kids2 = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string; profile: Profile };
const uploads = (from: number) => fakes.calls.slice(from).filter((c: Call) => c.server === 'jellyfin' && c.method === 'POST' && c.path === '/UserImage');
const me = async (s: string) => (await app.inject({ method: 'GET', url: '/api/me', headers: H(s) })).json() as Profile;
const patchMe = (s: string, payload: unknown, id = 'me') => app.inject({ method: 'PATCH', url: `/api/profiles/${id}`, headers: H(s), payload: payload as object });

beforeAll(async () => {
  fakes = await startFakes();
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-r11-'));
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`,
    CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE_DIR: join(cacheDir, 'heads'), HEADSTORE_GB: '1', LAN_CIDRS: '127.0.0.0/8,192.168.0.0/16',
  });
  ({ app, catalog } = (await buildApp(cfg)) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  admin = (await login(J.IDS.edison, '1234')).session;
  kids = (await login(J.IDS.kids)).session;
  kids2 = (await login(J.IDS.kids)).session; // the same profile on a second device
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('self-service profile picture', () => {
  it('a profile that never chose a picture keeps the one everyone knows when it is renamed', async () => {
    const was = await me(kids);
    const r = await patchMe(kids, { name: 'Zebra Club' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ name: 'Zebra Club', avatar: was.avatar });
    expect((await me(kids)).avatar).toBe(was.avatar);
    await patchMe(kids, { name: was.name });
    expect(await me(kids)).toMatchObject({ name: was.name, avatar: was.avatar });
  });

  it('any profile changes its own avatar: the Jellyfin user image is the composed tile, uploaded once', async () => {
    const n = fakes.calls.length;
    const r = await patchMe(kids, { avatar: 'd-fun-emoji-biscuit' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: J.IDS.kids, avatar: 'd-fun-emoji-biscuit' });
    expect(r.json().warning).toBeUndefined();
    const up = uploads(n);
    expect(up).toHaveLength(1);
    expect(up[0].query.userId).toBe(J.IDS.kids);
    expect(Buffer.from(String(up[0].body), 'base64').equals(await renderAvatarPng('d-fun-emoji-biscuit'))).toBe(true);
    // the same id again changes nothing (no upload)
    const n2 = fakes.calls.length;
    expect((await patchMe(kids, { avatar: 'd-fun-emoji-biscuit' })).statusCode).toBe(200);
    expect(uploads(n2)).toHaveLength(0);
  });

  it('the profile list carries the Jellyfin picture as `tile` even without an uploaded photo (evsiu Home on the box draws it)', async () => {
    await patchMe(kids, { avatar: 'd-fun-emoji-biscuit' });
    const list = (await app.inject({ method: 'GET', url: '/api/profiles', headers: H(admin) })).json() as Profile[];
    const k = list.find((p) => p.id === J.IDS.kids)!;
    expect(k.image).toBeUndefined(); // no photo uploaded: the app draws the avatar itself
    const u = decodeURIComponent((k.tile as { url: string }).url);
    expect(u.startsWith(`/api/img?src=jfu:${J.IDS.kids}:`), u).toBe(true);
  });

  it('other devices of the profile see the new picture (avatar version) on their next GET /api/me', async () => {
    const before = await me(kids2);
    expect(before.avatar).toBe('d-fun-emoji-biscuit');
    await patchMe(kids, { avatar: 'd-fun-emoji-pepper' });
    const after = await me(kids2);
    expect(after.avatar).toBe('d-fun-emoji-pepper');
    expect(after.avatarVersion).toBeGreaterThan(before.avatarVersion ?? 0);
    // and the profile picker shows it
    const list = (await app.inject({ method: 'GET', url: '/api/profiles' })).json() as Profile[];
    expect(list.find((p) => p.id === J.IDS.kids)).toMatchObject({ avatar: 'd-fun-emoji-pepper', avatarVersion: after.avatarVersion });
  });

  it('a non-admin cannot change another profile, nor its own PIN / limits here; unknown ids are 400; legacy ids translate', async () => {
    expect((await patchMe(kids, { avatar: 'd-fun-emoji-olive' }, J.IDS.edison)).statusCode).toBe(403);
    expect((await patchMe(kids, { pin: '1234' })).statusCode).toBe(403);
    expect((await patchMe(kids, { avatar: 'd-fun-emoji-olive', limits: { maxStreams: 9 } })).statusCode).toBe(403);
    expect((await patchMe(kids, { kidsMax: null })).statusCode).toBe(403);
    expect((await patchMe(kids, { avatar: 'not-an-avatar' })).statusCode).toBe(400);
    expect((await patchMe(kids, { avatar: '../../etc/passwd' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${J.IDS.kids}`, headers: H(admin), payload: { avatar: 'nope-not-real' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${J.IDS.kids}`, headers: H(kids), payload: { avatar: 'd-fun-emoji-olive' } })).statusCode).toBe(403);
    expect((await patchMe(kids, { avatar: 'koi-night' })).statusCode).toBe(400); // an old emoji-era id is no longer offered
    expect((await app.inject({ method: 'PATCH', url: '/api/profiles/me', payload: { avatar: 'd-fun-emoji-olive' } })).statusCode).toBe(401);
  });

  it('the admin may change another profile’s picture (self-service route and admin route)', async () => {
    const r = await patchMe(admin, { avatar: 'd-fun-emoji-cosmo' }, J.IDS.kids);
    expect(r.statusCode).toBe(200);
    expect(r.json().avatar).toBe('d-fun-emoji-cosmo');
    const r2 = await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${J.IDS.kids}`, headers: H(admin), payload: { avatar: 'd-fun-emoji-comet' } });
    expect(r2.statusCode).toBe(200);
    expect((r2.json() as AdminProfile).avatar).toBe('d-fun-emoji-comet');
    expect((await me(kids)).avatar).toBe('d-fun-emoji-comet');
  });

  it('an uploaded photo survives a name change and the unchanged avatar an editor sends back; picking a new avatar replaces it (one upload)', async () => {
    const { default: sharp } = await import('sharp');
    const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2b6aa3' } }).jpeg().toBuffer();
    let n = fakes.calls.length;
    const up = await app.inject({ method: 'POST', url: `/api/profiles/${J.IDS.kids}/image`, headers: H(kids), payload: { image: `data:image/jpeg;base64,${jpeg.toString('base64')}` } });
    expect(up.statusCode).toBe(200);
    expect(uploads(n)).toHaveLength(1);
    const photo = (up.json() as Profile).image;
    expect(photo).toMatchObject({ kind: 'url' });
    expect((await me(kids2)).image).toEqual(photo);
    // a rename keeps the photo
    n = fakes.calls.length;
    const renamed = await patchMe(kids, { name: 'Kiddos' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: 'Kiddos', image: photo });
    // the admin editor sends every field, with the same avatar: still the photo, no upload
    const ed = await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${J.IDS.kids}`, headers: H(admin), payload: { name: 'Kiddos', avatar: 'd-fun-emoji-comet', kidsMax: 'PG', limits: {} } });
    expect(ed.statusCode).toBe(200);
    expect((ed.json() as AdminProfile).image).toEqual(photo);
    expect(uploads(n)).toHaveLength(0);
    expect((await me(kids2)).image).toEqual(photo);
    // a new avatar replaces the photo: exactly one upload (the tile)
    n = fakes.calls.length;
    const swapped = await patchMe(kids, { avatar: 'd-fun-emoji-pickle' });
    expect(swapped.json()).toMatchObject({ avatar: 'd-fun-emoji-pickle' });
    expect(swapped.json().image).toBeUndefined();
    expect(uploads(n)).toHaveLength(1);
    expect((await me(kids2)).image).toBeUndefined();
    await patchMe(kids, { name: 'Kids' });
  });

  it('removing a photo puts the avatar tile back with one upload (no delete + re-upload)', async () => {
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 300, height: 300, channels: 4, background: '#a33a2b' } }).png().toBuffer();
    await app.inject({ method: 'POST', url: `/api/profiles/${J.IDS.kids}/image`, headers: H(kids), payload: { image: `data:image/png;base64,${png.toString('base64')}` } });
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: `/api/profiles/${J.IDS.kids}/image`, headers: H(kids), payload: { image: null } });
    expect(r.statusCode).toBe(200);
    expect(r.json().image).toBeUndefined();
    expect(r.json().avatar).toBe('d-fun-emoji-pickle');
    const up = uploads(n);
    expect(up).toHaveLength(1);
    expect(Buffer.from(String(up[0].body), 'base64').equals(await renderAvatarPng('d-fun-emoji-pickle'))).toBe(true);
    expect(fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && c.method === 'DELETE' && c.path === '/UserImage')).toHaveLength(0);
  });

  it('uploads: only real PNG / JPEG / WebP bytes, ≤ 4 MB, re-encoded', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const post = (image: string) => app.inject({ method: 'POST', url: `/api/profiles/${J.IDS.kids}/image`, headers: H(kids), payload: { image } });
    expect((await post(`data:image/png;base64,${svg.toString('base64')}`)).statusCode).toBe(400); // SVG labelled PNG
    expect((await post('data:image/gif;base64,R0lGODlhAQABAAAAACw=')).statusCode).toBe(400);
    expect((await post(`data:image/png;base64,${Buffer.alloc(4 * 1024 * 1024 + 10).toString('base64')}`)).statusCode).toBe(413);
    // someone else's picture: admin only
    expect((await app.inject({ method: 'POST', url: `/api/profiles/${J.IDS.edison}/image`, headers: H(kids), payload: { image: null } })).statusCode).toBe(403);
  });

  it('a Jellyfin failure is logged and returned as a warning (the change itself is kept)', async () => {
    const orig = catalog.jf.setUserImage.bind(catalog.jf);
    catalog.jf.setUserImage = async () => {
      throw new Error('Jellyfin is down');
    };
    try {
      const r = await patchMe(kids, { avatar: 'd-fun-emoji-dash' });
      expect(r.statusCode).toBe(200);
      expect(r.json().avatar).toBe('d-fun-emoji-dash');
      expect(r.json().warning).toMatch(/Jellyfin/);
      expect((await me(kids2)).avatar).toBe('d-fun-emoji-dash');
      const log = (await app.inject({ method: 'GET', url: '/api/admin/audit', headers: H(admin) })).json() as { action: string; detail?: { warning?: string } }[];
      expect(log.find((e) => e.action === 'profile.update' && e.detail?.warning)).toBeTruthy();
    } finally {
      catalog.jf.setUserImage = orig;
    }
  });
});
