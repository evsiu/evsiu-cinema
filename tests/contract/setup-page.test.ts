// Settings > Setup (server/src/routes/setup.ts): admin only, values are write-only (never echoed, never logged in the
// audit detail, sealed on disk), tests answer in plain words, link-local addresses are refused, updates switch.
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { SETUP_API, updateAvailable } from '../../server/src/routes/setup';
import { SetupStore } from '../../server/src/setup/store';
import { cleanValue, hint, SETUP_FIELDS } from '../../shared/setup-fields';
import { blockedAddress } from '../../server/src/setup/tests';
import { loadSecret } from '../../server/src/security/security';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let admin = '';
let kids = '';
let dir = '';
let jf: Server;
let jfUrl = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;
const SECRET = 'abcdef0123456789abcdef0123456789';

beforeAll(async () => {
  fakes = await startFakes();
  const base = process.env.TMPDIR || tmpdir();
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'evsiu-setup-'));
  // a tiny Jellyfin: /System/Info answers 200 only for the right token
  jf = createServer((req, res) => {
    if (req.url === '/System/Info') res.writeHead(req.headers.authorization === `MediaBrowser Token="${SECRET}"` ? 200 : 401).end('{"Version":"12.2.0"}');
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => jf.listen(0, '127.0.0.1', r));
  jfUrl = `http://127.0.0.1:${(jf.address() as { port: number }).port}`;
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: dir, WEB_DIR: '/nonexistent', HEADSTORE: 'off' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  admin = await login(J.IDS.edison, '1234');
  kids = await login(J.IDS.kids);
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
  jf?.close();
});

describe('Setup page: who may use it', () => {
  it('Kids get 403, no session 401, on every route', async () => {
    const routes: [string, string, object?][] = [
      ['GET', SETUP_API.setup],
      ['PUT', SETUP_API.setup, { values: { TMDB_READ_TOKEN: 'x' } }],
      ['POST', SETUP_API.test, { group: 'jellyfin' }],
      ['POST', SETUP_API.restart, {}],
      ['PUT', SETUP_API.updates, { auto: false }],
      ['POST', SETUP_API.updateNow, {}],
      ['PUT', SETUP_API.githubKey, { key: '' }],
      ['GET', SETUP_API.health],
    ];
    for (const [method, url, payload] of routes) {
      expect((await app.inject({ method: method as 'GET', url, headers: H(kids), payload })).statusCode, `${method} ${url} kids`).toBe(403);
      expect((await app.inject({ method: method as 'GET', url, payload })).statusCode, `${method} ${url} anon`).toBe(401);
    }
  });
});

describe('Setup page: values are write-only', () => {
  it('saves a key, shows only "set" and the last 4, never the value', async () => {
    const put = await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { TMDB_READ_TOKEN: SECRET, PROWLARR_URL: 'http://prowlarr:9696/' } } });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain(SECRET);
    const get = await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) });
    expect(get.headers['cache-control']).toBe('no-store');
    expect(get.body).not.toContain(SECRET);
    const v = get.json() as { restartPending: boolean; groups: { id: string; fields: { env: string; set: boolean; source: string | null; hint?: string }[] }[] };
    const tmdb = v.groups.find((g) => g.id === 'tmdb')!.fields[0]!;
    expect(tmdb).toMatchObject({ set: true, source: 'saved', hint: SECRET.slice(-4) });
    expect(v.groups.find((g) => g.id === 'prowlarr')!.fields[0]).toMatchObject({ set: true, hint: 'http://prowlarr:9696' });
    // a home install has no Sportarr: its row is left out (the main stack sets SPORTARR_URL and keeps it)
    if (!process.env.SPORTARR_URL) expect(v.groups.some((g) => g.id === 'sportarr')).toBe(false);
    expect(v.restartPending).toBe(true);
  });
  it('is sealed on disk and readable back with the install secret', () => {
    const raw = readFileSync(join(dir, 'setup-keys.json'), 'utf8');
    expect(raw).not.toContain(SECRET);
    const s = new SetupStore(dir, loadSecret(dir));
    expect(s.get('TMDB_READ_TOKEN')).toBe(SECRET);
    const env: NodeJS.ProcessEnv = { TMDB_READ_TOKEN: 'from-env' };
    expect(s.applyTo(env)).toContain('TMDB_READ_TOKEN');
    expect(env.TMDB_READ_TOKEN).toBe(SECRET);
  });
  it('the audit log names the fields, never the values', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/admin/audit', headers: H(admin) });
    expect(r.body).toContain('setup.save');
    expect(r.body).not.toContain(SECRET);
  });
  it('refuses unknown names, bad addresses and multi-line values; null clears', async () => {
    const put = (values: object) => app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values } });
    expect((await put({ PATH: '/bin' })).statusCode).toBe(400);
    expect((await put({ RADARR_URL: 'file:///etc/passwd' })).statusCode).toBe(400);
    expect((await put({ RADARR_URL: 'http://user:pw@radarr:7878' })).statusCode).toBe(400);
    expect((await put({ RADARR_API_KEY: 'a\nb' })).statusCode).toBe(400);
    expect((await put({ PROWLARR_URL: null })).statusCode).toBe(200);
    expect(new SetupStore(dir, loadSecret(dir)).get('PROWLARR_URL')).toBeUndefined();
    // a required service with no value of the server's own behind it can't be cleared (the app would not start)
    const cleared = await put({ JELLYFIN_API_KEY: null });
    expect(cleared.statusCode).toBe(400);
    expect(cleared.body).toContain('Jellyfin needs this');
  });
});

describe('Setup page: Test', () => {
  const test = (group: string, values?: object) => app.inject({ method: 'POST', url: SETUP_API.test, headers: H(admin), payload: { group, values } });
  it('works with the right key, says "Wrong key" otherwise, and never echoes either', async () => {
    const ok = await test('jellyfin', { JELLYFIN_URL: jfUrl, JELLYFIN_API_KEY: SECRET });
    expect(ok.json()).toEqual({ ok: true, detail: 'Connected' });
    const bad = await test('jellyfin', { JELLYFIN_URL: jfUrl, JELLYFIN_API_KEY: 'nope-nope-nope' });
    expect(bad.json()).toEqual({ ok: false, detail: 'Wrong key' });
    expect(bad.body).not.toContain('nope-nope');
  });
  it('refuses link-local / metadata addresses', async () => {
    const r = await test('radarr', { RADARR_URL: 'http://169.254.169.254', RADARR_API_KEY: 'k' });
    expect(r.json()).toEqual({ ok: false, detail: 'That address isn’t allowed' });
    expect(blockedAddress('fe80::1')).toBe(true);
    expect(blockedAddress('192.168.1.10')).toBe(false);
  });
  it('asks for what is missing', async () => {
    expect((await test('sportarr')).json()).toEqual({ ok: false, detail: 'Add the address' });
    expect((await test('remote')).statusCode).toBe(400);
  });
});

describe('Setup page: automatic updates switch', () => {
  it('writes the flag the updater reads, and reads its status', async () => {
    const upd = join(dir, 'updater');
    mkdirSync(upd, { recursive: true });
    writeFileSync(join(upd, 'status.json'), JSON.stringify({ current: 'v1.2.3', latest: 'v1.3.0', checkedAt: 5, last: { at: 4, ok: true, from: 'v1.2.2', to: 'v1.2.3', detail: '<b>x</b>' }, junk: SECRET }));
    const r = await app.inject({ method: 'PUT', url: SETUP_API.updates, headers: H(admin), payload: { auto: false } });
    expect(r.json()).toMatchObject({ auto: false, present: true, current: 'v1.2.3', latest: 'v1.3.0' });
    expect(r.body).not.toContain(SECRET);
    expect(readFileSync(join(upd, 'auto'), 'utf8').trim()).toBe('off');
  });
  it('Software update follows it with a small answer of its own, for the admin only', async () => {
    writeFileSync(join(dir, 'updater', 'update.log'), '2026-12-29 01:00 installing v1.3.0\n');
    const r = await app.inject({ method: 'GET', url: SETUP_API.updates, headers: H(admin) });
    expect(r.json()).toMatchObject({ present: true, latest: 'v1.3.0', log: ['2026-12-29 01:00 installing v1.3.0'] });
    expect((await app.inject({ method: 'GET', url: SETUP_API.updates })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: SETUP_API.updates, headers: H(kids) })).statusCode).toBe(403);
    // two screens following an update for a minute: neither is refused, and the admin's own presses still count
    const many = await Promise.all(Array.from({ length: 70 }, () => app.inject({ method: 'GET', url: SETUP_API.updates, headers: H(admin), remoteAddress: '192.168.7.7' })));
    expect(many.every((x) => x.statusCode === 200)).toBe(true);
  });
  it('Update now: leaves the request the updater picks up within a minute, even with automatic updates off', async () => {
    const r = await app.inject({ method: 'POST', url: SETUP_API.updateNow, headers: H(admin), payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ requested: true, latest: 'v1.3.0' });
    expect(existsSync(join(dir, 'updater', 'now'))).toBe(true);
    rmSync(join(dir, 'updater', 'now'));
  });
});

describe('Setup page: Usenet indexer goes into Prowlarr', () => {
  it('tests through Prowlarr, refuses a wrong key without keeping it, adds once and updates after', async () => {
    const IKEY = 'f'.repeat(32);
    const added: Array<{ method: string; body: { name?: string; fields?: Array<{ name: string; value?: unknown }> } }> = [];
    let list: unknown[] = [];
    const pr = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.headers['x-api-key'] !== 'prowlarr-key-0123456789') return void res.writeHead(401).end();
        const json = (code: number, b: unknown) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(b));
        const b = raw ? (JSON.parse(raw) as { fields?: Array<{ name: string; value?: unknown }> }) : {};
        const keyOk = b.fields?.find((f) => f.name === 'apiKey')?.value === IKEY;
        if (req.url === '/api/v1/indexer/schema') return json(200, [{ name: 'NZBgeek', protocol: 'usenet', implementation: 'Newznab', fields: [{ name: 'baseUrl', value: 'https://api.nzbgeek.info' }, { name: 'apiKey' }], presets: [] }, { name: 'SomeTracker', protocol: 'torrent', fields: [] }]);
        if (req.url === '/api/v1/appprofile') return json(200, [{ id: 1 }]);
        if (req.url === '/api/v1/indexer' && req.method === 'GET') return json(200, list);
        if (req.url === '/api/v1/indexer/test') return keyOk ? json(200, {}) : json(400, [{ errorMessage: `Unable to connect to indexer, apikey=${String(b.fields?.find((f) => f.name === 'apiKey')?.value)}` }]);
        if (req.url?.startsWith('/api/v1/indexer') && (req.method === 'POST' || req.method === 'PUT')) {
          if (!keyOk) return json(400, [{ errorMessage: 'Invalid API Key' }]);
          added.push({ method: req.method, body: b as never });
          list = [{ ...b, id: 7 }];
          return json(req.method === 'POST' ? 201 : 202, { ...b, id: 7 });
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => pr.listen(0, '127.0.0.1', r));
    const prUrl = `http://127.0.0.1:${(pr.address() as { port: number }).port}`;
    try {
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { PROWLARR_URL: prUrl, PROWLARR_API_KEY: 'prowlarr-key-0123456789' } } });
      const test = async (v: Record<string, string>) => (await app.inject({ method: 'POST', url: SETUP_API.test, headers: H(admin), payload: { group: 'indexer', values: v } })).json() as { ok: boolean; detail: string };
      const bad = await test({ USENET_INDEXER_NAME: 'nzbgeek', USENET_INDEXER_API_KEY: 'wrong-key-wrong-key-123' });
      expect(bad.ok).toBe(false);
      expect(bad.detail).toMatch(/refused the key/);
      expect(bad.detail).not.toContain('wrong-key-wrong-key-123');
      expect((await test({ USENET_INDEXER_NAME: 'DogNZB', USENET_INDEXER_API_KEY: IKEY })).detail).toMatch(/no Usenet indexer called "DogNZB"/);
      expect(await test({ USENET_INDEXER_NAME: 'NZBgeek', USENET_INDEXER_API_KEY: IKEY })).toMatchObject({ ok: true });
      expect(added).toEqual([]);
      const refused = await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { USENET_INDEXER_NAME: 'NZBgeek', USENET_INDEXER_API_KEY: 'wrong-key-wrong-key-123' } } });
      expect(refused.statusCode).toBe(400);
      const save = await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { USENET_INDEXER_NAME: 'NZBgeek', USENET_INDEXER_API_KEY: IKEY } } });
      expect(save.statusCode).toBe(200);
      expect(added.map((a) => [a.method, a.body.name])).toEqual([['POST', 'NZBgeek']]);
      // saving again (a new key) updates the same indexer instead of adding a second
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { USENET_INDEXER_API_KEY: IKEY } } });
      expect(added.map((a) => a.method)).toEqual(['POST', 'PUT']);
      const v = (await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { groups: Array<{ id: string; fields: Array<{ env: string; set: boolean }> }> };
      expect(v.groups.find((g) => g.id === 'indexer')!.fields.every((f) => f.set)).toBe(true);
    } finally {
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { PROWLARR_URL: null, PROWLARR_API_KEY: null, USENET_INDEXER_NAME: null, USENET_INDEXER_API_KEY: null } } });
      pr.close();
    }
  });
});

describe('Setup page: indexers are read from Prowlarr, and Add puts more in', () => {
  it('shows what Prowlarr has on (not the boxes on the page), adds another without keeping its key here, refuses a bad key', async () => {
    const KEY2 = 'e'.repeat(32);
    let list: Array<Record<string, unknown>> = [{ id: 1, name: 'NZBgeek', protocol: 'usenet', enable: true, fields: [{ name: 'baseUrl', value: 'https://api.nzbgeek.info' }] }, { id: 2, name: 'OldTracker', protocol: 'torrent', enable: true }, { id: 3, name: 'Usenet-Crawler', protocol: 'usenet', enable: true }, { id: 4, name: 'OffOne', protocol: 'usenet', enable: false }];
    const posted: string[] = [];
    const pr = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.headers['x-api-key'] !== 'prowlarr-key-0123456789') return void res.writeHead(401).end();
        const json = (code: number, b: unknown) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(b));
        const b = raw ? (JSON.parse(raw) as { name?: string; fields?: Array<{ name: string; value?: unknown }> }) : {};
        if (req.url === '/api/v1/indexer/schema') return json(200, [{ name: 'NZBgeek', protocol: 'usenet', fields: [{ name: 'baseUrl', value: 'https://api.nzbgeek.info' }, { name: 'apiKey' }] }, { name: 'NZBFinder', protocol: 'usenet', fields: [{ name: 'baseUrl', value: 'https://nzbfinder.ws' }, { name: 'apiKey' }] }]);
        if (req.url === '/api/v1/appprofile') return json(200, [{ id: 1 }]);
        if (req.url === '/api/v1/indexer' && req.method === 'GET') return json(200, list);
        if (req.url === '/api/v1/indexer' && req.method === 'POST') {
          if (b.fields?.find((f) => f.name === 'apiKey')?.value !== KEY2) return json(400, [{ errorMessage: `Invalid API Key ${String(b.fields?.find((f) => f.name === 'apiKey')?.value)}` }]);
          posted.push(String(b.name));
          list = [...list, { ...b, id: 9, protocol: 'usenet', enable: true }];
          return json(201, { ...b, id: 9 });
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => pr.listen(0, '127.0.0.1', r));
    const prUrl = `http://127.0.0.1:${(pr.address() as { port: number }).port}`;
    type G = { id: string; live?: { set: boolean; detail: string }; names?: string[]; fields: Array<{ env: string; set: boolean }> };
    const indexerRow = async () => ((await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { groups: G[] }).groups.find((g) => g.id === 'indexer')!;
    try {
      // no Prowlarr: nothing to say, the row stays as it was
      expect((await indexerRow()).live).toBeUndefined();
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { PROWLARR_URL: prUrl, PROWLARR_API_KEY: 'prowlarr-key-0123456789' } } });
      const row = await indexerRow();
      // Edison's server: two indexers added in Prowlarr itself, nothing typed on the page -> set up (it said "not set up")
      expect(row.fields.some((f) => f.set)).toBe(false);
      expect(row.live).toEqual({ set: true, detail: 'NZBgeek, Usenet-Crawler in Prowlarr' });
      expect(row.names).toEqual(['NZBgeek', 'Usenet-Crawler']);
      const add = (name: string, key: string) => app.inject({ method: 'POST', url: SETUP_API.addIndexer, headers: H(admin), payload: { name, key } });
      const bad = await add('NZBFinder', 'wrong-wrong-wrong-key');
      expect(bad.statusCode).toBe(400);
      expect(bad.body).toMatch(/refused the key/);
      expect(bad.body).not.toContain('wrong-wrong-wrong-key');
      expect((await add('', KEY2)).statusCode).toBe(400);
      const ok = await add('NZBFinder', KEY2);
      expect(ok.statusCode).toBe(200);
      const j = ok.json() as { ok: boolean; detail: string; view: { groups: G[] } };
      expect(j.detail).toBe('NZBFinder added to Prowlarr');
      expect(posted).toEqual(['NZBFinder']);
      // the answer already lists it (the list is read again after an Add), and the key is not kept on the page
      expect(j.view.groups.find((g) => g.id === 'indexer')!.names).toEqual(['NZBgeek', 'Usenet-Crawler', 'NZBFinder']);
      expect(ok.body).not.toContain(KEY2);
      expect((await indexerRow()).fields.some((f) => f.set)).toBe(false);
      // Kids can't add
      expect((await app.inject({ method: 'POST', url: SETUP_API.addIndexer, headers: H(kids), payload: { name: 'NZBFinder', key: KEY2 } })).statusCode).toBe(403);
      // none on in Prowlarr: said plainly
      list = [];
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { PROWLARR_API_KEY: 'prowlarr-key-0123456789' } } });
      expect((await indexerRow()).live).toEqual({ set: false, detail: 'None in Prowlarr yet' });
    } finally {
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { PROWLARR_URL: null, PROWLARR_API_KEY: null } } });
      pr.close();
    }
  });
  it('the provider row counts as set up without a port or a connection count (they have defaults)', async () => {
    const v = (await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { groups: Array<{ id: string; fields: Array<{ env: string; optional: boolean }> }> };
    const opt = v.groups.find((g) => g.id === 'usenet')!.fields.filter((f) => f.optional).map((f) => f.env);
    expect(opt).toEqual(['NNTP_PORT', 'USENET_CONNECTIONS']);
  });
});

describe('Setup page: progress of the long jobs', () => {
  it('reads the bars the updater writes, ignores a stale or broken one, and shows the provider being applied', async () => {
    const upd = join(dir, 'updater');
    mkdirSync(upd, { recursive: true });
    writeFileSync(join(upd, 'status.json'), JSON.stringify({ current: 'v1.2.3', latest: 'v1.3.0', checkedAt: 5 }));
    const view = async () => (await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { updates: { progress?: unknown }; provider?: { pending: boolean; progress?: unknown } };
    const write = (job: string, p: Record<string, unknown>) => writeFileSync(join(upd, `progress-${job}.json`), JSON.stringify(p));
    try {
      write('update', { job: 'update', step: 3, steps: 6, label: 'Building', frac: 0.42, at: Date.now() });
      expect((await view()).updates.progress).toEqual({ step: 3, steps: 6, label: 'Building', frac: 0.42 });
      write('update', { job: 'update', step: 5, steps: 6, label: 'Starting up', frac: null, at: Date.now() });
      expect((await view()).updates.progress).toEqual({ step: 5, steps: 6, label: 'Starting up' });
      // an updater that died mid-job long ago: no bar forever
      write('update', { step: 2, steps: 6, label: 'Downloading', at: Date.now() - 3_600_000 });
      expect((await view()).updates.progress).toBeUndefined();
      write('update', { step: 9, steps: 6, label: 'x', at: Date.now() });
      expect((await view()).updates.progress).toBeUndefined();
      rmSync(join(upd, 'progress-update.json'));
      // after an update, connecting the services shows on the same row
      write('finish', { step: 1, steps: 1, label: 'Connecting the services', frac: 0.5, at: Date.now() });
      expect((await view()).updates.progress).toEqual({ step: 1, steps: 1, label: 'Connecting the services', frac: 0.5 });
      rmSync(join(upd, 'progress-finish.json'));
      write('provider', { step: 2, steps: 2, label: 'Updating AltMount', at: Date.now() });
      expect((await view()).provider).toEqual({ pending: true, progress: { step: 2, steps: 2, label: 'Updating AltMount' } });
      rmSync(join(upd, 'progress-provider.json'));
      expect((await view()).provider).toBeUndefined();
    } finally {
      rmSync(join(upd, 'status.json'), { force: true });
    }
  });
});

describe('Setup page: Usenet provider reaches AltMount through the updater', () => {
  it('queues the change (mode 600, newest value wins, replaced host named), and shows where it stands', async () => {
    const upd = join(dir, 'updater');
    mkdirSync(upd, { recursive: true });
    writeFileSync(join(upd, 'status.json'), JSON.stringify({ current: 'v1.2.3', latest: 'v1.2.3', checkedAt: 5 }));
    const save = (values: Record<string, unknown>) => app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values } });
    await save({ NNTP_HOST: 'news.one.example', NNTP_PASS: 'first-pass' });
    rmSync(join(upd, 'provider.env'));
    expect((await save({ USENET_CONNECTIONS: '500' })).statusCode).toBe(400);
    await save({ NNTP_HOST: 'news.two.example', NNTP_PASS: 'second-pass', USENET_CONNECTIONS: '30' });
    await save({ NNTP_PASS: 'third-pass' });
    const f = join(upd, 'provider.env');
    expect(readFileSync(f, 'utf8').trim().split('\n').sort()).toEqual(['USENET_CONNECTIONS=30', 'USENET_HOST=news.two.example', 'USENET_PASS=third-pass', 'USENET_REPLACED_HOST=news.one.example']);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const view = async () => (await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { provider?: { pending: boolean; ok?: boolean; detail?: string } };
    expect((await view()).provider).toMatchObject({ pending: true });
    expect(JSON.stringify(await view())).not.toContain('third-pass');
    rmSync(f);
    writeFileSync(join(upd, 'provider-result.json'), JSON.stringify({ at: 1, ok: true, detail: 'AltMount uses it now' }));
    expect((await view()).provider).toEqual({ pending: false, ok: true, detail: 'AltMount uses it now' });
    // something other than the provider: nothing for the updater
    rmSync(join(upd, 'provider-result.json'));
    await save({ TMDB_READ_TOKEN: 'x'.repeat(40) });
    expect(existsSync(f)).toBe(false);
    await save({ NNTP_HOST: null, NNTP_PASS: null, USENET_CONNECTIONS: null, TMDB_READ_TOKEN: null });
    rmSync(join(upd, 'status.json'));
  });
});

describe('Setup page: away from home and steps', () => {
  it('shows the away address install.sh --tailscale left, and refuses anything else in that file', async () => {
    const upd = join(dir, 'updater');
    mkdirSync(upd, { recursive: true });
    const get = async () => (await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { away?: { url?: string; ip?: string }; groups: Array<{ id: string; steps?: string[] }> };
    expect((await get()).away).toBeUndefined();
    writeFileSync(join(upd, 'away.json'), JSON.stringify({ url: 'https://box.tail1234.ts.net', ip: '100.101.102.103', at: 1 }));
    expect((await get()).away).toEqual({ url: 'https://box.tail1234.ts.net', ip: '100.101.102.103' });
    writeFileSync(join(upd, 'away.json'), JSON.stringify({ url: 'javascript:alert(1)', ip: '10.0.0.1' }));
    expect((await get()).away).toBeUndefined();
    rmSync(join(upd, 'away.json'));
  });
  it('every service row carries short numbered steps', async () => {
    const v = (await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { groups: Array<{ id: string; steps?: string[] }> };
    for (const g of v.groups) {
      expect(g.steps?.length, g.id).toBeGreaterThan(0);
      for (const st of g.steps!) expect(st.length, g.id).toBeLessThan(200);
    }
  });
});

describe('update available', () => {
  it('only a newer release counts', () => {
    expect(updateAvailable({ auto: true, present: true, current: 'v0.18.0', latest: 'v0.18.2' })).toBe('v0.18.2');
    expect(updateAvailable({ auto: true, present: true, current: 'v0.18.2', latest: 'v0.18.2' })).toBeUndefined();
    expect(updateAvailable({ auto: true, present: true, current: 'v0.18.10', latest: 'v0.18.9' })).toBeUndefined();
    expect(updateAvailable({ auto: true, present: true, current: 'v0.9.0', latest: 'v0.10.0' })).toBe('v0.10.0');
    expect(updateAvailable({ auto: true, present: false, current: 'v0.1.0', latest: 'v0.2.0' })).toBeUndefined();
    expect(updateAvailable({ auto: true, present: true, current: undefined, latest: 'v0.2.0' })).toBeUndefined();
  });
});

describe('fields', () => {
  it('hint: addresses in full, short secrets never, long ones last 4', () => {
    expect(hint(SETUP_FIELDS.get('NNTP_PASS')!, 'short-pass')).toBeUndefined();
    expect(hint(SETUP_FIELDS.get('RADARR_API_KEY')!, SECRET)).toBe('6789');
    expect(cleanValue(SETUP_FIELDS.get('SEERR_URL')!, ' http://seerr:5055/ ')).toBe('http://seerr:5055');
  });
  it('watch-party relay: a wss address only (the same relay as the homes you watch with), KLIPY key is a secret', () => {
    const relay = SETUP_FIELDS.get('PARTY_RELAY_URL')!;
    expect(cleanValue(relay, 'wss://party-relay.example.workers.dev/')).toBe('wss://party-relay.example.workers.dev');
    expect(() => cleanValue(relay, 'https://party-relay.example.workers.dev')).toThrow(/wss:\/\//);
    expect(() => cleanValue(relay, 'wss://relay.example/?room=x')).toThrow(/nothing after/);
    expect(SETUP_FIELDS.get('KLIPY_API_KEY')!.kind).toBe('secret');
    expect(() => cleanValue(SETUP_FIELDS.get('SEERR_URL')!, 'wss://seerr')).toThrow(/http/);
  });
});
