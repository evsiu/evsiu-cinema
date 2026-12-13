// A holiday's page and Home row lead with films ABOUT the holiday (its own tag AND TMDB's "holiday" tag: Home Alone, Elf), before
// widely seen films that only pass through it (live, 12 Dec 2026: Harry Potter and the Philosopher's Stone led Home's Christmas row).
// Dataset: tests/helpers/christmas-dataset.ts; films 50-59 are the least popular there, and here the only ones TMDB tags "holiday" too.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SearchPage } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { CHRISTMAS_KEYWORD_ID, libraryItems, seerrDiscover, seerrFilm, seerrSearch } from '../helpers/christmas-dataset';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
const HOLIDAY_KEYWORD_ID = 65;
const CENTRAL = Array.from({ length: 10 }, (_, i) => 50 + i); // 50-53 are in the library
const asked: string[] = [];

async function boot(holidayTag: boolean) {
  const fakes = await startFakes({
    extraJellyfinItems: libraryItems(), jellyfinPaging: true, seerrSearch,
    seerrKeywords: { christmas: CHRISTMAS_KEYWORD_ID, ...(holidayTag ? { holiday: HOLIDAY_KEYWORD_ID } : {}) },
    seerrDiscover: (kind, q) => {
      asked.push(String(q.keywords ?? ''));
      if (q.keywords === `${CHRISTMAS_KEYWORD_ID},${HOLIDAY_KEYWORD_ID}`) {
        const all = kind === 'movie' ? CENTRAL.map((i) => seerrFilm(i)) : [];
        return { page: Number(q.page ?? 1), totalPages: 1, totalResults: all.length, results: Number(q.page ?? 1) === 1 ? all : [] };
      }
      return seerrDiscover(kind, q);
    },
  });
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-hol-')), WEB_DIR: '/nonexistent' });
  const { app } = await buildApp(cfg);
  await app.ready();
  const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
  const get = async (url: string): Promise<SearchPage> => {
    const r = await app.inject({ method: 'GET', url, headers: { 'x-evsiu-session': sid } });
    expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
    return r.json() as SearchPage;
  };
  return { app, fakes, get };
}

describe('holiday rows: films about the holiday first', () => {
  let env: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { env = await boot(true); });
  afterAll(async () => { await env?.app.close(); await env?.fakes.close(); });

  it('the films tagged with the holiday AND "holiday" lead the theme, the rest follow (films the library lacks, as Home\'s shared row sees them)', async () => {
    // the page lists the library first; among the films it does not hold, 54-59 are the only "about Christmas" ones and the least popular
    const r = await env.get('/api/search/page?q=christmas&where=ondemand&kind=movie&pageSize=40');
    const ids = r.items.map((t) => t.id);
    const central = [54, 55, 56, 57, 58, 59].map((i) => `tmdb-movie-${710000 + i}`);
    expect(new Set(ids.slice(0, central.length))).toEqual(new Set(central));
    // nothing is lost: the other Christmas films are still there, after them
    expect(ids.length).toBeGreaterThan(central.length + 10);
    expect(asked).toContain(`${CHRISTMAS_KEYWORD_ID},${HOLIDAY_KEYWORD_ID}`);
  });
});

describe('holiday rows: no "holiday" tag known', () => {
  let env: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { asked.length = 0; env = await boot(false); });
  afterAll(async () => { await env?.app.close(); await env?.fakes.close(); });

  it('the order is by how widely seen, as before, and no AND list is asked for', async () => {
    const r = await env.get('/api/search/page?q=christmas&where=ondemand&kind=movie&pageSize=40');
    expect(r.items[0]?.id).not.toBe(`tmdb-movie-${710000 + 54}`);
    expect(asked.some((k) => k.includes(','))).toBe(false);
  });
});
