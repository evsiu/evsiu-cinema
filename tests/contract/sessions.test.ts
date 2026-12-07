// Round 10 (P0): sessions survive a BFF restart. A new buildApp on the same STATE_DIR / CACHE_DIR still knows every
// session and play token; a revoked session (logout, profile delete, password change) stays revoked; the stored
// Jellyfin token is sealed (never readable in the DB file).
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { SESSION_HEADER } from '../../shared/api';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
const dir = mkdtempSync(join(tmpdir(), 'evsiu-sess-'));
const boot = async (extra: Record<string, string> = {}) => {
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: '/nonexistent', ...extra,
  });
  ({ app } = await buildApp(cfg));
  await app.ready();
};
const restart = async (extra: Record<string, string> = {}) => {
  await app.close();
  await boot(extra);
};

beforeAll(async () => {
  fakes = await startFakes();
  await boot();
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

const login = async (profileId: string, pin?: string): Promise<string> => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } });
  expect(r.statusCode).toBe(200);
  return r.json().session as string;
};
const H = (sid: string) => ({ [SESSION_HEADER]: sid });
const probe = (sid: string) => app.inject({ method: 'GET', url: '/api/throughput', headers: H(sid) });
const dbText = () => readdirSync(dir).filter((f) => /\.db/.test(f)).map((f) => readFileSync(join(dir, f)).toString('latin1')).join('');

describe('sessions survive a restart', () => {
  let edison = '';
  let kids = '';
  let play: PlaybackSession;

  it('signs in, plays, then a new BFF on the same state dir still knows the session and the stream link', async () => {
    edison = await login(IDS.edison, '1234');
    kids = await login(IDS.kids);
    expect((await probe(edison)).statusCode).toBe(200);
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(edison), payload: { caps: { h264: true, aac: true, vp9: true, opus: true } } });
    expect(r.statusCode).toBe(200);
    play = r.json();
    expect((await app.inject({ method: 'GET', url: play.url, headers: { range: 'bytes=0-99' } })).statusCode).toBe(206);

    await restart();
    expect((await probe(edison)).statusCode).toBe(200);
    expect((await probe(kids)).statusCode).toBe(200);
    // the profile is the same one, and the Jellyfin token still works upstream (Home is built with it)
    const home = await app.inject({ method: 'GET', url: '/api/home', headers: H(edison) });
    expect(home.statusCode).toBe(200);
    // the play token from before the restart keeps streaming with the user's token in the header
    const n = fakes.calls.length;
    const s = await app.inject({ method: 'GET', url: play.url, headers: { range: 'bytes=0-99' } });
    expect(s.statusCode).toBe(206);
    const up = fakes.calls.slice(n).find((c) => c.server === 'jellyfin' && c.path === `/Videos/${IDS.meridian}/stream`);
    expect(up?.headers.authorization).toContain('Token="user-token-edison"');
  });

  it('the stored Jellyfin token is encrypted, and neither session ids nor play tokens are stored in the clear', () => {
    const db = dbText();
    expect(db).toContain('Edison'); // the profile row is there…
    expect(db).not.toContain('user-token-edison'); // …its Jellyfin token is not readable
    expect(db).not.toContain('user-token-kids');
    expect(db).not.toContain(edison);
    expect(db).not.toContain(play.url.split('/')[3]);
  });

  it('a logged-out session stays revoked across a restart, with its stream links', async () => {
    // (an adult profile: since the security review a kids profile can't play this PG-13 film any more)
    const out = await login(IDS.edison, '1234');
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(out), payload: { caps: { h264: true, aac: true } } });
    expect(r.statusCode).toBe(200);
    const url = (r.json() as PlaybackSession).url;
    await app.inject({ method: 'POST', url: '/api/logout', headers: H(out) });
    const gone = await probe(out);
    expect(gone.statusCode).toBe(401);
    expect(gone.json().code).toBe('session_ended');
    await restart();
    expect((await probe(out)).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-99' } })).statusCode).toBe(401);
    expect((await probe(kids)).statusCode).toBe(200);
  });

  it('a password change signs the profile out on every other device (the admin keeps theirs), across a restart', async () => {
    const before = await login(IDS.kids);
    const r = await app.inject({ method: 'PATCH', url: `/api/admin/profiles/${IDS.kids}`, headers: H(edison), payload: { pin: '5678' } });
    expect(r.statusCode).toBe(200);
    expect((await probe(before)).statusCode).toBe(401);
    expect((await probe(kids)).statusCode).toBe(401);
    expect((await probe(edison)).statusCode).toBe(200);
    await restart();
    expect((await probe(before)).statusCode).toBe(401);
    expect((await probe(edison)).statusCode).toBe(200);
  });

  it('deleting a profile revokes its sessions', async () => {
    const c = await app.inject({ method: 'POST', url: '/api/admin/profiles', headers: H(edison), payload: { name: 'Visitor' } });
    expect(c.statusCode).toBe(201);
    const id = c.json().id as string;
    const v = await login(id);
    expect((await probe(v)).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/profiles/${id}`, headers: H(edison) })).statusCode).toBe(200);
    expect((await probe(v)).statusCode).toBe(401);
    await restart();
    expect((await probe(v)).statusCode).toBe(401);
  });

  it('idle expiry still applies to stored sessions (SESSION_IDLE_DAYS)', async () => {
    await restart({ SESSION_IDLE_DAYS: String(1 / 86_400_000) }); // 1 ms
    await new Promise((r) => setTimeout(r, 5));
    const r = await probe(edison);
    expect(r.statusCode).toBe(401);
    expect(r.json().code).toBe('session_ended');
    await restart();
    expect((await probe(edison)).statusCode).toBe(401); // deleted, not just refused
  });

  it('a different install secret cannot open stored sessions', async () => {
    const s = await login(IDS.edison, '1234');
    // a reinstall with a fresh install secret (CACHE_DIR/.url-secret)
    writeFileSync(join(dir, '.url-secret'), randomBytes(32));
    await restart();
    expect((await probe(s)).statusCode).toBe(401);
  });
});
