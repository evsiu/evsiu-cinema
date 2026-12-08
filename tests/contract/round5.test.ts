// Round 5 · the BFF against fake Jellyfin / Seerr / Radarr / Sonarr: the progress ledger through an eviction and a
// re-import, profiles + invites + limits, 2FA, audit, keep-while-watching tags, Live TV, the RAM head store and the
// PlaybackInfo cache. Every Jellyfin request is checked against @jellyfin/sdk's own operations; every Seerr body
// against seerr-api.yml; every Radarr/Sonarr body against their OpenAPI specs.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Ajv from 'ajv';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminProfile, CreatedInvite, HomeData, LiveChannel, PlaybackSession, RecordingsData, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { Warmer, warmConfigFromEnv } from '../../server/src/playback/warm';
import { base32Decode, totp } from '../../server/src/security/totp';
import * as J from '../fixtures/jellyfin';
import { startFakes, type Call } from './fakes';
import { sdkOpsFor } from './jellyfin-sdk';
import { matchOperation, validateRequestBody } from './seerr-spec';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let arr: FastifyInstance;
let arrUrl = '';
const arrCalls: { method: string; path: string; body: unknown }[] = [];
let sid = '';
let remoteDir = '';
let harborBytes: Buffer;
const H = (s = sid) => ({ 'x-evsiu-session': s });
const since = (n: number) => fakes.calls.slice(n);
const find = (calls: Call[], server: Call['server'], method: string, path: string | RegExp) => calls.filter((c) => c.server === server && c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path)));
const login = async (profileId: string, pin?: string, extra: Record<string, unknown> = {}) => (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin }, ...extra })).json() as { session: string; profile: { id: string; name: string } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Radarr / Sonarr OpenAPI schemas for the keep-tag requests
const ajv = new Ajv({ strict: false, allErrors: true });
const arrSchema = (file: string, name: string) => {
  const spec = JSON.parse(readFileSync(new URL(`../../contracts/${file}`, import.meta.url), 'utf8')) as { components: { schemas: Record<string, unknown> } };
  const id = `${file}#`;
  if (!ajv.getSchema(id)) ajv.addSchema({ $id: id, components: spec.components });
  return ajv.compile({ $ref: `${id}/components/schemas/${name}` });
};

beforeAll(async () => {
  remoteDir = mkdtempSync(join(tmpdir(), 'evsiu-r5-remote-'));
  harborBytes = Buffer.alloc(3 * 1024 * 1024);
  for (let i = 0; i < harborBytes.length; i++) harborBytes[i] = (i * 13 + 5) & 255;
  const harborPath = join(remoteDir, 'Quiet Harbor.webm');
  writeFileSync(harborPath, harborBytes);
  fakes = await startFakes({ harborFile: { path: harborPath, size: harborBytes.length }, media: { body: harborBytes, type: 'video/webm' } });
  // fake Radarr + Sonarr for the keep tag
  arr = Fastify();
  const tags: { id: number; label: string }[] = [{ id: 1, label: 'prewarm' }];
  const movies = [{ id: 11, tmdbId: J.HARBOR_TMDB, title: 'Quiet Harbor', tags: [] as number[] }, { id: 12, tmdbId: 900001, title: 'The Long Meridian', tags: [] as number[] }, { id: 13, tmdbId: 123456, title: 'Something Else', tags: [1] }];
  const series = [{ id: 21, tvdbId: 7001, tmdbId: 900101, title: 'Low Tide', tags: [] as number[] }];
  arr.addHook('onRequest', async (req) => void arrCalls.push({ method: req.method, path: req.url.split('?')[0], body: undefined }));
  arr.addHook('preHandler', async (req) => void (arrCalls[arrCalls.length - 1].body = req.body));
  for (const kind of ['radarr', 'sonarr'] as const) {
    arr.get(`/${kind}/api/v3/tag`, async () => tags);
    arr.post<{ Body: { label: string } }>(`/${kind}/api/v3/tag`, async (req) => {
      const t = { id: tags.length + 1, label: req.body.label };
      tags.push(t);
      return t;
    });
  }
  arr.get('/radarr/api/v3/movie', async () => movies);
  arr.put<{ Body: { movieIds: number[]; tags: number[]; applyTags: string } }>('/radarr/api/v3/movie/editor', async (req) => {
    for (const m of movies.filter((x) => req.body.movieIds.includes(x.id))) m.tags = req.body.applyTags === 'add' ? [...new Set([...m.tags, ...req.body.tags])] : m.tags.filter((t) => !req.body.tags.includes(t));
    return movies;
  });
  arr.get('/sonarr/api/v3/series', async () => series);
  arr.put<{ Body: { seriesIds: number[]; tags: number[]; applyTags: string } }>('/sonarr/api/v3/series/editor', async (req) => {
    for (const s of series.filter((x) => req.body.seriesIds.includes(x.id))) s.tags = req.body.applyTags === 'add' ? [...new Set([...s.tags, ...req.body.tags])] : s.tags.filter((t) => !req.body.tags.includes(t));
    return series;
  });
  await arr.listen({ port: 0, host: '127.0.0.1' });
  arrUrl = `http://127.0.0.1:${(arr.server.address() as AddressInfo).port}`;
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-r5-'));
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent',
    HEADSTORE_DIR: join(cacheDir, 'heads'), HEADSTORE_GB: '1', RADARR_URL: `${arrUrl}/radarr`, RADARR_API_KEY: 'rk', SONARR_URL: `${arrUrl}/sonarr`, SONARR_API_KEY: 'sk', PUBLIC_URL: 'https://cinema.example.invalid',
    LAN_CIDRS: '127.0.0.0/8,192.168.0.0/16',
  });
  const warmer = new Warmer({ ...warmConfigFromEnv({}), roots: [remoteDir], ffprobe: null });
  ({ app, catalog } = (await buildApp(cfg, { warmer })) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  // Jellyfin already has a resume point from another client (Swiftfin): imported into the ledger at login
  fakes.state.userData.set(J.IDS.edison, new Map([[J.IDS.meridian, { PlaybackPositionTicks: 3000 * 10_000_000, Played: false, LastPlayedDate: new Date(Date.now() - 3600_000).toISOString() }]]));
  sid = (await login(J.IDS.edison, '1234')).session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
  await arr?.close();
});

describe('progress ledger', () => {
  it('login imports what other clients recorded in Jellyfin', async () => {
    for (let i = 0; i < 50 && !catalog.state.ledger.get(J.IDS.edison, 'movie:tmdb:900001'); i++) await sleep(20);
    expect(catalog.state.ledger.get(J.IDS.edison, 'movie:tmdb:900001')).toMatchObject({ positionSec: 3000, source: 'jellyfin', itemId: J.IDS.meridian });
  });

  it('watch 40 % → Maintainerr evicts → Continue Watching still has it ("On demand") → re-request → new item id → the ledger writes the position back and Play resumes at 40 %', async () => {
    // 1. play Quiet Harbor (60 s) and stop at 24 s
    const s1 = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900033', headers: H(), payload: {} })).json() as PlaybackSession;
    expect(s1.itemId).toBe(J.harborId(1));
    for (const [pos, ev] of [[10, 'progress'], [24, 'stop']] as const)
      await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: s1.itemId, mediaSourceId: s1.mediaSourceId, playSessionId: s1.playSessionId, positionSec: pos, event: ev } });
    expect(catalog.state.ledger.get(J.IDS.edison, 'movie:tmdb:900033')).toMatchObject({ positionSec: 24, durationSec: 60, itemId: J.harborId(1) });
    // 2. evicted: the item disappears from Jellyfin (and with it Jellyfin's resume point)
    fakes.state.harbor.state = 'evicted';
    catalog.invalidateIndex();
    await catalog.tmdbIndex();
    const home = (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).json() as HomeData;
    const up = home.rows.find((r) => r.id === 'upnext')!;
    const entry = up.items.find((i) => i.title.id === 'tmdb-movie-900033')!;
    expect(entry.title.availability.state).toBe('ondemand');
    expect(entry.title.user?.progress).toBeCloseTo(0.4, 5);
    const title = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900033', headers: H() })).json() as TitleDetail;
    expect(title.user?.positionSec).toBe(24);
    // 3. re-request; the import lands as a NEW Jellyfin item
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900033' } });
    let st = { availability: { state: '' }, jellyfinId: '' };
    for (let i = 0; i < 6 && st.availability.state !== 'ready'; i++) st = (await app.inject({ method: 'GET', url: '/api/status/tmdb-movie-900033', headers: H() })).json();
    expect(st.jellyfinId).toBe(J.harborId(2));
    await catalog.indexSync;
    const wb = find(since(n), 'jellyfin', 'POST', `/UserItems/${J.harborId(2)}/UserData`);
    expect(wb.length).toBeGreaterThanOrEqual(1);
    expect(wb[0].query.userId).toBe(J.IDS.edison);
    expect(wb[0].body).toMatchObject({ PlaybackPositionTicks: 24 * 10_000_000, Played: false });
    // 4. Play resumes at 40 % on the new item (and every Jellyfin client sees the same position)
    const s2 = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900033', headers: H(), payload: {} })).json() as PlaybackSession;
    expect(s2.itemId).toBe(J.harborId(2));
    expect(s2.startSec).toBe(20);
    expect(fakes.state.userData.get(J.IDS.edison)?.get(J.harborId(2))?.PlaybackPositionTicks).toBe(24 * 10_000_000);
  });

  it('export / import of a profile’s ledger; marking an on-demand movie watched updates the ledger only', async () => {
    const exp = (await app.inject({ method: 'GET', url: '/api/ledger/export', headers: H() })).json() as { format: string; rows: { key: string }[] };
    expect(exp.format).toBe('evsiu-ledger');
    expect(exp.rows.map((r) => r.key)).toContain('movie:tmdb:900033');
    const kids = (await login(J.IDS.kids)).session;
    expect((await app.inject({ method: 'POST', url: '/api/ledger/import', headers: H(kids), payload: exp })).json().applied).toBeGreaterThan(0);
    expect(catalog.state.ledger.get(J.IDS.kids, 'movie:tmdb:900033')?.positionSec).toBe(24);
    expect((await app.inject({ method: 'POST', url: '/api/ledger/import', headers: H(kids), payload: { nope: 1 } })).statusCode).toBe(400);
    await app.inject({ method: 'POST', url: '/api/watched', headers: H(), payload: { titleId: 'tmdb-movie-900777', watched: true } });
    expect(catalog.state.ledger.get(J.IDS.edison, 'movie:tmdb:900777')?.played).toBe(true);
  });
});

describe('profiles, limits and invites (admin)', () => {
  let mia: AdminProfile;
  it('Add profile: Jellyfin user (POST /Users/New), policy with library access + limits, avatar as the user image, Seerr import + quotas', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(), payload: { name: 'Mia', pin: '2468', avatar: 'd-fun-emoji-mochi', limits: { maxStreams: 1, remoteMbps: 6, movieQuota: 5, tvQuota: 2, quotaDays: 7 } } });
    expect(r.statusCode).toBe(201);
    mia = r.json();
    expect(mia).toMatchObject({ name: 'Mia', avatar: 'd-fun-emoji-mochi', hasPin: false, isKids: false, limits: { maxStreams: 1, remoteMbps: 6, movieQuota: 5, tvQuota: 2 } });
    const c = since(n);
    expect(find(c, 'jellyfin', 'POST', '/Users/New')[0].body).toEqual({ Name: 'Mia', Password: '' });
    const pol = find(c, 'jellyfin', 'POST', `/Users/${mia.id}/Policy`)[0].body as Record<string, unknown>;
    expect(pol).toMatchObject({ IsAdministrator: false, EnableAllFolders: true, EnableRemoteAccess: true, MaxActiveSessions: 1, RemoteClientBitrateLimit: 6_000_000, MaxParentalRating: null });
    expect(fakes.state.userImages.get(mia.id)).toBeGreaterThan(1000); // base64 PNG of the tile (legacy "koi" → tropical-fish)
    const imp = find(c, 'seerr', 'POST', '/api/v1/user/import-from-jellyfin')[0];
    expect(validateRequestBody('POST', '/user/import-from-jellyfin', imp.body)).toEqual([]);
    expect(imp.body).toEqual({ jellyfinUserIds: [mia.id] });
    const q = find(c, 'seerr', 'POST', /\/api\/v1\/user\/\d+\/settings\/main$/)[0];
    expect(matchOperation('POST', q.path.replace('/api/v1', ''))?.template).toBe('/user/{userId}/settings/main');
    expect(validateRequestBody('POST', '/user/{userId}/settings/main', q.body)).toEqual([]);
    expect(q.body).toEqual({ movieQuotaLimit: 5, movieQuotaDays: 7, tvQuotaLimit: 2, tvQuotaDays: 7 });
    // the new profile appears on the picker with its avatar and opens with one tap
    const list = (await app.inject({ method: 'GET', url: '/api/profiles' })).json() as { id: string; avatar: string }[];
    expect(list.find((p) => p.id === mia.id)?.avatar).toBe('d-fun-emoji-mochi');
    expect((await login(mia.id)).profile.name).toBe('Mia');
  });

  it('validation: duplicate names, bad PINs, unknown kids limits; non-admins get 403', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(), payload: { name: 'mia' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(), payload: { name: 'Ana', kidsMax: 'R' } })).statusCode).toBe(400);
    const kids = (await login(J.IDS.kids)).session;
    expect((await app.inject({ method: 'GET', url: '/api/admin/profiles', headers: H(kids) })).statusCode).toBe(403);
  });

  it('per-profile stream limit (Mia: 1 at a time) and remote bitrate cap', async () => {
    const m1 = (await login(mia.id)).session;
    const m2 = (await login(mia.id, '2468', { remoteAddress: '100.90.1.2' })).session; // over Tailscale
    const a = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(m1), payload: {} });
    expect(a.statusCode).toBe(200);
    const b = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(m2), payload: {}, remoteAddress: '100.90.1.2' });
    expect(b.statusCode).toBe(429);
    expect(b.json().code).toBe('stream_limit');
    const s = a.json() as PlaybackSession;
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(m1), payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: 3, event: 'stop' } });
    const n = fakes.calls.length;
    const c = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(m2), payload: {}, remoteAddress: '100.90.1.2' });
    expect(c.statusCode).toBe(200);
    const pb = find(since(n), 'jellyfin', 'POST', `/Items/${J.IDS.meridian}/PlaybackInfo`)[0].body as { MaxStreamingBitrate?: number };
    expect(pb.MaxStreamingBitrate).toBeLessThanOrEqual(6_000_000);
  });

  it('edit: rename, PIN, kids limit (Jellyfin rating score), avatar', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${mia.id}`, headers: H(), payload: { name: 'Mia R', pin: null, kidsMax: 'PG-13', avatar: 'd-fun-emoji-comet' } })).json() as AdminProfile;
    expect(r).toMatchObject({ name: 'Mia R', avatar: 'd-fun-emoji-comet', isKids: true, maxCert: 'PG-13' });
    const c = since(n);
    expect(find(c, 'jellyfin', 'POST', '/Users')[0]).toMatchObject({ query: { userId: mia.id }, body: { Name: 'Mia R' } });
    expect(find(c, 'jellyfin', 'POST', '/Users/Password')[0]).toMatchObject({ query: { userId: mia.id }, body: { ResetPassword: true } });
    expect((find(c, 'jellyfin', 'POST', `/Users/${mia.id}/Policy`)[0].body as { MaxParentalRating: number }).MaxParentalRating).toBe(13);
  });

  it('upload your own picture: re-encoded 512 × 512 PNG → Jellyfin user image; the profile then shows it', async () => {
    const { default: sharp } = await import('sharp');
    const jpeg = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#a33a2b' } }).jpeg().toBuffer();
    const r = await app.inject({ method: 'POST', url: `/api/profiles/${mia.id}/image`, headers: H(), payload: { image: `data:image/jpeg;base64,${jpeg.toString('base64')}` } });
    expect(r.statusCode).toBe(200);
    expect(r.json().image.url).toContain('jfu%3A');
    expect((await app.inject({ method: 'POST', url: `/api/profiles/${mia.id}/image`, headers: H(), payload: { image: 'data:text/html;base64,PGgxPg==' } })).statusCode).toBe(400);
  });

  it('invite link → onboarding → a new profile with the invite’s limits; one use only; revoke; rate-limited', async () => {
    const inv = (await app.inject({ method: 'POST', url: '/api/admin/invites', headers: H(), payload: { label: 'Lake house', hours: 48, maxUses: 1, limits: { maxStreams: 2, remoteMbps: 5 } } })).json() as CreatedInvite;
    expect(inv.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(inv.url).toBe(`https://cinema.example.invalid/invite/${inv.code}`);
    expect(inv.qrSvg).toMatch(/^<svg[^>]*viewBox/); // the QR encodes the link (rendered server-side, no script)
    expect(inv.qrSvg).not.toMatch(/<script|href=/i);
    const info = (await app.inject({ method: 'GET', url: `/api/invite/${inv.code.toLowerCase()}` })).json();
    expect(info).toMatchObject({ valid: true, label: 'Lake house' });
    const r = await app.inject({ method: 'POST', url: `/api/invite/${inv.code}/redeem`, payload: { name: 'Theo', pin: '1357', avatar: 'd-fun-emoji-olive' } });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ name: 'Theo', avatar: 'd-fun-emoji-olive', limits: { maxStreams: 2, remoteMbps: 5 }, inviteId: inv.invite.id });
    expect((await app.inject({ method: 'POST', url: `/api/invite/${inv.code}/redeem`, payload: { name: 'Theo2' } })).statusCode).toBe(410);
    expect((await app.inject({ method: 'GET', url: `/api/invite/${inv.code}` })).json()).toMatchObject({ valid: false, reason: 'This invite has already been used.' });
    const inv2 = (await app.inject({ method: 'POST', url: '/api/admin/invites', headers: H(), payload: { hours: 2, maxUses: 3 } })).json() as CreatedInvite;
    await app.inject({ method: 'DELETE', url: `/api/admin/invites/${inv2.invite.id}`, headers: H() });
    expect((await app.inject({ method: 'GET', url: `/api/invite/${inv2.code}` })).json().reason).toMatch(/withdrawn/);
    const list = (await app.inject({ method: 'GET', url: '/api/admin/invites', headers: H() })).json() as { id: string; active: boolean }[];
    expect(list.map((x) => x.active)).toEqual([false, false]);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await app.inject({ method: 'GET', url: '/api/invite/AAAA-BBBB-CCCC', remoteAddress: '203.0.113.50' })).statusCode);
    expect(codes).toContain(429);
  });

  it('delete: the ledger export comes back first; Jellyfin + Seerr users removed', async () => {
    catalog.state.ledger.record(mia.id, { key: 'movie:tmdb:900001', kind: 'movie', tmdb: 900001, positionSec: 100, durationSec: 8000, at: Date.now(), source: 'report' });
    const n = fakes.calls.length;
    const exp = (await app.inject({ method: 'DELETE', url: `/api/admin/profiles/${mia.id}`, headers: H() })).json() as { format: string; rows: unknown[]; profileName: string };
    expect(exp).toMatchObject({ format: 'evsiu-ledger', profileName: 'Mia R' });
    expect(exp.rows).toHaveLength(1);
    expect(find(since(n), 'jellyfin', 'DELETE', `/Users/${mia.id}`)).toHaveLength(1);
    expect(find(since(n), 'seerr', 'DELETE', /\/api\/v1\/user\/\d+$/)).toHaveLength(1);
    expect(catalog.state.ledger.list(mia.id)).toEqual([]);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/profiles/${J.IDS.edison}`, headers: H() })).statusCode).toBe(400);
  });

  it('audit log records who did what from where (CF-Connecting-IP believed only from a trusted proxy)', async () => {
    // through the tunnel (behind Cloudflare Access): cloudflared → NPM → BFF on 127.0.0.1 (trusted)
    const access = { 'cf-access-authenticated-user-email': 'guest@example.invalid' };
    await login(J.IDS.kids, undefined, { headers: { ...access, 'cf-connecting-ip': '203.0.113.77' } });
    // a forged header from an untrusted peer is ignored: the peer's own address is logged
    await login(J.IDS.kids, undefined, { headers: { ...access, 'cf-connecting-ip': '1.1.1.1' }, remoteAddress: '198.51.100.7' });
    const log = (await app.inject({ method: 'GET', url: '/api/admin/audit', headers: H() })).json() as { action: string; ip?: string; ok: boolean; actorName?: string }[];
    const actions = log.map((e) => e.action);
    for (const a of ['login', 'profile.create', 'profile.update', 'profile.image.upload', 'invite.create', 'invite.revoke', 'profile.delete', 'ledger.export', 'ledger.import']) expect(actions).toContain(a);
    expect(log.filter((e) => e.action === 'login').map((e) => e.ip)).toEqual(expect.arrayContaining(['203.0.113.77', '198.51.100.7']));
    expect(log.some((e) => e.action === 'invite.redeem' && !e.ok)).toBe(true);
  });
});

describe('keep-while-watching → Radarr/Sonarr tag for Maintainerr', () => {
  it('lists every title any profile is mid-way through; syncs the evsiu-keep tag (bodies valid per the Arr OpenAPI specs)', async () => {
    const prot = (await app.inject({ method: 'GET', url: '/api/admin/protected', headers: H() })).json() as { titleId: string; viewers: { name: string; state: string }[] }[];
    expect(prot.map((p) => p.titleId)).toEqual(expect.arrayContaining(['tmdb-movie-900033', 'tmdb-movie-900001']));
    expect(prot.find((p) => p.titleId === 'tmdb-movie-900033')!.viewers.map((v) => v.name).sort()).toEqual(['Edison', 'Kids']);
    catalog.state.ledger.record(J.IDS.edison, { key: 'ep:tmdb:900101:s1e3', kind: 'episode', tmdb: 900101, season: 1, episode: 3, positionSec: 600, durationSec: 3120, at: Date.now(), source: 'report' });
    const r = (await app.inject({ method: 'POST', url: '/api/admin/protected/sync', headers: H() })).json();
    expect(r.radarr).toMatchObject({ added: 2, removed: 0 });
    expect(r.sonarr).toMatchObject({ added: 1 });
    const editor = arrSchema('radarr-openapi.json', 'MovieEditorResource');
    const sEditor = arrSchema('sonarr-openapi.json', 'SeriesEditorResource');
    const tagRes = arrSchema('radarr-openapi.json', 'TagResource');
    for (const c of arrCalls.filter((x) => x.method === 'PUT')) {
      const v = c.path.includes('movie') ? editor : sEditor;
      expect(v(c.body), JSON.stringify(v.errors)).toBe(true);
    }
    for (const c of arrCalls.filter((x) => x.method === 'POST')) expect(tagRes(c.body)).toBe(true);
    // a title nobody watches any more loses the tag on the next sync
    catalog.state.ledger.deleteProfile(J.IDS.kids);
    catalog.state.ledger.record(J.IDS.edison, { key: 'movie:tmdb:900001', kind: 'movie', played: true, at: Date.now() - 90 * 86_400_000, source: 'manual', explicit: true });
    catalog.state.db.prepare('UPDATE progress SET updated_at = ?, played_at = ? WHERE key = ?').run(Date.now() - 90 * 86_400_000, Date.now() - 90 * 86_400_000, 'movie:tmdb:900001');
    const r2 = (await app.inject({ method: 'POST', url: '/api/admin/protected/sync', headers: H() })).json();
    expect(r2.radarr).toMatchObject({ removed: 1 });
  });
});

describe('Live TV', () => {
  it('guide (POST /LiveTv/Programs), favourites, record one airing + a series, recordings, tune with now/next + Start over, close the live stream on stop', async () => {
    const guide = (await app.inject({ method: 'GET', url: '/api/live?hours=6', headers: H() })).json() as LiveChannel[];
    expect(guide.map((c) => c.number)).toEqual(['3.1', '12.1', '1002']);
    expect(guide[0].source).toBe('antenna');
    expect(guide[2].source).toBe('streaming');
    expect(guide[1].favorite).toBe(true);
    expect(guide[0].programs.length).toBeGreaterThan(8);
    // page-load budget: the guide ships without synopses / false flags; a synopsis is fetched on demand; a revalidation is a 304
    expect(JSON.stringify(guide)).not.toMatch(/"overview"|"is(Sports|News|Kids|Movie|New)":false/);
    const ov = await app.inject({ method: 'GET', url: `/api/live/program/${guide[0].programs[0].id}`, headers: H() });
    expect(ov.statusCode).toBe(200);
    expect(typeof ov.json().overview).toBe('string');
    const first = await app.inject({ method: 'GET', url: '/api/live?hours=6', headers: H() });
    const again = await app.inject({ method: 'GET', url: '/api/live?hours=6', headers: { ...H(), 'if-none-match': String(first.headers.etag) } });
    expect(again.statusCode).toBe(304);
    const n = fakes.calls.length;
    await app.inject({ method: 'POST', url: '/api/live/favorite', headers: H(), payload: { channelId: guide[0].id, on: true } });
    expect(find(since(n), 'jellyfin', 'POST', `/UserFavoriteItems/${J.CHANNEL_IDS.desert3}`)).toHaveLength(1);
    // record the race (airing now) and every "Quiz Canyon"
    const raceTimer = (await app.inject({ method: 'POST', url: '/api/live/record', headers: H(), payload: { programId: 'pr-race' } })).json() as { id: string };
    // the id handed back must be the one Jellyfin assigned (cancelling with the throwaway default id was a 404)
    expect(raceTimer.id).toBe(fakes.state.timers[0].Id);
    const quiz = guide[0].programs.find((p) => p.title === 'Quiz Canyon')!;
    await app.inject({ method: 'POST', url: '/api/live/record', headers: H(), payload: { programId: quiz.id, series: true } });
    const c = since(n);
    expect(find(c, 'jellyfin', 'GET', '/LiveTv/Timers/Defaults')).toHaveLength(2);
    expect(find(c, 'jellyfin', 'POST', '/LiveTv/Timers')[0].body).toMatchObject({ ProgramId: 'pr-race', ChannelId: J.CHANNEL_IDS.racing, PrePaddingSeconds: 60 });
    expect(find(c, 'jellyfin', 'POST', '/LiveTv/SeriesTimers')[0].body).toMatchObject({ RecordNewOnly: true });
    const rec = (await app.inject({ method: 'GET', url: '/api/live/recordings', headers: H() })).json() as RecordingsData;
    expect(rec.recordings[0]).toMatchObject({ title: 'Night Race · Harbour Circuit', status: 'recording', channelName: 'Racing Live' });
    expect(rec.series[0]).toMatchObject({ newOnly: true });
    // tune Racing Live: now / next and Start over (the recording of the current programme)
    const live = (await app.inject({ method: 'POST', url: `/api/play/jf-${J.CHANNEL_IDS.racing}`, headers: H(), payload: {} })).json() as PlaybackSession;
    expect(live.ephemeral).toBe(true);
    expect(live.protocol).toBe('hls');
    expect(live.live).toMatchObject({ number: '1002', name: 'Racing Live', now: { title: 'Night Race · Harbour Circuit' }, startOverId: rec.recordings[0].id });
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: live.itemId, mediaSourceId: live.mediaSourceId, playSessionId: live.playSessionId, positionSec: 5, event: 'stop' } });
    expect(fakes.state.closedLiveStreams).toContain('ls-1002');
    // cancel
    const timers = fakes.state.timers.map((t) => t.Id);
    expect((await app.inject({ method: 'DELETE', url: `/api/live/timer/${timers[0]}`, headers: H() })).statusCode).toBe(204);
    expect(fakes.state.timers).toHaveLength(0);
    // a stale / programme id still stops the running recording instead of a 404
    await app.inject({ method: 'POST', url: '/api/live/record', headers: H(), payload: { programId: 'pr-race' } });
    expect((await app.inject({ method: 'DELETE', url: '/api/live/timer/pr-race', headers: H() })).statusCode).toBe(204);
    expect(fakes.state.timers).toHaveLength(0);
    // kids can't schedule recordings
    const kids = (await login(J.IDS.kids)).session;
    expect((await app.inject({ method: 'POST', url: '/api/live/record', headers: H(kids), payload: { programId: 'pr-race' } })).statusCode).toBe(403);
  });
});

describe('RAM head store + PlaybackInfo cache', () => {
  it('a 300 ms dwell fills the head + tail from the mount; Play then streams the start from RAM, spliced with Jellyfin, byte-identical', async () => {
    const hint = (await app.inject({ method: 'POST', url: '/api/hint', headers: H(), payload: { titleId: 'tmdb-movie-900033' } })).json();
    expect(['queued', 'filling', 'ready']).toContain(hint.state);
    const e = catalog.heads!.list().find((x) => x.reasons.includes('focus'))!;
    expect(await catalog.heads!.whenReady(e.id)).toBeTruthy();
    const n = fakes.calls.length;
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900033', headers: H(), payload: {} })).json() as PlaybackSession;
    expect(s.headCached).toBe(true);
    expect(s.protocol).toBe('direct');
    // PlaybackInfo came from the BFF's cache (the hint pre-computed it after the first play for this device)
    expect(find(since(n), 'jellyfin', 'POST', `/Items/${J.harborId(2)}/PlaybackInfo`)).toHaveLength(0);
    const res = await app.inject({ method: 'GET', url: s.url, headers: { range: 'bytes=0-' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['x-evsiu-head']).toMatch(/^ram;\d+/);
    expect(res.headers['content-range']).toBe(`bytes 0-${harborBytes.length - 1}/${harborBytes.length}`);
    expect(res.rawPayload.equals(harborBytes)).toBe(true);
    const tail = await app.inject({ method: 'GET', url: s.url, headers: { range: `bytes=${harborBytes.length - 4096}-` } });
    expect(tail.headers['x-evsiu-head']).toBeDefined();
    expect(tail.rawPayload.equals(harborBytes.subarray(harborBytes.length - 4096))).toBe(true);
    const snap = (await app.inject({ method: 'GET', url: '/api/admin/headstore', headers: H() })).json();
    expect(snap.headStore.hits).toBeGreaterThanOrEqual(1);
    expect(snap.playbackInfoCache.hits).toBeGreaterThanOrEqual(1);
  });
});

describe('admin 2FA (TOTP)', () => {
  it('enrol with a QR / secret; admin actions then need a fresh code per session; replayed codes fail; wrong codes are rate-limited', async () => {
    const setup = (await app.inject({ method: 'POST', url: '/api/2fa/setup', headers: H() })).json() as { secret: string; uri: string; qrSvg: string };
    expect(setup.uri).toMatch(/^otpauth:\/\/totp\/evsiu%20Media:Edison%40evsiu\?secret=[A-Z2-7]+&issuer=evsiu%20Media/);
    expect(setup.qrSvg).toMatch(/^<svg/);
    const key = base32Decode(setup.secret);
    expect((await app.inject({ method: 'POST', url: '/api/2fa/confirm', headers: H(), payload: { code: '000000' } })).statusCode).toBe(400);
    const st = (await app.inject({ method: 'POST', url: '/api/2fa/confirm', headers: H(), payload: { code: totp(key) } })).json();
    expect(st).toEqual({ enrolled: true, verified: true, required: true });
    expect((await app.inject({ method: 'GET', url: '/api/admin/profiles', headers: H() })).statusCode).toBe(200);
    // a new session must verify first
    const s2 = (await login(J.IDS.edison, '1234')).session;
    const denied = await app.inject({ method: 'GET', url: '/api/admin/profiles', headers: H(s2) });
    expect(denied.statusCode).toBe(401);
    expect(denied.json().code).toBe('mfa_required');
    // the code used to enrol can't be replayed; the next one works
    expect((await app.inject({ method: 'POST', url: '/api/2fa/verify', headers: H(s2), payload: { code: totp(key) } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/2fa/verify', headers: H(s2), payload: { code: totp(key, Date.now() + 30_000) } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/admin/profiles', headers: H(s2) })).statusCode).toBe(200);
    const s3 = (await login(J.IDS.edison, '1234')).session;
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await app.inject({ method: 'POST', url: '/api/2fa/verify', headers: H(s3), payload: { code: '111111' } })).statusCode);
    expect(codes).toContain(429);
    const log = catalog.state.audit.list({ limit: 50 }).map((e) => `${e.action}:${e.ok}`);
    expect(log).toEqual(expect.arrayContaining(['2fa.enrol:true', '2fa.enrol:false', '2fa.verify:true', '2fa.verify:false']));
  });
});

describe('@jellyfin/sdk', () => {
  it('every Jellyfin request the BFF made in this file is an SDK operation (method + path)', () => {
    const jf = fakes.calls.filter((c) => c.server === 'jellyfin');
    const unknown = jf.filter((c) => !sdkOpsFor(c.method, c.path).length && !/^\/(videos|Videos)\//.test(c.path)).map((c) => `${c.method} ${c.path}`);
    expect([...new Set(unknown)]).toEqual([]);
    const used = new Set(jf.flatMap((c) => sdkOpsFor(c.method, c.path).map((o) => o.name)));
    for (const name of ['getItemUserData', 'updateItemUserData', 'createUserByName', 'updateUserPolicy', 'updateUserPassword', 'updateUser', 'deleteUser', 'postUserImage', 'getLiveTvChannels', 'getPrograms', 'getDefaultTimer', 'createTimer', 'createSeriesTimer', 'cancelTimer', 'getTimers', 'getSeriesTimers', 'getRecordings', 'closeLiveStream', 'markFavoriteItem'])
      expect(used, name).toContain(name);
  });
});
