// Test mode's command line and remote keys (shared/testmode.ts): an admin queues them for a box in test mode, the box picks them up,
// the command's output comes back as a "shell" diagnostics report an admin reads. Never for a box not in test mode, never by a non-admin.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let admin = '';
let kid = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const BOX = 'zidoo-testbox-01';

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-shell-')), WEB_DIR: '/nonexistent' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  admin = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  kid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('box command line in test mode', () => {
  it('refused before test mode is on, and for a non-admin', async () => {
    const send = (s: string) => app.inject({ method: 'POST', url: '/api/testmode/send', headers: H(s), payload: { device: BOX, cmd: { kind: 'shell', id: 'p0', cmd: 'id' } } });
    expect((await send(admin)).statusCode).toBe(409);
    expect((await send(kid)).statusCode).toBe(403);
  });
  it('a command and a key reach the box; the output comes back as a shell report', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/testmode/arm', headers: H(admin), payload: { device: BOX, name: 'Z9X 8K', minutes: 60 } })).json().until).toBeGreaterThan(Date.now());
    const sent = await app.inject({ method: 'POST', url: '/api/testmode/send', headers: H(admin), payload: { device: BOX, cmd: { kind: 'shell', id: 'p1', cmd: 'getprop | grep adb' } } });
    expect(sent.json()).toEqual({ ok: true, id: 'p1' });
    expect((await app.inject({ method: 'POST', url: '/api/testmode/send', headers: H(admin), payload: { device: BOX, cmd: { kind: 'key', key: 'home' } } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/testmode/send', headers: H(admin), payload: { device: BOX, cmd: { kind: 'key', key: 'down' } } })).statusCode).toBe(200);
    const next = (await app.inject({ method: 'GET', url: `/api/testmode/next?device=${BOX}`, headers: H(admin) })).json();
    expect(next.cmd).toEqual({ kind: 'shell', id: 'p1', cmd: 'getprop | grep adb' });
    expect((await app.inject({ method: 'GET', url: `/api/testmode/next?device=${BOX}`, headers: H(admin) })).json().cmd).toEqual({ kind: 'key', key: 'down' });
    // the box answers
    const out = { id: 'p1', cmd: 'getprop | grep adb', exit: 0, ms: 40, timedOut: false, out: '[init.svc.adbd]: [stopped]' };
    expect((await app.inject({ method: 'POST', url: '/api/diag', headers: H(admin), payload: { device: 'a1b2c3d4e5f60718', app: 'com.evsiu.cinema.tv', version: '1', kind: 'shell', body: out } })).statusCode).toBe(200);
    const read = (await app.inject({ method: 'GET', url: '/api/diag?kind=shell', headers: H(admin) })).json();
    expect(read.reports[0].body).toEqual(out);
    expect((await app.inject({ method: 'GET', url: '/api/diag?kind=shell', headers: H(kid) })).statusCode).toBe(403);
  });
});
