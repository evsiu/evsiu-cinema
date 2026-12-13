// GET /api/live?wire=2 against the real BFF (fake Jellyfin): the compact guide unpacks to exactly the plain guide, for every
// length and the sports-only cut, and an app from before the compact form (no wire=) still gets the plain array.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { isPackedGuide, unpackGuide } from '../../shared/live/wire';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-livewire-')), WEB_DIR: '/nonexistent',
  });
  app = (await buildApp(cfg)).app as FastifyInstance;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('compact guide (real BFF)', () => {
  for (const q of ['', 'hours=6', 'hours=24', 'hours=36', 'hours=24&sports=1']) {
    it(`?${q || '(default)'}: wire=2 unpacks to the plain guide`, async () => {
      const get = (u: string) => app.inject({ method: 'GET', url: u, headers: { 'x-evsiu-session': sid } });
      const plain = await get(`/api/live${q ? `?${q}` : ''}`);
      const packed = await get(`/api/live?${q ? `${q}&` : ''}wire=2`);
      expect(plain.statusCode).toBe(200);
      expect(packed.statusCode).toBe(200);
      const p = plain.json();
      const k = packed.json();
      expect(Array.isArray(p)).toBe(true);
      expect(isPackedGuide(k)).toBe(true);
      expect(p.length).toBeGreaterThan(0);
      expect(unpackGuide(k)).toEqual(p);
      if (p.some((c: { programs: unknown[] }) => c.programs.length)) expect(packed.body.length).toBeLessThan(plain.body.length);
      // the two forms are told apart by their ETags, so a 304 never hands one form to an ask for the other
      expect(packed.headers.etag).not.toBe(plain.headers.etag);
    });
  }
});
