import { describe, expect, it } from 'vitest';
import { BRANDS } from '../../shared/catalog/brands';
import { registerBrandRoutes } from '../../server/src/collections';
import Fastify from 'fastify';

describe('GET /api/brands', () => {
  it('returns every brand logo as a proxy image ref, cacheable, with nothing else', async () => {
    const app = Fastify();
    registerBrandRoutes(app);
    const res = await app.inject({ method: 'GET', url: '/api/brands' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toMatch(/max-age=3600/);
    const j = res.json() as { logos: Record<string, { kind: string; url: string }> };
    for (const b of BRANDS) {
      expect(j.logos[b.id], b.id).toBeTruthy();
      expect(j.logos[b.id]!.url).toBe(`/api/img?src=${encodeURIComponent(`tmdb:w500:${b.logo}`)}`);
    }
    expect(Object.keys(j)).toEqual(['logos']);
    await app.close();
  });
});
