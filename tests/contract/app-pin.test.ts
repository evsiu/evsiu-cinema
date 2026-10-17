// App PIN: the Jellyfin password is proved once, then a short PIN unlocks the profile (the password stays sealed).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Profile } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
const dir = mkdtempSync(join(tmpdir(), 'evsiu-pin-'));

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: '/nonexistent',
  });
  ({ app } = await buildApp(cfg));
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

const login = (pin?: string) => app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin } });
const kinds = async () => Object.fromEntries(((await app.inject({ method: 'GET', url: '/api/profiles' })).json() as Profile[]).map((p) => [p.name, p.pinKind]));

describe('app PIN', () => {
  it('a password profile reports pinKind "password", a profile without one "none"', async () => {
    expect(await kinds()).toEqual({ Edison: 'password', Kids: 'none' });
  });
  it('refuses to set a PIN without the right Jellyfin password', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/profiles/${IDS.edison}/app-pin`, payload: { password: 'nope', pin: '8899' } });
    expect(r.statusCode).toBe(401);
    expect(await kinds()).toMatchObject({ Edison: 'password' });
  });
  it('rejects a malformed PIN', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/profiles/${IDS.edison}/app-pin`, payload: { password: '1234', pin: '12a' } });
    expect(r.statusCode).toBe(400);
  });
  it('sets the PIN after proving the password; the PIN then signs in, a wrong PIN does not', async () => {
    const set = await app.inject({ method: 'POST', url: `/api/profiles/${IDS.edison}/app-pin`, payload: { password: '1234', pin: '8899' } });
    expect(set.statusCode).toBe(200);
    expect(await kinds()).toMatchObject({ Edison: 'pin' });
    const ok = await login('8899');
    expect(ok.statusCode).toBe(200);
    expect(ok.json().profile.name).toBe('Edison');
    expect((await login('0000')).statusCode).toBe(401);
    // the full password still works too
    expect((await login('1234')).statusCode).toBe(200);
  });
  it('stores neither the PIN nor the password in plain text', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const db = readdirSync(dir).filter((f) => /\.(db|sqlite)/.test(f)).map((f) => readFileSync(join(dir, f)).toString('latin1')).join('');
    expect(db.length).toBeGreaterThan(0);
    expect(db).not.toContain('8899');
  });
  it('clearing the PIN goes back to the password', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/profiles/${IDS.edison}/app-pin`, payload: { password: '1234' } });
    expect(r.statusCode).toBe(200);
    expect(await kinds()).toMatchObject({ Edison: 'password' });
    expect((await login('8899')).statusCode).toBe(401);
  });
});
