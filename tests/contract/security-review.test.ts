// Security review 2026-10 (docs/notes/SECURITY-REVIEW-2026-10.md): one test per fixed finding. Each failed against the
// code before the review and passes after it. Fakes: tests/contract/fakes.ts (Jellyfin, Seerr) plus a tiny Sonarr and
// a Cloudflare Access certs endpoint below.
import { generateKeyPairSync, sign as rsaSign, type KeyObject } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESSION_HEADER } from '../../shared/api';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { loggerOptions, redactUrl, streamUpstreamUrl } from '../../server/src/security/hardening';
import { HARBOR_TMDB, IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

// ---------- a tiny Sonarr (single-episode Get) + Cloudflare Access certs ----------
const access = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-kid-1';
const TEAM = 'evsiu-test';
const AUD = 'aud-evsiu-cinema';
export function accessJwt(key: KeyObject, claims: Record<string, unknown>, kid = KID): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = `${enc({ alg: 'RS256', kid, typ: 'JWT' })}.${enc({ iss: `https://${TEAM}.cloudflareaccess.com`, aud: [AUD], exp: Math.floor(Date.now() / 1000) + 600, email: 'friend@example.com', ...claims })}`;
  return `${head}.${rsaSign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`;
}
let side: FastifyInstance;
let sideUrl = '';
const sonarrCalls: { method: string; path: string; body: unknown }[] = [];

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
const webDir = mkdtempSync(join(tmpdir(), 'evsiu-sec-web-'));
const H = (sid: string, extra: Record<string, string> = {}) => ({ [SESSION_HEADER]: sid, ...extra });
const ENV_KEYS = ['CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'CF_ACCESS_CERTS_URL', 'EPISODE_GET_DAILY'] as const;

let admin = '';
let kids = '';
let guest = '';
let guestId = '';

const login = async (profileId: string, pin?: string, remoteAddress?: string) => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin }, ...(remoteAddress ? { remoteAddress } : {}) });
  return r;
};

beforeAll(async () => {
  side = Fastify();
  side.addHook('onRequest', async (req) => void sonarrCalls.push({ method: req.method, path: req.url.split('?')[0], body: undefined }));
  side.get('/certs', async () => ({ keys: [{ ...(access.publicKey.export({ format: 'jwk' }) as object), kid: KID, alg: 'RS256', use: 'sig' }] }));
  side.get<{ Querystring: { tvdbId?: string } }>('/sonarr/api/v3/series', async (req) => [{ id: 41, title: 'Low Tide', tvdbId: Number(req.query.tvdbId), tmdbId: 900101, monitored: true, seasons: [] }]);
  side.get<{ Querystring: { seasonNumber?: string } }>('/sonarr/api/v3/episode', async (req) =>
    Array.from({ length: 10 }, (_, i) => ({ id: 5000 + (Number(req.query.seasonNumber ?? 1) * 100) + i + 1, seriesId: 41, seasonNumber: Number(req.query.seasonNumber ?? 1), episodeNumber: i + 1, monitored: false, hasFile: false, title: `E${i + 1}` })),
  );
  side.put('/sonarr/api/v3/episode/monitor', async (_req, reply) => reply.code(202).send([]));
  side.post('/sonarr/api/v3/command', async (_req, reply) => reply.code(201).send({ id: 1, name: 'EpisodeSearch' }));
  await side.listen({ port: 0, host: '127.0.0.1' });
  sideUrl = `http://127.0.0.1:${(side.server.address() as AddressInfo).port}`;

  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>evsiu</title><div id="root"></div>');
  Object.assign(process.env, { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD, CF_ACCESS_CERTS_URL: `${sideUrl}/certs`, EPISODE_GET_DAILY: '2' });
  fakes = await startFakes();
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-sec-'));
  const built = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: webDir, SONARR_URL: `${sideUrl}/sonarr`, SONARR_API_KEY: 'sonarr-key',
    PUBLIC_URL: 'https://media.evsiu.com', TRUSTED_PROXIES: '127.0.0.0/8', LAN_CIDRS: '192.168.1.0/24',
  }));
  app = built.app;
  catalog = built.catalog!;
  await app.ready();
  admin = (await login(IDS.edison, '1234')).json().session;
  kids = (await login(IDS.kids)).json().session;
  // a guest from an invite (1 movie request, 1 screen)
  const inv = await app.inject({ method: 'POST', url: '/api/admin/invites', headers: H(admin), payload: { hours: 24, maxUses: 1, limits: { movieQuota: 1, maxStreams: 1 } } });
  expect(inv.statusCode, inv.body).toBe(201);
  const red = await app.inject({ method: 'POST', url: `/api/invite/${inv.json().code}/redeem`, payload: { name: 'Guest', pin: '4321' } });
  expect(red.statusCode, red.body).toBe(201);
  guestId = red.json().id;
  guest = (await login(guestId, '4321')).json().session;
});
afterAll(async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  await app?.close();
  await fakes?.close();
  await side?.close();
});

describe('stream proxy (F1)', () => {
  it('a double-encoded dot segment cannot climb out of /Videos/<item>/ to another Jellyfin endpoint', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(admin), payload: { caps: { h264: true, aac: true } } })).json() as PlaybackSession;
    const base = play.url.split('/Videos/')[0];
    const n = fakes.calls.length;
    for (const evil of [`/Videos/${IDS.meridian}/%252e%252e/%252e%252e/Users`, `/Videos/${IDS.meridian}/%252E%252E/%252E%252E/System/Info`, `/Videos/${IDS.meridian}/x%5c..%5c..%5cUsers`, `/Videos/${IDS.meridian}/x%3F/../../Users`]) {
      const r = await app.inject({ method: 'GET', url: `${base}${evil}` });
      expect(r.statusCode, evil).toBe(400);
    }
    expect(fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && !/^\/Videos\//i.test(c.path))).toEqual([]);
    // the real stream still works
    expect((await app.inject({ method: 'GET', url: play.url, headers: { range: 'bytes=0-9' } })).statusCode).toBe(206);
  });

  it('streamUpstreamUrl only builds URLs under the token’s item', () => {
    const id = IDS.meridian;
    expect(streamUpstreamUrl('http://jf:8096', `Videos/${id}/stream`, '?static=true', id)).toBe(`http://jf:8096/Videos/${id}/stream?static=true`);
    expect(streamUpstreamUrl('http://jf:8096', `videos/${id}/hls1/main/0.mp4`, '', id)).toBe(`http://jf:8096/videos/${id}/hls1/main/0.mp4`);
    expect(streamUpstreamUrl('http://jf:8096', `Videos/${id}/%2e%2e/%2e%2e/Users`, '', id)).toBeNull();
    expect(streamUpstreamUrl('http://jf:8096', `Videos/${id}/../../Users`, '', id)).toBeNull();
    expect(streamUpstreamUrl('http://jf:8096', `Videos/${IDS.ashfall}/stream`, '', id)).toBeNull();
    expect(streamUpstreamUrl('http://jf:8096', `Videos/${id}/a\\b`, '', id)).toBeNull();
  });
});

describe('requests act as the profile’s own Seerr user (F2)', () => {
  it('a profile Seerr doesn’t know is refused instead of requesting as the API key’s owner (the admin)', async () => {
    // a Jellyfin user made outside the app (no Seerr user): its requests would carry no X-Api-User
    // (made by the admin, then its Seerr user removed in Seerr)
    const id = (await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(admin), payload: { name: 'Outsider', pin: '9999' } })).json().id as string;
    fakes.state.seerrUsers = fakes.state.seerrUsers.filter((u) => u.jellyfinUserId !== id);
    const lr = await login(id, "9999");
    expect(lr.statusCode, lr.body).toBe(200);
    const sid = lr.json().session;
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(sid), payload: { titleId: 'tmdb-movie-900002', lane: 'best' } });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('seerr_user_missing');
    expect(fakes.calls.slice(n).filter((c) => c.server === 'seerr' && c.method === 'POST' && c.path === '/api/v1/request')).toEqual([]);
    // the watchlist too (it would land on the admin's)
    const w = await app.inject({ method: 'POST', url: '/api/mylist', headers: H(sid), payload: { titleId: 'tmdb-movie-900002', on: true } });
    expect(w.statusCode).toBe(403);
  });

  it('the invited guest’s request carries its Seerr user, so Seerr’s quota applies (second film refused)', async () => {
    const first = await app.inject({ method: 'POST', url: '/api/request', headers: H(guest), payload: { titleId: 'tmdb-movie-990006' } });
    expect(first.statusCode, first.body).toBe(200);
    const last = fakes.state.seerrRequests!.at(-1)!;
    expect(last.user).toBeGreaterThanOrEqual(100);
    const second = await app.inject({ method: 'POST', url: '/api/request', headers: H(guest), payload: { titleId: 'tmdb-movie-990009' } });
    expect(second.statusCode).toBe(403);
    expect(second.json().code).toBe('request_budget');
    expect(second.json().error).not.toMatch(/Seerr|\/request/);
  });
});

describe('single-episode Get (Sonarr, server key) has the BFF’s own limits (F3)', () => {
  it('daily budget per profile, no 4K lane for guests, kids only within their ceiling', async () => {
    const get = (sid: string, ep: string, lane?: string) => app.inject({ method: 'POST', url: '/api/request', headers: H(sid), payload: { titleId: 'tmdb-tv-900101', episodeId: `tmdbep-900101-2-${ep}`, ...(lane ? { lane } : {}) } });
    expect((await get(guest, '1')).statusCode).toBe(200);
    expect((await get(guest, '2')).statusCode).toBe(200);
    const third = await get(guest, '3');
    expect(third.statusCode).toBe(429);
    expect(third.json().code).toBe('request_budget');
    const best = await get(guest, '4', 'best');
    expect(best.statusCode).toBe(403);
    const kid = await get(kids, '5');
    expect(kid.statusCode).toBe(403);
    // the admin is not limited
    expect((await get(admin, '6')).statusCode).toBe(200);
    expect((await get(admin, '7')).statusCode).toBe(200);
    expect((await get(admin, '8')).statusCode).toBe(200);
    expect(sonarrCalls.filter((c) => c.method === 'POST' && c.path === '/sonarr/api/v3/command')).toHaveLength(5);
  });
});

describe('kids profiles are checked by the BFF, not only by Jellyfin’s parental rating (F4)', () => {
  it('play / trailer play / handoff of a PG-13 film and a TV-MA show are refused; a PG film plays', async () => {
    for (const [url, body] of [
      ['/api/play/tmdb-movie-900001', {}],
      [`/api/play/jf-${IDS.meridian}`, {}],
      [`/api/play/jf-${IDS.lowtide}`, { episodeId: `jfep-${IDS.ep1}` }],
      ['/api/play/tmdb-movie-900001', { extra: 'trailer' }],
    ] as const) {
      const r = await app.inject({ method: 'POST', url, headers: H(kids), payload: { caps: { h264: true, aac: true }, ...body } });
      expect(r.statusCode, `${url} ${r.body}`).toBe(403);
    }
    const ok = await app.inject({ method: 'POST', url: `/api/play/tmdb-movie-${HARBOR_TMDB}`, headers: H(kids), payload: { caps: { h264: true, aac: true } } });
    expect(ok.statusCode, ok.body).toBe(200);
    const hand = await app.inject({ method: 'POST', url: '/api/remote/sess-tv/handoff', headers: H(kids), payload: { titleId: 'tmdb-movie-900001' } });
    expect(hand.statusCode).toBe(403);
  });

  it('the typeahead index and requests follow the ceiling too', async () => {
    const idx = (await app.inject({ method: 'GET', url: '/api/index', headers: H(kids) })).json() as { id: string }[];
    expect(idx.map((e) => e.id)).not.toContain(`jf-${IDS.meridian}`);
    expect(idx.map((e) => e.id)).not.toContain(`jf-${IDS.lowtide}`);
    const req = await app.inject({ method: 'POST', url: '/api/request', headers: H(kids), payload: { titleId: 'tmdb-movie-990004' } });
    expect(req.statusCode).toBe(403);
  });

  it('kids can’t cancel DVR recordings either', async () => {
    const r = await app.inject({ method: 'DELETE', url: '/api/live/timer/t-1', headers: H(kids) });
    expect(r.statusCode).toBe(403);
  });

  it('making a profile a kids profile signs its sessions out (they carried the adult profile)', async () => {
    const id = (await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(admin), payload: { name: 'Teen', pin: '2468' } })).json().id;
    const teen = (await login(id, '2468')).json().session;
    expect((await app.inject({ method: 'GET', url: '/api/throughput', headers: H(teen) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${id}`, headers: H(admin), payload: { kidsMax: 'PG' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/throughput', headers: H(teen) })).statusCode).toBe(401);
  });
});

describe('password brute force (F5)', () => {
  it('parallel wrong PINs from many addresses reach Jellyfin at most 5 times before the lockout', async () => {
    const n = fakes.calls.length;
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => login(IDS.edison, String(1000 + i), `192.168.1.${100 + i}`)));
    const tried = fakes.calls.slice(n).filter((c) => c.server === 'jellyfin' && c.path === '/Users/AuthenticateByName').length;
    expect(tried).toBeLessThanOrEqual(5);
    expect(rs.filter((r) => r.statusCode === 429).length).toBeGreaterThanOrEqual(15);
    // and now the profile is locked, even for the right PIN
    expect((await login(IDS.edison, '1234', '192.168.1.200')).statusCode).toBe(429);
  });
});

describe('Cloudflare Access (F6)', () => {
  const tunnel = { 'cf-ray': '8c0ffee-PHX', 'cf-connecting-ip': '203.0.113.9' };
  it('a client-supplied email header is not enough: the signed assertion is verified', async () => {
    const spoof = await app.inject({ method: 'GET', url: '/api/profiles', headers: { ...tunnel, 'cf-access-authenticated-user-email': 'me@example.com' } });
    expect(spoof.statusCode).toBe(403);
    const forged = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const bad = await app.inject({ method: 'GET', url: '/api/profiles', headers: { ...tunnel, 'cf-access-jwt-assertion': accessJwt(forged, {}) } });
    expect(bad.statusCode).toBe(403);
    const wrongAud = await app.inject({ method: 'GET', url: '/api/profiles', headers: { ...tunnel, 'cf-access-jwt-assertion': accessJwt(access.privateKey, { aud: ['other-app'] }) } });
    expect(wrongAud.statusCode).toBe(403);
    const expired = await app.inject({ method: 'GET', url: '/api/profiles', headers: { ...tunnel, 'cf-access-jwt-assertion': accessJwt(access.privateKey, { exp: Math.floor(Date.now() / 1000) - 3600 }) } });
    expect(expired.statusCode).toBe(403);
    const good = await app.inject({ method: 'GET', url: '/api/profiles', headers: { ...tunnel, 'cf-access-jwt-assertion': accessJwt(access.privateKey, {}) } });
    expect(good.statusCode).toBe(200);
  });
});

describe('browser-level defences (F7–F9)', () => {
  it('DNS rebinding: an unknown Host name gets no API answers (IP literals and PUBLIC_URL do)', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/profiles', headers: { host: 'rebind.attacker.example' } })).statusCode).toBe(421);
    expect((await app.inject({ method: 'POST', url: '/api/login', headers: { host: 'rebind.attacker.example' }, payload: { profileId: IDS.kids } })).statusCode).toBe(421);
    expect((await app.inject({ method: 'GET', url: '/api/profiles', headers: { host: '192.168.1.20:8473' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/profiles', headers: { host: 'media.evsiu.com' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/profiles', headers: { host: 'nas.tail1234.ts.net' } })).statusCode).toBe(200);
  });

  it('a cross-site write is refused (foreign Origin / Sec-Fetch-Site), a same-origin one is not', async () => {
    const evil = await app.inject({ method: 'POST', url: '/api/login', headers: { origin: 'https://evil.example', host: 'media.evsiu.com' }, payload: { profileId: IDS.kids } });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().code).toBe('cross_site');
    const fetchMeta = await app.inject({ method: 'POST', url: `/api/invite/AAAA-BBBB-CCCC/redeem`, headers: { 'sec-fetch-site': 'cross-site' }, payload: { name: 'x' } });
    expect(fetchMeta.statusCode).toBe(403);
    const same = await app.inject({ method: 'POST', url: '/api/login', headers: { origin: 'https://media.evsiu.com', host: 'media.evsiu.com' }, payload: { profileId: IDS.kids } });
    expect(same.statusCode).toBe(200);
  });

  it('the app shell carries CSP + frame-ancestors; API answers nosniff and no referrer', async () => {
    const page = await app.inject({ method: 'GET', url: '/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(page.headers['content-security-policy']).toMatch(/object-src 'none'/);
    expect(page.headers['x-frame-options']).toBe('DENY');
    const api = await app.inject({ method: 'GET', url: '/api/profiles' });
    expect(api.headers['x-content-type-options']).toBe('nosniff');
    expect(api.headers['referrer-policy']).toBe('no-referrer');
    expect(api.headers['strict-transport-security']).toBeUndefined();
    const https = await app.inject({ method: 'GET', url: '/api/profiles', headers: { 'x-forwarded-proto': 'https' } });
    expect(https.headers['strict-transport-security']).toMatch(/max-age=/);
  });

  it('request logs never carry play tokens, invite codes, SSE tokens or session headers', () => {
    expect(redactUrl('/api/stream/AbCdEf123_-x/Videos/1/stream?static=true')).toBe('/api/stream/[token]/Videos/1/stream?static=true');
    expect(redactUrl('/api/invite/ABCD-EFGH-JKLM/redeem')).toBe('/api/invite/[code]/redeem');
    expect(redactUrl('/invite/ABCD-EFGH-JKLM')).toBe('/invite/[code]');
    expect(redactUrl('/api/together/events?t=secret')).toBe('/api/together/events?t=[redacted]');
    const o = loggerOptions('info');
    expect(o.serializers.req({ method: 'GET', url: '/api/stream/tok123/Videos/x/stream' }).url).toBe('/api/stream/[token]/Videos/x/stream');
    expect(o.redact.paths).toContain('req.headers["x-evsiu-session"]');
  });
});

describe('screens at once (F10)', () => {
  it('a player that never sends progress reports still counts as a screen while it streams', async () => {
    const real = Date.now.bind(Date);
    let offset = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + offset);
    try {
      const a = await app.inject({ method: 'POST', url: `/api/play/tmdb-movie-${HARBOR_TMDB}`, headers: H(guest), payload: { caps: { h264: true, aac: true } } });
      expect(a.statusCode, a.body).toBe(200);
      offset = 80_000;
      expect((await app.inject({ method: 'GET', url: (a.json() as PlaybackSession).url, headers: { range: 'bytes=0-9' } })).statusCode).toBe(206);
      offset = 120_000;
      const b = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(guest), payload: { caps: { h264: true, aac: true } } });
      expect(b.statusCode).toBe(429);
      expect(b.json().code).toBe('stream_limit');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('remote control, Watch Together, DVR (F11–F12)', () => {
  it('remote commands only reach sessions Jellyfin lists for this profile', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/remote/someone-elses-session/command', headers: H(guest), payload: { command: 'Pause' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/remote/sess-tv/command', headers: H(admin), payload: { command: 'Pause' } })).statusCode).toBe(200);
  });

  it('an invited guest neither sees nor joins the household’s Watch Together group', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/together', headers: H(guest) })).json()).toEqual([]);
    expect((await app.inject({ method: 'POST', url: '/api/together/g1/join', headers: H(guest) })).statusCode).toBe(404);
    // the household still does
    expect((await app.inject({ method: 'GET', url: '/api/together', headers: H(kids) })).json()).toHaveLength(1);
  });
});

describe('profile creation, errors (F13–F14)', () => {
  it('a Jellyfin user whose limits could not be written is removed, and the invite keeps its use', async () => {
    const inv = (await app.inject({ method: 'POST', url: '/api/admin/invites', headers: H(admin), payload: { hours: 1, maxUses: 1, kidsMax: 'PG' } })).json();
    const orig = catalog.jf.updatePolicy.bind(catalog.jf);
    catalog.jf.updatePolicy = async () => {
      throw new Error('Jellyfin 500');
    };
    try {
      const r = await app.inject({ method: 'POST', url: `/api/invite/${inv.code}/redeem`, payload: { name: 'Halfmade', pin: '1357' } });
      expect(r.statusCode).toBe(502);
    } finally {
      catalog.jf.updatePolicy = orig;
    }
    expect(fakes.state.users.some((u) => u.Name === 'Halfmade')).toBe(false);
    const info = (await app.inject({ method: 'GET', url: `/api/invite/${inv.code}` })).json();
    expect(info.valid).toBe(true);
  });

  it('an unexpected 5xx is logged, not echoed to the browser', async () => {
    const orig = catalog.jf.listUsers.bind(catalog.jf);
    catalog.jf.listUsers = async () => {
      throw new TypeError('Cannot read properties of undefined (reading \'AccessToken\') at http://jellyfin:8096/Users?api_key=SECRET');
    };
    try {
      const r = await app.inject({ method: 'GET', url: '/api/profiles' });
      expect(r.statusCode).toBe(500);
      expect(r.body).not.toMatch(/SECRET|jellyfin:8096|AccessToken/);
    } finally {
      catalog.jf.listUsers = orig;
    }
  });

  it('a malformed sign-in body is a 400, not a 500', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/login', payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids, pin: 1234 } })).statusCode).toBe(400);
  });
});
