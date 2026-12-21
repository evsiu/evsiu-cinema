// The BFF's download endpoints: the guards (Kids profile, profile limit, duplicate on a device, somebody else's copy) and the licence lifecycle.
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerDownloads } from '../../server/src/catalog/downloads';
import { HttpError } from '../../server/src/errors';
import { StateDb } from '../../server/src/state';

const session = { title: 'Film', durationSec: 600, audioTracks: [], subtitleTracks: [], protocol: 'direct', url: '/x' };
async function make(profile: { id: string; isKids: boolean }, maxPerProfile = 30) {
  const app = Fastify();
  app.setErrorHandler((e: Error, _req, reply) => reply.code(e instanceof HttpError ? e.status : 500).send({ error: e.message, code: (e as HttpError).code }));
  const catalog = { state: new StateDb(':memory:'), play: async () => session, downloadKey: () => undefined, resumeOfKey: () => undefined, endDownloadStream: () => undefined } as never;
  let who = profile;
  registerDownloads(app, catalog, {
    session: () => ({ userId: who.id, profile: who }) as never,
    tunnelBlocked: () => false,
    limit: () => undefined,
    policy: { unstartedDays: 14, afterPlayHours: 48, maxPerProfile, hardCapDays: 30 },
  });
  await app.ready();
  return { app, as: (p: typeof profile) => void (who = p) };
}
const body = (o: object = {}) => ({ titleId: 'movie-1', deviceId: 'dev-1', quality: 'small', ...o });

describe('POST /api/downloads guards', () => {
  it('creates a licence for a regular profile (14 days, nothing on the NAS)', async () => {
    const { app } = await make({ id: 'u-edison', isKids: false });
    const r = await app.inject({ method: 'POST', url: '/api/downloads', payload: body() });
    expect(r.statusCode).toBe(200);
    expect(r.json().download.state).toBe('issued');
    expect(r.json().estimateBytes).toBeGreaterThan(0);
  });
  it('refuses a Kids profile (403, download_not_allowed)', async () => {
    const { app } = await make({ id: 'u-kids', isKids: true });
    const r = await app.inject({ method: 'POST', url: '/api/downloads', payload: body() });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('download_not_allowed');
  });
  it('refuses past the per-profile limit and a duplicate on the same device', async () => {
    const { app } = await make({ id: 'u-edison', isKids: false }, 2);
    expect((await app.inject({ method: 'POST', url: '/api/downloads', payload: body({ titleId: 'a' }) })).statusCode).toBe(200);
    const dup = await app.inject({ method: 'POST', url: '/api/downloads', payload: body({ titleId: 'a' }) });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('download_exists');
    expect((await app.inject({ method: 'POST', url: '/api/downloads', payload: body({ titleId: 'b' }) })).statusCode).toBe(200);
    const over = await app.inject({ method: 'POST', url: '/api/downloads', payload: body({ titleId: 'c' }) });
    expect(over.statusCode).toBe(409);
    expect(over.json().code).toBe('download_limit');
  });
  it('lists only my copies; somebody else’s id looks like no copy; delete revokes', async () => {
    const { app, as } = await make({ id: 'u-edison', isKids: false });
    const id = (await app.inject({ method: 'POST', url: '/api/downloads', payload: body() })).json().download.id as string;
    as({ id: 'u-other', isKids: false });
    expect((await app.inject({ method: 'GET', url: '/api/downloads' })).json().downloads).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/downloads/${id}` })).statusCode).toBe(404);
    as({ id: 'u-edison', isKids: false });
    expect((await app.inject({ method: 'POST', url: `/api/downloads/${id}/complete`, payload: { bytes: 5 } })).json().download.state).toBe('ready');
    expect((await app.inject({ method: 'DELETE', url: `/api/downloads/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/downloads' })).json().downloads[0].state).toBe('revoked');
  });
});

describe('expiry setting and carrying on a stopped download', () => {
  it('a copy keeps the window the profile chose; anything else falls back to the server policy', async () => {
    const { app } = await make({ id: 'u-edison', isKids: false });
    const a = (await app.inject({ method: 'POST', url: '/api/downloads', payload: body({ keepDays: 7, afterPlayHours: 168 }) })).json().download;
    expect(a.keepDays).toBe(7);
    expect(a.afterPlayHours).toBe(168);
    expect(a.expiresAt - a.issuedAt).toBe(7 * 86_400_000);
    const b = (await app.inject({ method: 'POST', url: '/api/downloads', payload: body({ titleId: 'movie-2', keepDays: 365 }) })).json().download;
    expect(b.keepDays).toBeUndefined();
    expect(b.expiresAt - b.issuedAt).toBe(14 * 86_400_000);
    const played = (await app.inject({ method: 'POST', url: `/api/downloads/${a.id}/played` })).json().download;
    expect(played.expiresAt).toBe(Math.min(a.expiresAt, played.firstPlayedAt + 168 * 3_600_000));
  });
  it('a stopped copy gets a fresh stream; a finished or someone else’s copy does not', async () => {
    const { app, as } = await make({ id: 'u-edison', isKids: false });
    const a = (await app.inject({ method: 'POST', url: '/api/downloads', payload: body() })).json().download;
    const r = await app.inject({ method: 'POST', url: `/api/downloads/${a.id}/session`, payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json().session.url).toBe('/x');
    await app.inject({ method: 'POST', url: `/api/downloads/${a.id}/complete`, payload: { bytes: 10 } });
    expect((await app.inject({ method: 'POST', url: `/api/downloads/${a.id}/session`, payload: {} })).statusCode).toBe(409);
    as({ id: 'u-other', isKids: false });
    expect((await app.inject({ method: 'POST', url: `/api/downloads/${a.id}/session`, payload: {} })).statusCode).toBe(404);
  });
});
