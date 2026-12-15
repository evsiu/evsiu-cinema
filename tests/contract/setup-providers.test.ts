// Settings > Setup "Usenet provider" (server/src/routes/setup.ts + setup/providers.ts): the providers AltMount streams
// from, and "Add another provider" straight into AltMount (evsiu AltMount build v0.4.0-evsiu.13+). Its own file: the
// Setup page tests already use most of one session's request budget.
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { SETUP_API } from '../../server/src/routes/setup';
import { cleanProviderAdd, providerSummary } from '../../server/src/setup/providers';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let admin = '';
let kids = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;

beforeAll(async () => {
  fakes = await startFakes();
  const base = process.env.TMPDIR || tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'evsiu-setup-prov-'));
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: dir, WEB_DIR: '/nonexistent', HEADSTORE: 'off' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  admin = await login(J.IDS.edison, '1234');
  kids = await login(J.IDS.kids);
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('provider helpers', () => {
  it('cleans what was typed: scheme and case off, port 563 and 10 connections by default, backup unless said otherwise', () => {
    expect(cleanProviderAdd({ host: ' nntps://News.Eweka.NL/ ', user: 'me', pass: 'x y' })).toEqual({ host: 'news.eweka.nl', port: 563, user: 'me', pass: 'x y', connections: 10, backup: true });
    expect(cleanProviderAdd({ host: 'a.b.com', port: '119', user: 'me', pass: 'p', connections: '30', backup: false })).toMatchObject({ port: 119, connections: 30, backup: false });
    for (const bad of [{ host: 'localhost', user: 'u', pass: 'p' }, { host: 'a.b.com', user: '', pass: 'p' }, { host: 'a.b.com', user: 'u', pass: '' }, { host: 'a.b.com', user: 'u', pass: 'p', port: 0 }, { host: 'a.b.com', user: 'u', pass: 'p', connections: 0 }]) expect(() => cleanProviderAdd(bad)).toThrow();
  });
  it('one short line: enabled ones only, backups marked, three at most', () => {
    const p = (host: string, backup = false, enabled = true) => ({ host, port: 563, connections: 10, enabled, backup });
    expect(providerSummary([])).toBe('None in AltMount yet');
    expect(providerSummary([p('a.com'), p('b.com', true), p('off.com', false, false)])).toBe('a.com, b.com (backup) in AltMount');
    expect(providerSummary([p('a.com'), p('b.com'), p('c.com'), p('d.com'), p('e.com')])).toBe('a.com, b.com, c.com and 2 more in AltMount');
  });
});

describe('Setup page: Usenet providers are read from AltMount, and Add another puts one in', () => {
  it('lists without credentials, tests the login in AltMount first, adds as a backup, never keeps or echoes the password; an older AltMount hides it', async () => {
    const AKEY = 'altmount-key-0123456789';
    const PASS = 'p@ss-secret-9876';
    let old = false;
    let list: Array<Record<string, unknown>> = [{ id: '1', host: 'news.newshosting.com', port: 563, max_connections: 30, enabled: true, is_backup_provider: false }, { id: '2', host: 'news-eu.newshosting.com', port: 563, max_connections: 20, enabled: false, is_backup_provider: false }];
    const created: Array<Record<string, unknown>> = [];
    const am = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const json = (code: number, b: unknown) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(b));
        if (old) return json(404, { error: 'not found' });
        if (req.headers['x-api-key'] !== AKEY) return json(401, { error: 'api key required' });
        const b = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        if (req.url === '/api/evsiu/providers' && req.method === 'GET') return json(200, { success: true, data: list });
        if (req.url === '/api/evsiu/providers/test') return json(200, { success: true, data: b.password === PASS ? { success: true, rtt_ms: 40 } : { success: false, error_message: `481 authentication failed for ${String(b.username)}` } });
        if (req.url === '/api/evsiu/providers' && req.method === 'POST') {
          created.push(b);
          list = [...list, { id: '3', host: b.host, port: b.port, max_connections: b.max_connections, enabled: true, is_backup_provider: b.is_backup_provider }];
          return json(200, { success: true, data: { id: '3' } });
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => am.listen(0, '127.0.0.1', r));
    const amUrl = `http://127.0.0.1:${(am.address() as { port: number }).port}`;
    type G = { id: string; live?: { set: boolean; detail: string }; names?: string[] };
    const row = async () => ((await app.inject({ method: 'GET', url: SETUP_API.setup, headers: H(admin) })).json() as { groups: G[] }).groups.find((g) => g.id === 'usenet')!;
    const add = (b: Record<string, unknown>, who = admin) => app.inject({ method: 'POST', url: SETUP_API.addProvider, headers: H(who), payload: b });
    try {
      // no AltMount set: the row stays as it was, Add says what is missing
      expect((await row()).names).toBeUndefined();
      expect((await add({ host: 'news.eweka.nl', user: 'me', pass: PASS })).statusCode).toBe(409);
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { ALTMOUNT_URL: amUrl, ALTMOUNT_API_KEY: AKEY } } });
      const r = await row();
      // Edison's server: Newshosting in AltMount, nothing typed on the page -> set up (it showed yellow)
      expect(r.live).toEqual({ set: true, detail: 'news.newshosting.com in AltMount' });
      expect(r.names).toEqual(['news.newshosting.com']);
      // checked here before AltMount is asked
      expect((await add({ host: 'not a host', user: 'me', pass: PASS })).statusCode).toBe(400);
      expect((await add({ host: 'news.eweka.nl', user: 'me', pass: PASS, port: 99999 })).statusCode).toBe(400);
      expect((await add({ host: 'news.eweka.nl', user: 'me', pass: PASS, connections: 500 })).statusCode).toBe(400);
      expect((await add({ host: 'news.newshosting.com', user: 'me', pass: PASS })).body).toMatch(/already in AltMount/);
      // a wrong password: AltMount's test refuses it, nothing is added, the reply has plain words and no user name/password
      const bad = await add({ host: 'news.eweka.nl', user: 'me-user', pass: 'wrong-pass-1234' });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ error: expect.stringMatching(/refused that user name or password/) });
      expect(bad.body).not.toContain('wrong-pass-1234');
      expect(bad.body).not.toContain('me-user');
      expect(created).toEqual([]);
      // Kids can't add
      expect((await add({ host: 'news.eweka.nl', user: 'me', pass: PASS }, kids)).statusCode).toBe(403);
      const ok = await add({ host: 'NNTPS://News.Eweka.NL', user: 'me', pass: PASS });
      expect(ok.statusCode).toBe(200);
      const j = ok.json() as { detail: string; view: { groups: G[] } };
      expect(j.detail).toBe('news.eweka.nl added as a backup: AltMount streams from it now');
      expect(created).toEqual([{ host: 'news.eweka.nl', port: 563, username: 'me', password: PASS, tls: true, name: 'news.eweka.nl', max_connections: 10, enabled: true, is_backup_provider: true }]);
      expect(ok.body).not.toContain(PASS);
      expect(j.view.groups.find((g) => g.id === 'usenet')!.names).toEqual(['news.newshosting.com', 'news.eweka.nl (backup)']);
      // an AltMount without the evsiu.13 routes: no list, no Add, the row goes by its typed fields as before
      old = true;
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { ALTMOUNT_API_KEY: AKEY } } });
      expect((await row()).names).toBeUndefined();
      expect((await row()).live).toBeUndefined();
      expect((await add({ host: 'news.usenetexpress.com', user: 'me', pass: PASS })).body).toMatch(/too old/);
    } finally {
      await app.inject({ method: 'PUT', url: SETUP_API.setup, headers: H(admin), payload: { values: { ALTMOUNT_URL: null, ALTMOUNT_API_KEY: null } } });
      am.close();
    }
  });
});

