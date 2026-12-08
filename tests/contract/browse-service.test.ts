// "See all" on a service page lists THAT service's titles (Seerr discover with the provider ids and the region), never every title.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { seeAllFor } from '../../server/src/catalog/catalog';
import { SESSION_HEADER } from '../../shared/api';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const dir = mkdtempSync(join(tmpdir(), 'evsiu-bsvc-'));
beforeAll(async () => {
  fakes = await startFakes();
  ({ app } = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: '/nonexistent' })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('seeAllFor on a service page', () => {
  it('carries the service on New / Popular rows and not on the home page rows', () => {
    expect(seeAllFor('netflix-new', 'service:netflix', 'netflix')).toBe('/browse?sort=newest&service=netflix');
    expect(seeAllFor('netflix-popular-movie', 'service:netflix', 'netflix')).toBe('/browse?sort=popular&kind=movie&service=netflix');
    expect(seeAllFor('netflix-popular-show', 'service:netflix', 'netflix')).toBe('/browse?sort=popular&kind=show&service=netflix');
    expect(seeAllFor('trending', 'home')).toBe('/browse?sort=popular');
  });
});

describe('GET /api/browse?service=', () => {
  it('asks Seerr for that service\'s provider ids in the household region', async () => {
    const before = fakes.calls.length;
    const r = await app.inject({ method: 'GET', url: '/api/browse?service=netflix&sort=newest&kind=movie', headers: { [SESSION_HEADER]: sid } });
    expect(r.statusCode).toBe(200);
    const asked = fakes.calls.slice(before).filter((c) => c.server === 'seerr' && c.path.endsWith('/discover/movies'));
    expect(asked.length).toBeGreaterThan(0);
    for (const c of asked) {
      expect(c.query.watchProviders).toBe('1008');
      expect(c.query.watchRegion).toBeTruthy();
    }
  });
  it('an unknown service is an empty list, never everything', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/browse?service=nosuchservice&kind=movie', headers: { [SESSION_HEADER]: sid } });
    expect(r.statusCode).toBe(200);
    expect(r.json().items).toEqual([]);
  });
});
