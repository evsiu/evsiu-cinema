import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HomeData, TitleSummary } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const get = async <T>(url: string) => (await app.inject({ method: 'GET', url, headers: { 'x-evsiu-session': sid } })).json() as T;

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-ready-')), WEB_DIR: '/nonexistent' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

// Edison (9 Dec): nothing on the NAS is hidden. Ready to play = the whole library newest first, watched or not, on Home, Movies and Shows
describe('Ready to play shows everything in the library', () => {
  it('Home: every library title, newest arrival first, played ones included', async () => {
    const lib = (await get<{ items: TitleSummary[] }>('/api/browse?where=nas&sort=added')).items;
    expect(lib.length).toBeGreaterThan(1);
    const home = await get<HomeData>('/api/home');
    const ready = home.rows.find((r) => r.id === 'ready');
    expect(ready?.items.map((i) => i.title.id)).toEqual(lib.slice(0, 60).map((t) => t.id));
    expect(ready?.seeAll).toBe('/browse?where=nas&sort=added');
  });
  it('Movies and Shows pages each carry their own library row', async () => {
    for (const kind of ['movie', 'show'] as const) {
      const lib = (await get<{ items: TitleSummary[] }>(`/api/browse?where=nas&sort=added&kind=${kind}`)).items;
      const page = await get<HomeData>(`/api/home/${kind}`);
      const ready = page.rows.find((r) => r.id === 'ready');
      expect(lib.length, kind).toBeGreaterThan(0);
      expect(ready?.items.map((i) => i.title.id)).toEqual(lib.slice(0, 60).map((t) => t.id));
      expect(ready?.items.every((i) => i.title.kind === kind)).toBe(true);
      expect(ready?.seeAll).toBe(`/browse?where=nas&sort=added&kind=${kind}`);
    }
  });
});
