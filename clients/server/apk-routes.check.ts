// Self-check for apk-routes.ts against a real Fastify instance (no network):  npx tsx clients/server/apk-routes.check.ts
import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { registerApkRoutes } from './apk-routes';

const dir = mkdtempSync(join(tmpdir(), 'apk-'));
writeFileSync(join(dir, 'evsiu-cinema-0.1.0.apk'), Buffer.alloc(1000, 1));
writeFileSync(join(dir, 'evsiu-cinema-0.2.0.apk'), Buffer.alloc(2000, 2));
writeFileSync(join(dir, 'notes.txt'), 'x');
utimesSync(join(dir, 'evsiu-cinema-0.1.0.apk'), new Date(1000), new Date(1000));

const app = Fastify();
registerApkRoutes(app, { apkDir: dir, blockTunnel: true });
await app.ready();

let r = await app.inject({ url: '/get/firetv' });
assert.equal(r.statusCode, 302);
assert.equal(r.headers.location, '/get/evsiu-cinema-0.2.0.apk');
r = await app.inject({ url: '/get/android' });
assert.equal(r.headers.location, '/get/evsiu-cinema-0.2.0.apk');
r = await app.inject({ url: '/get/evsiu-cinema-0.2.0.apk' });
assert.equal(r.statusCode, 200);
assert.equal(r.headers['content-type'], 'application/vnd.android.package-archive');
assert.equal(r.rawPayload.length, 2000);
r = await app.inject({ method: 'HEAD', url: '/get/evsiu-cinema-0.2.0.apk' });
assert.equal(r.statusCode, 200);
r = await app.inject({ url: '/get/notes.txt' });
assert.equal(r.statusCode, 302, 'other names redirect to the current APK, never serve another file');
r = await app.inject({ url: '/get/..%2Fetc%2Fpasswd' });
assert.equal(r.statusCode, 302);
assert.equal(r.headers.location, '/get/evsiu-cinema-0.2.0.apk');
r = await app.inject({ url: '/get/firetv', headers: { 'cf-ray': 'abc' } });
assert.equal(r.statusCode, 403, 'not through the Cloudflare tunnel');

const empty = Fastify();
registerApkRoutes(empty, {});
r = await empty.inject({ url: '/get/firetv' });
assert.equal(r.statusCode, 404);
assert.match(r.body, /ANDROID_APK_PATH/);

const remote = Fastify();
registerApkRoutes(remote, { apkUrl: 'https://example.invalid/evsiu.apk' });
r = await remote.inject({ url: '/get/firetv' });
assert.equal(r.headers.location, 'https://example.invalid/evsiu.apk');
console.log('apk-routes: 12 checks passed');
