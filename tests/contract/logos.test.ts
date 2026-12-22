// Title logos through the live BFF: TMDB /images (fake) → name-only cache → signed /api/img refs on Home's hero, rows and
// the title page; nothing is stored but the file name; Kids profiles still get logos only for what they may see.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HomeData, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: Awaited<ReturnType<typeof buildApp>>['catalog'];
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, TMDB_READ_TOKEN: 'tmdb-test-token', TMDB_API_BASE: `${fakes.seerrUrl}/3`,
    CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-r13l-')), WEB_DIR: '/nonexistent',
  });
  ({ app, catalog } = await buildApp(cfg));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('title logos', () => {
  it('Home (hero and rows) shows the same backdrop picture as each title page, whatever art the summary came with', async () => {
    await app.inject({ method: 'GET', url: '/api/home', headers: H() }); // first view queues the art lookups
    const pic = (b: unknown) => /tmdb:[^:]+:(\/[A-Za-z0-9_-]+\.(?:jpg|png|webp))/.exec(decodeURIComponent((b as { url?: string }).url ?? ''))?.[1];
    // The lookups run in the background: ask again until they have landed (a loaded CI box can take a few seconds).
    let compared = 0;
    let mismatch: [string, string | undefined, string | undefined] | null = null;
    for (const until = Date.now() + 8000; ; ) {
      await new Promise((r) => setTimeout(r, 400));
      const home = (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).json() as HomeData;
      const seen = new Map<string, { kind: string; bd: string | undefined }>();
      for (const h of home.hero) seen.set(h.id, { kind: h.kind, bd: pic(h.backdrop) });
      for (const r of home.rows) if (r.layout !== 'episode') for (const i of r.items.slice(0, 4)) if (!seen.has(i.title.id)) seen.set(i.title.id, { kind: i.title.kind, bd: pic(i.title.backdrop) });
      compared = 0;
      mismatch = null;
      for (const [id, { kind, bd }] of [...seen].slice(0, 12)) {
        const t = (await app.inject({ method: 'GET', url: `/api/title/${kind === 'show' ? 'show' : 'movie'}/${id}`, headers: H() })).json() as TitleDetail;
        if (!t.tmdbId) continue;
        expect(pic(t.backdrop), id).toBe(`/bd${t.tmdbId}.jpg`);
        if (bd !== pic(t.backdrop)) mismatch ??= [id, bd, pic(t.backdrop)];
        compared++;
      }
      if (!mismatch || Date.now() > until) break;
    }
    expect(mismatch, `home art differs from the title page: ${mismatch?.join(' ')}`).toBeNull();
    expect(compared).toBeGreaterThan(3);
  });

  it('the hero carries a signed English wordmark (the first view waits briefly for it), sent with the bearer token', async () => {
    const home = (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).json() as HomeData;
    const withLogo = home.hero.filter((h) => h.logo);
    expect(withLogo.length).toBeGreaterThan(0);
    for (const h of withLogo) {
      const u = decodeURIComponent((h.logo as { url: string }).url);
      expect(u).toMatch(/^\/api\/img\?src=tmdb:w500:\/logo\d+\.png/); // English, never the higher-voted Japanese art
      expect(u).not.toMatch(/\/ja\d+/);
    }
    expect(fakes.state.tmdbAuth.length).toBeGreaterThan(0);
    expect(new Set(fakes.state.tmdbAuth)).toEqual(new Set(['Bearer tmdb-test-token']));
  });

  it('a title page has its logo; a second view makes no further TMDB calls (cached by file name only)', async () => {
    const h = (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).json<HomeData>().hero.find((x) => /^tmdb-/.test(x.id))!;
    const id = `${h.kind === 'show' ? 'show' : 'movie'}/${h.id}`;
    const t = (await app.inject({ method: 'GET', url: `/api/title/${id}`, headers: H() })).json() as TitleDetail;
    expect(t.logo).toBeTruthy();
    const before = fakes.state.tmdbAuth.length;
    await app.inject({ method: 'GET', url: `/api/title/${id}`, headers: H() });
    expect(fakes.state.tmdbAuth.length).toBe(before);
    // what is stored is the file name, nothing else
    const stored = catalog!.state.kvAll('logo');
    expect(stored.length).toBeGreaterThan(0);
    for (const r of stored) expect(r.value).toMatch(/^(\/[A-Za-z0-9_-]+\.(png|jpg|webp|svg)|-)$/);
  });
});
