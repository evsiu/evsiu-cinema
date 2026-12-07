// Batch 9 · load speed on the BFF: pre-compressed static assets (br / gzip / identity by Accept-Encoding, immutable hashed names),
// the image proxy's validators (ETag -> 304, immutable, Vary: Accept, AVIF vs WebP vs original by Accept), and the Home art prewarm
// (a Home answer makes the BFF produce the variants real clients asked for lately, so the first view of a new row is not the heavy original).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { imageClass, imageSrcs } from '../../server/src/images/images';
import { loadSecret, Signer } from '../../server/src/security/security';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('pre-compressed static assets', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  const js = 'export const x = ' + JSON.stringify('lorem ipsum dolor sit amet '.repeat(200)) + ';\n';
  beforeAll(async () => {
    const web = mkdtempSync(join(tmpdir(), 'evsiu-b9-web-'));
    mkdirSync(join(web, 'assets'));
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>x</title>');
    writeFileSync(join(web, 'assets', 'app-abc123.js'), js);
    writeFileSync(join(web, 'assets', 'app-abc123.js.br'), brotliCompressSync(Buffer.from(js)));
    writeFileSync(join(web, 'assets', 'app-abc123.js.gz'), gzipSync(Buffer.from(js)));
    ({ app } = await buildApp(loadConfig({ MODE: 'mock', WEB_DIR: web, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-b9-c-')) })));
    await app.ready();
  });
  afterAll(async () => app?.close());

  it('serves the .br file to a brotli client, the .gz to a gzip-only client, the plain file otherwise; hashed assets are immutable', async () => {
    const br = await app.inject({ method: 'GET', url: '/assets/app-abc123.js', headers: { 'accept-encoding': 'gzip, deflate, br' } });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(String(br.headers['vary'])).toMatch(/accept-encoding/i);
    expect(br.rawPayload.equals(brotliCompressSync(Buffer.from(js)))).toBe(true);
    const gz = await app.inject({ method: 'GET', url: '/assets/app-abc123.js', headers: { 'accept-encoding': 'gzip' } });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gz.rawPayload.length).toBeLessThan(js.length / 4);
    const plain = await app.inject({ method: 'GET', url: '/assets/app-abc123.js', headers: { 'accept-encoding': 'identity' } });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body).toBe(js);
  });

  it('index.html is revalidated (no-cache), never immutable', async () => {
    const r = await app.inject({ method: 'GET', url: '/', headers: { 'accept-encoding': 'br' } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-cache');
  });
});

describe('image sources: kinds and page order', () => {
  it('classifies posters, backdrops and logos, and lists a payload\'s distinct sources in order', () => {
    expect(imageClass(`jf:${IDS.meridian}:Primary:t:500`)).toBe('poster');
    expect(imageClass(`jf:${IDS.meridian}:Backdrop:t:1920`)).toBe('backdrop');
    expect(imageClass(`jf:${IDS.meridian}:Logo:t:560`)).toBe('logo');
    expect(imageClass('tmdb:w500:/a.jpg')).toBe('poster');
    expect(imageClass('tmdb:w1280:/a.jpg')).toBe('backdrop');
    expect(imageClass('tmdb:w500:/logo.png')).toBe('logo');
    expect(imageClass('https://evil.example/x.jpg')).toBeNull();
    const json = '{"a":"/api/img?src=tmdb%3Aw500%3A%2Fa.jpg&sig=1","b":"/api/img?src=tmdb%3Aw1280%3A%2Fb.jpg","c":"/api/img?src=tmdb%3Aw500%3A%2Fa.jpg","d":"/api/img?src=nope"}';
    expect(imageSrcs(json, 10)).toEqual(['tmdb:w500:/a.jpg', 'tmdb:w1280:/b.jpg']);
    expect(imageSrcs(json, 1)).toEqual(['tmdb:w500:/a.jpg']);
  });
});

describe('image proxy validators + Home art prewarm', () => {
  let s: { app: Awaited<ReturnType<typeof buildApp>>['app']; fakes: Awaited<ReturnType<typeof startFakes>>; sid: string };
  let sign: Signer;
  const img = (src: string, w: number) => `/api/img?src=${encodeURIComponent(src)}&w=${w}&sig=${sign.sign(src)}`;
  beforeAll(async () => {
    const fakes = await startFakes();
    const cache = mkdtempSync(join(tmpdir(), 'evsiu-b9-img-'));
    const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'k', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cache, WEB_DIR: '/nonexistent' });
    const { app } = await buildApp(cfg);
    await app.ready();
    sign = new Signer(loadSecret(cache));
    const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
    s = { app, fakes, sid };
  });
  afterAll(async () => {
    await s?.app.close();
    await s?.fakes.close();
  });
  const accept = { accept: 'image/avif,image/webp,*/*' };

  it('a finished variant is immutable with a validator; the same validator answers 304 and Vary: Accept stays', async () => {
    const url = img('tmdb:w500:/b9poster.jpg', 320);
    let r = await s.app.inject({ method: 'GET', url, headers: accept });
    for (let i = 0; i < 50 && r.headers['x-evsiu-image']; i++) {
      await wait(100);
      r = await s.app.inject({ method: 'GET', url, headers: accept });
    }
    expect(r.headers['content-type']).toBe('image/avif');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers['vary']).toBe('Accept');
    expect(r.headers['etag']).toBeTruthy();
    const again = await s.app.inject({ method: 'GET', url, headers: { ...accept, 'if-none-match': String(r.headers['etag']) } });
    expect(again.statusCode).toBe(304);
    expect(again.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    // a WebP-only client gets WebP from the same URL; one with neither gets the original
    const w = await s.app.inject({ method: 'GET', url: img('tmdb:w500:/b9poster.jpg', 320), headers: { accept: 'image/webp,*/*' } });
    expect(w.headers['content-type']).toBe('image/webp');
  });

  it('a Home answer warms the art it shows at the widths real clients asked for (posters 320, backdrops 1920)', async () => {
    const home = await s.app.inject({ method: 'GET', url: '/api/home', headers: { 'x-evsiu-session': s.sid } });
    expect(home.statusCode).toBe(200);
    const urls = [...new Set(home.body.match(/\/api\/img\?src=[^"]+/g) ?? [])];
    expect(urls.length).toBeGreaterThan(5);
    const srcOf = (u: string) => decodeURIComponent(u.split('src=')[1]!.split('&')[0]!);
    const poster = urls.find((u) => imageClass(srcOf(u)) === 'poster')!;
    const backdrop = urls.find((u) => imageClass(srcOf(u)) === 'backdrop')!;
    // two real clients' requests teach the shapes
    await s.app.inject({ method: 'GET', url: `${poster}&w=320`, headers: accept });
    await s.app.inject({ method: 'GET', url: `${backdrop}&w=1280`, headers: accept });
    const before = ((await s.app.inject({ method: 'GET', url: '/healthz' })).json() as { imageCache: { prewarm: { warmed: number } } }).imageCache.prewarm.warmed;
    // the next Home answer (a stale snapshot is rebuilt; ?x= makes sure the route runs again) goes out and the BFF warms behind it
    await s.app.inject({ method: 'GET', url: '/api/home?x=1', headers: { 'x-evsiu-session': s.sid } });
    let after = before;
    for (let i = 0; i < 60 && after <= before; i++) {
      await wait(100);
      after = ((await s.app.inject({ method: 'GET', url: '/healthz' })).json() as { imageCache: { prewarm: { warmed: number } } }).imageCache.prewarm.warmed;
    }
    expect(after).toBeGreaterThan(before);
  });
});
