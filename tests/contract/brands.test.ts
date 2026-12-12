import { describe, expect, it } from 'vitest';
import { BRANDS } from '../../shared/catalog/brands';
import { registerBrandRoutes } from '../../server/src/catalog/collections';
import Fastify from 'fastify';

describe('GET /api/brands', () => {
  it('returns every brand logo as a proxy image ref, cacheable, with nothing else', async () => {
    const app = Fastify();
    registerBrandRoutes(app);
    const res = await app.inject({ method: 'GET', url: '/api/brands' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toMatch(/max-age=3600/);
    const j = res.json() as { logos: Record<string, { kind: string; url: string }> };
    for (const b of BRANDS.filter((x) => x.logo)) {
      expect(j.logos[b.id], b.id).toBeTruthy();
      expect(j.logos[b.id]!.url).toBe(`/api/img?src=${encodeURIComponent(`tmdb:w500:${b.logo}`)}`);
    }
    // a brand without a fixed logo file shows its name until the BFF has resolved its TMDB mark
    for (const b of BRANDS.filter((x) => !x.logo)) expect(j.logos[b.id], b.id).toBeUndefined();
    expect(Object.keys(j).sort()).toEqual(['backgrounds', 'logos']);
    await app.close();
  });
});

describe('studio tile art (drop-in files)', () => {
  it('serves <brand id>.png from the brand-art folder, lists it, and 404s the rest', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'brandart-'));
    writeFileSync(join(dir, 'disney.png'), Buffer.from([137, 80, 78, 71]));
    writeFileSync(join(dir, 'notabrand.png'), Buffer.from([1]));
    const app = Fastify();
    registerBrandRoutes(app, undefined, dir);
    const list = (await app.inject({ method: 'GET', url: '/api/brands' })).json() as { backgrounds: Record<string, string> };
    expect(list.backgrounds).toEqual({ disney: '/api/brandart/disney' });
    const ok = await app.inject({ method: 'GET', url: '/api/brandart/disney' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect((await app.inject({ method: 'GET', url: '/api/brandart/pixar' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/brandart/notabrand' })).statusCode).toBe(404);
    await app.close();
  });
});

describe('GET /api/brands: tiles that retire on their own', () => {
  it('lists retired tiles; a tile the server could not check yet is pending and the answer is not cached', async () => {
    const app = Fastify();
    let pending: string[] = [];
    registerBrandRoutes(app, undefined, undefined, async () => ({ retired: ['bluesky'], pending }));
    const a = await app.inject({ method: 'GET', url: '/api/brands' });
    expect(a.json()).toMatchObject({ retired: ['bluesky'] });
    expect(a.json().pending).toBeUndefined();
    expect(a.headers['cache-control']).toMatch(/max-age=3600/);
    pending = ['legendary'];
    const b = await app.inject({ method: 'GET', url: '/api/brands' });
    expect(b.json().pending).toEqual(['legendary']);
    expect(b.headers['cache-control']).toMatch(/no-store/);
    await app.close();
  });
  it('a failing check never retires anything (every tile pending instead)', async () => {
    const app = Fastify();
    registerBrandRoutes(app, undefined, undefined, async () => { throw new Error('upstream down'); });
    const j = (await app.inject({ method: 'GET', url: '/api/brands' })).json();
    expect(j.retired).toBeUndefined();
    expect(j.pending.length).toBe(BRANDS.length);
    await app.close();
  });
});
