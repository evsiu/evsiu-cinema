// BASELINE (pre-fix) evidence for "I searched christmas and only 12 movies came up": the legacy GET /api/search through the real BFF
// against fakes that behave like the real upstreams (Jellyfin paging + title-only searchTerm; Seerr 20 results a page).
// Measured on rel-zj (the old pipeline) with exactly these fixtures: A) movies=40 shows=20, the 4 tag-only library films missing; B) movies=10 shows=6.
// On this branch the same legacy endpoint delegates to the new pipeline, so the assertions below pin the FIXED numbers (all 60 films, 20 series).
// Reproduce the old numbers: copy tests/contract/fakes.ts, tests/helpers/christmas-dataset.ts and this file onto a rel-zj checkout, assert the old values.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SearchResults } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { CHRISTMAS_KEYWORD_ID, LIB_FILMS, libraryItems, seerrDiscover, seerrSearch } from '../helpers/christmas-dataset';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
async function run(keywords: Record<string, number>, kids = false) {
  const fakes = await startFakes({ extraJellyfinItems: libraryItems(), jellyfinPaging: true, seerrSearch, seerrDiscover, seerrKeywords: keywords });
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-zk0-')), WEB_DIR: '/nonexistent' });
  const { app } = await buildApp(cfg);
  await app.ready();
  const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: kids ? { profileId: IDS.kids } : { profileId: IDS.edison, pin: '1234' } })).json().session;
  const r = await app.inject({ method: 'GET', url: '/api/search?q=christmas', headers: { 'x-evsiu-session': sid } });
  const res = r.json() as SearchResults;
  await app.close();
  await fakes.close();
  return res;
}

describe('legacy /api/search?q=christmas (60 Christmas films upstream, 28 of them in the library)', () => {
  it('A) keyword lookup works: no 40-title cut, tag / overview-only library items found', async () => {
    const res = await run({ christmas: CHRISTMAS_KEYWORD_ID });
    const ids = new Set(res.movies.map((t) => t.id));
    const tagOnly = [50, 51, 52, 53].filter((i) => !ids.has(`tmdb-movie-${710000 + i}`)).length;
    expect(tagOnly).toBe(0);
    expect(res.movies.length).toBeGreaterThanOrEqual(60); // was 40
    // the top hit is listed on its own (a title now: a person whose name merely resembles the query is never the top hit)
    expect(res.shows.length + (res.top?.type === 'title' && res.top.title.kind === 'show' ? 1 : 0)).toBeGreaterThanOrEqual(20);
  });
  it('B) no keyword id: every page of the Seerr search is read, not only the first 20 mixed results', async () => {
    const res = await run({});
    expect(res.movies.length).toBeGreaterThanOrEqual(60); // was 10
    expect(res.shows.length + (res.top?.type === 'title' && res.top.title.kind === 'show' ? 1 : 0)).toBeGreaterThanOrEqual(20); // was 6
  });
});
