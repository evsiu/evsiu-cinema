// The catalog audit must not wait for a person: the server's own Jellyfin API key acts as the first administrator.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { runCatalogAudit } from '../../server/src/catalog-audit';
import type { LiveCatalog } from '../../server/src/catalog';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let built: Awaited<ReturnType<typeof buildApp>>;
let catalog: LiveCatalog;
const dir = mkdtempSync(join(tmpdir(), 'evsiu-auds-'));

beforeAll(async () => {
  fakes = await startFakes();
  built = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: '/nonexistent' }));
  await built.app.ready();
  if (!built.catalog) throw new Error('live mode must build a catalog');
  catalog = built.catalog;
});
afterAll(async () => {
  await built?.app.close();
  await fakes?.close();
});

describe('audit session', () => {
  it('is the first administrator, acting with the API key, and is never kept among the sign-ins', async () => {
    const s = await catalog.auditSession();
    expect(s?.userId).toBe(IDS.edison);
    expect(s?.profile.isAdmin).toBe(true);
    expect(s?.token).toBe('jf-api-key');
    expect([...catalog.sessions.values()].some((x) => x.id === 'audit')).toBe(false);
  });
  it('runs a whole audit with no one signed in', async () => {
    const s = (await catalog.auditSession())!;
    const r = await runCatalogAudit(catalog, s);
    expect(r.pages.length).toBeGreaterThan(3);
    expect(r.pages.some((p) => p.error)).toBe(false);
    expect(r.serviceTotals.length).toBeGreaterThan(0); // TMDB's own count per service is measured beside the page
    // the children's profile of the fixtures is audited as that child: its pages exist, and none holds a title above its ceiling or unrated
    const kidsPages = r.pages.filter((p) => p.page.startsWith('Kids · '));
    expect(kidsPages.length).toBeGreaterThan(3);
    expect(kidsPages.flatMap((p) => p.problems.filter((x) => /ceiling|unrated/.test(x)))).toEqual([]);
    expect(r.seeAllIssues).toEqual([]); // every See all opens a non-empty list, and a service page's stays on its service
  }, 120_000);
});
