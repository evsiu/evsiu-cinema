// The guest entrance (server/src/security/guest.ts, 9 Dec 2026): people outside the household reach the BFF on its own
// port. There they see only the invited profiles their browser redeemed, never the household's; household sessions and
// admin calls are refused; a signed watch-party link lets them join the host's Watch Together group.
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GUEST_HEADER, SESSION_HEADER } from '../../shared/api';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { PartyTickets, safePlayPath } from '../../server/src/security/guest';
import { loadSecret } from '../../server/src/security/security';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let base = '';
let admin = '';
let kids = '';
let guestId = '';
let deviceKey = '';
let guest = '';
let cacheDir = '';
const webDir = mkdtempSync(join(tmpdir(), 'evsiu-guest-web-'));

/** a request through the guest entrance (a real socket on the guest port) */
const g = async (path: string, init: { method?: string; body?: unknown; sid?: string; key?: string | null } = {}) => {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.sid) headers[SESSION_HEADER] = init.sid;
  const key = init.key === undefined ? deviceKey : init.key;
  if (key) headers[GUEST_HEADER] = key;
  const r = await fetch(base + path, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await r.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: r.status, json };
};
const H = (sid: string) => ({ [SESSION_HEADER]: sid });

beforeAll(async () => {
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>evsiu</title><div id="root"></div>');
  fakes = await startFakes();
  const dir = (cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-guest-')));
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: webDir, TRUSTED_PROXIES: '127.0.0.0/8', LAN_CIDRS: '127.0.0.0/8,192.168.1.0/24',
  });
  app = (await buildApp(cfg)).app;
  // the whole server listens on one real port and that port is declared the guest entrance; app.inject() (no socket) is the household side
  await app.listen({ port: 0, host: '127.0.0.1' });
  cfg.guestPort = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${cfg.guestPort}`;
  admin = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  kids = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
  const inv = await app.inject({ method: 'POST', url: '/api/admin/invites', headers: H(admin), payload: { hours: 24, maxUses: 1 } });
  expect(inv.statusCode, inv.body).toBe(201);
  const red = await g(`/api/invite/${inv.json().code}/redeem`, { method: 'POST', body: { name: 'Sam', pin: '4321' }, key: null });
  expect(red.status).toBe(201);
  guestId = red.json.id;
  deviceKey = red.json.deviceKey;
  expect(deviceKey).toBeTruthy();
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('guest entrance: profiles', () => {
  it('lists only the invited profile this device redeemed; without the key, nothing', async () => {
    expect((await g('/api/profiles', { key: null })).json).toEqual([]);
    const list = (await g('/api/profiles')).json as { id: string }[];
    expect(list.map((p) => p.id)).toEqual([guestId]);
    // a forged key lists nothing
    expect((await g('/api/profiles', { key: `${deviceKey.split('.')[0]}.AAAA` })).json).toEqual([]);
    // the household side is unchanged
    expect((await app.inject({ method: 'GET', url: '/api/profiles' })).json().length).toBeGreaterThan(2);
  });

  it('refuses to sign in to a household profile, the admin included', async () => {
    expect((await g('/api/login', { method: 'POST', body: { profileId: IDS.edison, pin: '1234' } })).status).toBe(404);
    expect((await g('/api/login', { method: 'POST', body: { profileId: IDS.kids } })).status).toBe(404);
    // the guest's own profile, but from a browser that never redeemed it
    expect((await g('/api/login', { method: 'POST', body: { profileId: guestId, pin: '4321' }, key: null })).status).toBe(404);
    const ok = await g('/api/login', { method: 'POST', body: { profileId: guestId, pin: '4321' } });
    expect(ok.status).toBe(200);
    guest = ok.json.session;
  });

  it('a household session is refused through the guest entrance, and so are admin calls', async () => {
    const r = await g('/api/together', { sid: admin });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('guest_only');
    expect((await g('/api/admin/invites', { sid: admin })).status).toBe(403);
    expect((await g('/api/2fa', { sid: guest })).status).toBe(403);
    expect((await g('/api/together', { sid: guest })).status).toBe(200);
  });

  it('closes the server-to-server doors: webhooks (NZBs), IPTV, Alexa, app downloads; health says only "up"', async () => {
    for (const p of ['/api/hooks/arr', '/api/hooks/nzb/x.nzb', '/iptv/playlist.m3u?k=x', '/alexa/link', '/api/alexa/status', '/get/firetv', '/api/v3/release/push', '/api/ledger/import'])
      expect((await g(p, { sid: guest })).status, p).toBe(403);
    expect((await g('/healthz')).json).toEqual({ ok: true });
    // the household side still sees the full health report
    expect(Object.keys((await app.inject({ method: 'GET', url: '/healthz' })).json()).length).toBeGreaterThan(2);
  });
});

describe('guest entrance: watch-party link', () => {
  it('a member hands out a link; a guest who opens it may join that group, and only that one', async () => {
    // without a link the guest's circle keeps it out (security review F15)
    expect((await g('/api/together/g1/join', { method: 'POST', sid: guest })).status).toBe(404);
    // only a member makes links
    expect((await app.inject({ method: 'POST', url: '/api/together/link', headers: H(kids), payload: { groupId: 'g1', path: '/play/tmdb-movie-900001' } })).statusCode).toBe(404);
    const link = await app.inject({ method: 'POST', url: '/api/together/link', headers: H(admin), payload: { groupId: 'g1', path: '/play/tmdb-movie-900001?episode=e1&restart=1' } });
    expect(link.statusCode, link.body).toBe(200);
    const ticket = String(link.json().url).split('/party/')[1];
    expect(ticket).toBeTruthy();
    // a tampered ticket is refused (always a different last character: a fixed ending is the real one now and then)
    expect((await g('/api/together/party', { method: 'POST', sid: guest, body: { ticket: ticket.slice(0, -1) + (ticket.endsWith('x') ? 'y' : 'x') } })).status).toBe(410);
    const open = await g('/api/together/party', { method: 'POST', sid: guest, body: { ticket } });
    expect(open.status).toBe(200);
    expect(open.json).toEqual({ groupId: 'g1', path: '/play/tmdb-movie-900001?episode=e1' });
    expect((await g('/api/together/g1/join', { method: 'POST', sid: guest })).status).toBe(200);
    // the link names one group: another stays closed
    expect((await g('/api/together/g9/join', { method: 'POST', sid: guest })).status).toBe(404);
  });

  it('a link to a party that has ended says so', async () => {
    const ended = new PartyTickets(loadSecret(cacheDir)).issue('g-gone', '/play/tmdb-movie-900001');
    const r = await g('/api/together/party', { method: 'POST', sid: guest, body: { ticket: ended } });
    expect(r.status).toBe(410);
    expect(r.json.error).toMatch(/ended/);
    // with the film's own page, for "Watch on my own"
    expect(r.json).toMatchObject({ code: 'party_ended', play: '/play/tmdb-movie-900001' });
  });

  it('a link only opens play pages, and expires', () => {
    expect(safePlayPath('https://evil.example/x')).toBeNull();
    expect(safePlayPath('//evil.example/play/x')).toBeNull();
    expect(safePlayPath('/settings')).toBeNull();
    expect(safePlayPath('/play/x?party=g1&flow=1&channel=1')).toBe('/play/x?channel=1');
    let now = 1_000;
    const t = new PartyTickets(Buffer.from('k'), () => now);
    const tok = t.issue('g1', '/play/x', 60_000);
    expect(t.open(tok)?.g).toBe('g1');
    now += 61_000;
    expect(t.open(tok)).toBeNull();
  });
});

describe('guest entrance: the second port', () => {
  it('connections on the guest port reach the same routes and are told apart by their local port', async () => {
    const { default: Fastify } = await import('fastify');
    const { isGuest, listenGuestPort } = await import('../../server/src/security/guest');
    const a = Fastify();
    let guestPort = 0;
    a.get('/who', async (req) => ({ guest: isGuest(req.raw, guestPort) }));
    await a.listen({ port: 0, host: '127.0.0.1' });
    const srv = await listenGuestPort(a.server, 0, '127.0.0.1');
    guestPort = (srv.address() as AddressInfo).port;
    try {
      expect(await (await fetch(`http://127.0.0.1:${(a.server.address() as AddressInfo).port}/who`)).json()).toEqual({ guest: false });
      expect(await (await fetch(`http://127.0.0.1:${guestPort}/who`)).json()).toEqual({ guest: true });
    } finally {
      srv.close();
      await a.close();
    }
  });
});
