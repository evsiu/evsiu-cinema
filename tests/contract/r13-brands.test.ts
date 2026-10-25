import { describe, expect, it } from 'vitest';
import { BRANDS, SEASON_ART } from '../../shared/catalog/brands';
import { COLLECTIONS } from '../../shared/catalog/collections';
import { registerBrandRoutes } from '../../server/src/collections';
import Fastify from 'fastify';

describe('GET /api/brands', () => {
  it('returns every brand logo and every season frame as proxy image refs, cacheable, with nothing else', async () => {
    const app = Fastify();
    registerBrandRoutes(app);
    const res = await app.inject({ method: 'GET', url: '/api/brands' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toMatch(/max-age=3600/);
    const j = res.json() as { logos: Record<string, { kind: string; url: string }>; seasons: Record<string, { image: { url: string }; film: string; year: number }[]> };
    for (const b of BRANDS) {
      expect(j.logos[b.id], b.id).toBeTruthy();
      expect(j.logos[b.id]!.url).toBe(`/api/img?src=${encodeURIComponent(`tmdb:w500:${b.logo}`)}`);
    }
    const themes = new Set(COLLECTIONS.map((c) => c.theme).filter(Boolean));
    for (const t of themes) {
      expect(j.seasons[t as string]?.length, t as string).toBe(SEASON_ART[t as keyof typeof SEASON_ART].length);
      for (const s of j.seasons[t as string]!) expect(s.image.url).toMatch(/^\/api\/img\?src=tmdb%3Aw1280%3A%2F[A-Za-z0-9_-]+\.jpg$/);
    }
    await app.close();
  });
});
