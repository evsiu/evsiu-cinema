// Searching a streaming service's name lists what is ON that service (TMDB watch-provider scope), not only what the company made.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-svcq-')), WEB_DIR: '/nonexistent' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('search by a service name', () => {
  it('"netflix" reads the provider-scoped discover lists for movies and shows', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/search/page?q=netflix', headers: { 'x-evsiu-session': sid } });
    expect(r.statusCode).toBe(200);
    const scoped = fakes.calls.filter((c) => c.path.startsWith('/api/v1/discover/') && c.query.watchProviders && c.query.watchRegion);
    expect(scoped.some((c) => c.path.endsWith('/movies'))).toBe(true);
    expect(scoped.some((c) => c.path.endsWith('/tv'))).toBe(true);
  });
});
