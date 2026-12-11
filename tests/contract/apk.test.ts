// Round 8 (8C) · Android TV / Fire TV install links through the real BFF (server/src/app.ts registers
// clients/server/apk-routes.ts): /get/firetv → 302 → the newest APK; never through the Cloudflare tunnel.
// (Also covers what clients/server/apk-routes.check.ts asserts, now inside `npm test`.)
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerApkRoutes } from '../../clients/server/apk-routes';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';

process.env.NODE_ENV = 'test';
let app: FastifyInstance;
const dir = mkdtempSync(join(tmpdir(), 'c8-apk-'));

beforeAll(async () => {
  writeFileSync(join(dir, 'evsiu-cinema-0.1.0.apk'), Buffer.alloc(1000, 1));
  writeFileSync(join(dir, 'evsiu-cinema-0.2.0.apk'), Buffer.alloc(2000, 2));
  writeFileSync(join(dir, 'notes.txt'), 'x');
  utimesSync(join(dir, 'evsiu-cinema-0.1.0.apk'), new Date(1000), new Date(1000));
  process.env.ANDROID_APK_DIR = dir;
  // MODE=mock: the same buildApp the container runs, without upstreams
  ({ app } = await buildApp(loadConfig({ MODE: 'mock', WEB_DIR: '/nonexistent', CACHE_DIR: mkdtempSync(join(tmpdir(), 'c8-apk-cache-')) })));
  await app.ready();
});
afterAll(async () => {
  delete process.env.ANDROID_APK_DIR;
  await app?.close();
});

describe('/get/* through buildApp', () => {
  it('/get/firetv, /get/android and /get/googletv → 302 → the newest APK, served as an Android package', async () => {
    let r = await app.inject({ url: '/get/firetv' });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/get/evsiu-cinema-0.2.0.apk');
    expect(r.headers['cache-control']).toBe('no-store');
    r = await app.inject({ url: '/get/android' });
    expect(r.headers.location).toBe('/get/evsiu-cinema-0.2.0.apk');
    r = await app.inject({ url: '/get/googletv' });
    expect(r.headers.location).toBe('/get/evsiu-cinema-0.2.0.apk');
    r = await app.inject({ url: '/get/evsiu-cinema-0.2.0.apk' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(r.headers['content-disposition']).toContain('evsiu-cinema-0.2.0.apk');
    expect(r.rawPayload.length).toBe(2000);
  });

  it('only the current APK, whatever is asked for (no other files, no traversal)', async () => {
    for (const u of ['/get/notes.txt', '/get/evsiu-cinema-0.1.0.apk', '/get/..%2F..%2Fetc%2Fpasswd']) {
      const r = await app.inject({ url: u });
      expect(r.statusCode).toBe(302);
      expect(r.headers.location).toBe('/get/evsiu-cinema-0.2.0.apk');
    }
  });

  it('refused through the Cloudflare tunnel', async () => {
    expect((await app.inject({ url: '/get/firetv', headers: { 'cf-ray': 'abc' } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/get/evsiu-cinema-0.2.0.apk', headers: { 'cf-connecting-ip': '1.2.3.4' } })).statusCode).toBe(403);
  });

  it('a new CI build dropped into the folder is picked up without a restart', async () => {
    writeFileSync(join(dir, 'evsiu-cinema-0.3.0.apk'), Buffer.alloc(10, 3));
    utimesSync(join(dir, 'evsiu-cinema-0.3.0.apk'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    expect((await app.inject({ url: '/get/firetv' })).headers.location).toBe('/get/evsiu-cinema-0.3.0.apk');
  });
});

describe('apk-routes without a folder / with a URL', () => {
  it('404 explains the env vars; ANDROID_APK_URL redirects', async () => {
    const empty = Fastify();
    registerApkRoutes(empty, {});
    const r = await empty.inject({ url: '/get/firetv' });
    expect(r.statusCode).toBe(404);
    expect(r.body).toMatch(/ANDROID_APK_PATH/);
    const remote = Fastify();
    registerApkRoutes(remote, { apkUrl: 'https://example.invalid/evsiu.apk' });
    expect((await remote.inject({ url: '/get/firetv' })).headers.location).toBe('https://example.invalid/evsiu.apk');
  });
});
