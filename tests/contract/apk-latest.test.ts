// Self-updating Android app: GET /api/app/android/latest describes the APK on the NAS (versionCode/versionName/sha256/size/url/minSdk),
// read from the APK's binary AndroidManifest.xml (clients/server/apk-meta.ts). The APK here is synthesized: a real zip holding a
// hand-assembled AXML manifest (aapt2 is not available in this environment), in both string-pool encodings.
import { createHash } from 'node:crypto';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { parseManifest, readApkMeta } from '../../clients/server/apk-meta';
import { registerApkRoutes } from '../../clients/server/apk-routes';

const u16 = (n: number) => Buffer.from([n & 0xff, (n >> 8) & 0xff]);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

function pool(strings: string[], utf8: boolean): Buffer {
  const datas = strings.map((s) => {
    if (utf8) {
      const bytes = Buffer.from(s, 'utf8');
      return Buffer.concat([Buffer.from([s.length, bytes.length]), bytes, Buffer.from([0])]);
    }
    return Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]);
  });
  const offs: number[] = [];
  let o = 0;
  for (const d of datas) {
    offs.push(o);
    o += d.length;
  }
  const body = Buffer.concat(datas);
  const pad = (4 - (body.length % 4)) % 4;
  const stringsStart = 28 + strings.length * 4;
  const size = stringsStart + body.length + pad;
  return Buffer.concat([u16(1), u16(28), u32(size), u32(strings.length), u32(0), u32(utf8 ? 0x100 : 0), u32(stringsStart), u32(0), ...offs.map(u32), body, Buffer.alloc(pad)]);
}

interface Attr { name: number; raw: number; type: number; data: number }
const attr = (a: Attr) => Buffer.concat([u32(0xffffffff), u32(a.name), u32(a.raw >>> 0), u16(8), Buffer.from([0, a.type]), u32(a.data)]);
function startEl(name: number, attrs: Attr[]): Buffer {
  const ext = Buffer.concat([u32(0xffffffff), u32(name), u16(20), u16(20), u16(attrs.length), u16(0), u16(0), u16(0), ...attrs.map(attr)]);
  return Buffer.concat([u16(0x102), u16(16), u32(16 + ext.length), u32(1), u32(0xffffffff), ext]);
}

/** names: 0 versionCode, 1 versionName, 2 minSdkVersion, 3 package, 4 manifest, 5 uses-sdk, 6 value of versionName, 7 value of package, 8 versionCodeMajor */
function manifest(opts: { code: number; name: string; minSdk?: number; utf8: boolean; major?: number; resMap?: boolean }): Buffer {
  const strings = ['versionCode', 'versionName', 'minSdkVersion', 'package', 'manifest', 'uses-sdk', opts.name, 'com.evsiu.cinema.tv', 'versionCodeMajor'];
  const ids = [0x0101021b, 0x0101021c, 0x0101020c, 0, 0, 0, 0, 0, 0x01010576];
  const resMap = opts.resMap === false ? Buffer.alloc(0) : Buffer.concat([u16(0x180), u16(8), u32(8 + ids.length * 4), ...ids.map(u32)]);
  const mAttrs: Attr[] = [
    { name: 3, raw: 7, type: 3, data: 7 },
    { name: 0, raw: -1, type: 0x10, data: opts.code },
    { name: 1, raw: 6, type: 3, data: 6 },
  ];
  if (opts.major) mAttrs.push({ name: 8, raw: -1, type: 0x10, data: opts.major });
  const chunks = [pool(strings, opts.utf8), resMap, startEl(4, mAttrs)];
  if (opts.minSdk) chunks.push(startEl(5, [{ name: 2, raw: -1, type: 0x10, data: opts.minSdk }]));
  const body = Buffer.concat(chunks);
  return Buffer.concat([u16(3), u16(8), u32(8 + body.length), body]);
}

/** a minimal zip: classes.dex stored, AndroidManifest.xml deflated or stored, plus a trailing comment-less EOCD */
function zip(files: Array<{ name: string; data: Buffer; deflate: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const f of files) {
    const comp = f.deflate ? deflateRawSync(f.data) : f.data;
    const nm = Buffer.from(f.name);
    const method = f.deflate ? 8 : 0;
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(comp.length), u32(f.data.length), u16(nm.length), u16(0), nm, comp]);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(comp.length), u32(f.data.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), nm]));
    locals.push(local);
    off += local.length;
  }
  const cd = Buffer.concat(central);
  return Buffer.concat([...locals, cd, u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(off), u16(0)]);
}

const apk = (code: number, name: string, extra: Partial<Parameters<typeof manifest>[0]> = {}, deflate = true) =>
  zip([
    { name: 'classes.dex', data: Buffer.alloc(5000, 7), deflate: false },
    { name: 'AndroidManifest.xml', data: manifest({ code, name, utf8: true, minSdk: 25, ...extra }), deflate },
  ]);

describe('APK manifest reader', () => {
  it('reads versionCode, versionName, minSdk and package from UTF-8 and UTF-16 string pools', () => {
    for (const utf8 of [true, false]) {
      expect(parseManifest(manifest({ code: 1234, name: '0.1.0-main.1234', minSdk: 25, utf8 }))).toEqual({ packageName: 'com.evsiu.cinema.tv', versionCode: 1234, versionName: '0.1.0-main.1234', minSdk: 25 });
    }
  });
  it('works without a resource map (attribute names only) and combines versionCodeMajor', () => {
    expect(parseManifest(manifest({ code: 7, name: 'x', utf8: true, resMap: false })).versionCode).toBe(7);
    expect(parseManifest(manifest({ code: 7, name: 'x', utf8: true, major: 2 })).versionCode).toBe(2 * 2 ** 32 + 7);
  });
  it('rejects things that are not a manifest', () => {
    expect(() => parseManifest(Buffer.from('hello world, definitely not xml'))).toThrow();
    expect(() => parseManifest(Buffer.concat([u16(3), u16(8), u32(8)]))).toThrow(/versionCode/);
  });
  it('reads the manifest out of deflated and stored zip entries, and fails cleanly on junk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c12-meta-'));
    writeFileSync(join(dir, 'a.apk'), apk(42, '1.2.3'));
    writeFileSync(join(dir, 'b.apk'), apk(43, '1.2.4', {}, false));
    writeFileSync(join(dir, 'junk.apk'), Buffer.alloc(500, 1));
    expect(readApkMeta(join(dir, 'a.apk')).versionCode).toBe(42);
    expect(readApkMeta(join(dir, 'b.apk')).versionName).toBe('1.2.4');
    expect(() => readApkMeta(join(dir, 'junk.apk'))).toThrow();
  });
});

describe('GET /api/app/android/latest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'c12-latest-'));
  const app = Fastify();
  registerApkRoutes(app, { apkDir: dir, blockTunnel: true });
  const get = (headers: Record<string, string> = {}) => app.inject({ url: '/api/app/android/latest', headers });

  it('404 with no APK, or one that is not an APK', async () => {
    expect((await get()).statusCode).toBe(404);
    writeFileSync(join(dir, 'evsiu-cinema-bad.apk'), Buffer.alloc(100, 1));
    expect((await get()).statusCode).toBe(404);
  });

  it('describes the newest APK and follows a new build without a restart', async () => {
    const a = apk(10, '0.1.0-main.10');
    writeFileSync(join(dir, 'evsiu-cinema-androidtv.apk'), a);
    utimesSync(join(dir, 'evsiu-cinema-androidtv.apk'), new Date(Date.now() + 1000), new Date(Date.now() + 1000));
    let r = await get();
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({ versionCode: 10, versionName: '0.1.0-main.10', sha256: createHash('sha256').update(a).digest('hex'), size: a.length, url: '/get/evsiu-cinema-androidtv.apk', minSdk: 25, package: 'com.evsiu.cinema.tv', engine: 'standard' });
    // the advertised URL serves exactly the hashed bytes
    const dl = await app.inject({ url: r.json().url });
    expect(createHash('sha256').update(dl.rawPayload).digest('hex')).toBe(r.json().sha256);

    const b = apk(11, '0.1.0-main.11');
    writeFileSync(join(dir, 'evsiu-cinema-androidtv.apk'), b);
    utimesSync(join(dir, 'evsiu-cinema-androidtv.apk'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    r = await get();
    expect(r.json().versionCode).toBe(11);
    expect(r.json().sha256).toBe(createHash('sha256').update(b).digest('hex'));
  });

  it('refused through the Cloudflare tunnel, like the download', async () => {
    expect((await get({ 'cf-ray': 'abc' })).statusCode).toBe(403);
  });

  it('two engines in one folder: neither is ever served in place of the other', async () => {
    // no gecko build yet: nothing for a gecko box (the standard build would put a Zidoo back on its old web view)
    let g = await app.inject({ url: '/api/app/android/latest?engine=gecko' });
    expect(g.statusCode).toBe(404);
    expect((await app.inject({ url: '/get/zidoo' })).statusCode).toBe(404);
    const z = apk(11, '0.1.0-main.11');
    writeFileSync(join(dir, 'evsiu-cinema-androidtv-gecko.apk'), z);
    utimesSync(join(dir, 'evsiu-cinema-androidtv-gecko.apk'), new Date(Date.now() + 9000), new Date(Date.now() + 9000));
    // newest file in the folder is the gecko one, yet the standard answer stays standard
    expect((await get()).json().url).toBe('/get/evsiu-cinema-androidtv.apk');
    g = await app.inject({ url: '/api/app/android/latest?engine=gecko' });
    expect(g.json()).toMatchObject({ engine: 'gecko', url: '/get/evsiu-cinema-androidtv-gecko.apk', versionCode: 11 });
    const dl = await app.inject({ url: g.json().url });
    expect(createHash('sha256').update(dl.rawPayload).digest('hex')).toBe(createHash('sha256').update(z).digest('hex'));
    const zr = await app.inject({ url: '/get/zidoo' });
    expect(zr.statusCode).toBe(302);
    expect(zr.headers.location).toBe('/get/evsiu-cinema-androidtv-gecko.apk');
    expect((await app.inject({ url: '/get/firetv' })).headers.location).toBe('/get/evsiu-cinema-androidtv.apk');
  });

  it('evsiu Home (the Zidoo home screen app) in the same folder is only ever served as itself', async () => {
    // before it is published: nothing (never the TV app in its place)
    expect((await app.inject({ url: '/api/app/android/latest?engine=home' })).statusCode).toBe(404);
    const h = apk(21, '0.18.8-home');
    writeFileSync(join(dir, 'evsiu-home-0.18.8.apk'), h);
    utimesSync(join(dir, 'evsiu-home-0.18.8.apk'), new Date(Date.now() + 20000), new Date(Date.now() + 20000));
    // the newest file is evsiu Home, yet the TV app's answers stay the TV app
    expect((await get()).json().url).toBe('/get/evsiu-cinema-androidtv.apk');
    expect((await app.inject({ url: '/api/app/android/latest?engine=gecko' })).json().url).toBe('/get/evsiu-cinema-androidtv-gecko.apk');
    expect((await app.inject({ url: '/get/firetv' })).headers.location).toBe('/get/evsiu-cinema-androidtv.apk');
    const l = await app.inject({ url: '/api/app/android/latest?engine=home' });
    expect(l.json()).toMatchObject({ engine: 'home', url: '/get/evsiu-home-0.18.8.apk', versionCode: 21 });
    expect((await app.inject({ url: '/get/home' })).headers.location).toBe('/get/evsiu-home-0.18.8.apk');
    expect((await app.inject({ url: '/get/evsiu-home-0.18.8.apk' })).rawPayload.length).toBe(h.length);
  });
});
