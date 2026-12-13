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

describe('GET /api/brands: tiles that changed on their own', () => {
  it('lists retired tiles and added tiles (with their TMDB logo) from the tile keeper', async () => {
    const app = Fastify();
    const added = [{ id: 'co-99999', label: 'Brand New Pictures', kind: 'studio' as const, tmdbId: 99999, logo: '/new.png', at: 1 }];
    registerBrandRoutes(app, undefined, undefined, { retired: () => ['bluesky'], added: () => added });
    const res = await app.inject({ method: 'GET', url: '/api/brands' });
    const j = res.json();
    expect(j.retired).toEqual(['bluesky']);
    expect(j.added).toEqual(added);
    expect(j.logos['co-99999'].url).toBe(`/api/img?src=${encodeURIComponent('tmdb:w500:/new.png')}`);
    expect(res.headers['cache-control']).toMatch(/max-age=3600/);
    await app.close();
  });
});
