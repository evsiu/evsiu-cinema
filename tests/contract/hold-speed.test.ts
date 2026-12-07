// The Hold-Select speed is a per-profile setting stored on the server (PUT/GET /api/settings): validated, default when missing.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { HOLD_DEFAULT_MS, HOLD_SPEEDS, normalizeHoldMs } from '../../shared/hold';
import { DEFAULT_SETTINGS } from '../../shared/types';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let kidSid = '';
const H = (s = sid) => ({ 'x-evsiu-session': s });
const put = (settings: unknown, s = sid) => app.inject({ method: 'PUT', url: '/api/settings', headers: H(s), payload: { settings } });
const get = async (s = sid) => (await app.inject({ method: 'GET', url: '/api/settings', headers: H(s) })).json() as { settings: Record<string, unknown> | null };

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-holdms-')), WEB_DIR: '/nonexistent',
  });
  ({ app } = (await buildApp(cfg)) as { app: FastifyInstance });
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  kidSid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('hold speed on the profile settings (real BFF)', () => {
  it('the shared default is one of the offered speeds and is in DEFAULT_SETTINGS', () => {
    expect(HOLD_SPEEDS).toContain(HOLD_DEFAULT_MS);
    expect(DEFAULT_SETTINGS.holdMs).toBe(HOLD_DEFAULT_MS);
  });

  it('migration-safe: settings saved before the field existed come back without it, and the default applies', async () => {
    expect((await put({ theme: 'night', spoilerFree: true })).statusCode).toBe(200);
    const j = await get();
    expect(j.settings).toMatchObject({ theme: 'night' });
    expect('holdMs' in (j.settings ?? {})).toBe(false);
    expect(normalizeHoldMs(j.settings?.holdMs)).toBe(HOLD_DEFAULT_MS);
  });

  it.each(HOLD_SPEEDS.map((n) => [n]))('accepts %i ms and returns it', async (ms) => {
    expect((await put({ theme: 'night', holdMs: ms })).statusCode).toBe(200);
    expect((await get()).settings?.holdMs).toBe(ms);
  });

  // (the PUT limiter allows a burst of 10 per profile: the stored value from the test above, 600, must survive every rejection)
  it.each([[500], ['450'], [null], [450.5]])('rejects %j with 400 and keeps the stored value', async (bad) => {
    const r = await put({ holdMs: bad });
    expect(r.statusCode).toBe(400);
    expect((await get()).settings?.holdMs).toBe(600);
  });

  it('is per profile: another profile does not see it', async () => {
    await put({ holdMs: 350 });
    expect((await get(kidSid)).settings?.holdMs).not.toBe(350);
    expect((await put({ holdMs: 600 }, kidSid)).statusCode).toBe(200);
    expect((await get()).settings?.holdMs).toBe(350);
  });

  it('normalizeHoldMs: anything not offered is the default', () => {
    for (const bad of [undefined, null, 0, 449, '350', NaN, {}]) expect(normalizeHoldMs(bad)).toBe(HOLD_DEFAULT_MS);
    for (const ok of HOLD_SPEEDS) expect(normalizeHoldMs(ok)).toBe(ok);
  });
});
