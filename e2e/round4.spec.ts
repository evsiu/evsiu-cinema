// Round 4 (mock project): Apple TV app look & feel + the merged catalog in the demo. TMDB is intercepted with
// page.route (requests never leave the browser), so "Connect TMDB" is exercised end to end against a fake.
import { expect, test, type Page, type Route } from '@playwright/test';
import { focusedId, press } from './support/dpad';
import { mkdirSync } from 'node:fs';

const SHOTS = 'test-results/screens';
mkdirSync(SHOTS, { recursive: true });
test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('title page has Apple’s structure: logo/title, outlined badges, wide Play, More sheet, sections, Popular On, Info grid', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await expect(page.getByTestId('title-play')).toHaveAttribute('data-focused', 'true');
  await expect(page.locator('.title-meta .badge')).toContainText(['PG-13', '4K', 'Dolby Vision', 'Dolby Atmos', 'HDR10+']);
  for (const id of ['cast', 'more', 'details']) await expect(page.getByTestId(`section-${id}`)).toBeVisible();
  await expect(page.getByTestId('section-details')).toContainText('Released');
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('about-sheet')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('about-sheet')).toHaveCount(0);
  // a real chart title: Popular On with its official rank
  await page.goto('/title/movie/nf-m-top-gun-maverick');
  await expect(page.getByTestId('popular-on')).toContainText('Netflix');
  await expect(page.getByTestId('popular-on')).toContainText('#10 this week');
});

test('search: the grid keyboard types, results are grouped Apple-style', async ({ page }) => {
  await signIn(page);
  await page.goto('/search?layout=tv'); // the on-screen keyboard is a TV-layout feature (web and phone use the system keyboard)
  await expect(page.getByTestId('kb-a')).toHaveAttribute('data-focused', 'true');
  // the 6 x 6 grid: a → (down 3) s → (right) t, then Enter types
  // settled presses (the D-pad takes one move per painted frame and drops presses that wait longer than half a second)
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight']) await press(page, k);
  await expect(page.getByTestId('kb-t')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('Enter');
  await page.getByTestId('kb-o').click();
  await page.getByTestId('kb-p').click();
  await expect(page.getByTestId('search-input')).toHaveValue('top');
  await expect(page.getByTestId('top-hit')).toContainText('Top Gun: Maverick');
  await page.getByTestId('kb-delete').click();
  await expect(page.getByTestId('search-input')).toHaveValue('to');
});

test('player: Menu opens the tab strip (Info · InSight · Episodes · Subtitles · Audio); tabs open their panel below', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/s-lowtide?episode=s-lowtide-s1e2');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(0.5);
  await page.getByTestId('vp-playpause').focus();
  // the remote's Menu key opens the strip (Down at the bar's bottom edge no longer does: the Fire TV bug, playerKeys.ts); Up from
  // the scrub bar is the other way in (zk-player-keys covers it)
  await page.keyboard.press('ContextMenu');
  await expect(page.getByTestId('player-strip')).toBeVisible();
  await expect(page.getByTestId('strip-info')).toHaveAttribute('data-focused', 'true');
  await expect(page.getByTestId('info-panel')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('cast-panel')).toBeVisible(); // InSight
  // resting on the tab keeps the ring on it: the cast panel's late focus used to pull it onto the first actor after 250 ms, and Right was lost
  await page.waitForTimeout(600);
  await expect(page.getByTestId('strip-insight')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('episodes-panel')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('subs-panel')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('audio-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('player-strip')).toHaveCount(0);
});

test('hero: a preview fades in on its own (~1.8 s), sound ramped in after the reveal; leaves with focus and comes back', async ({ page }) => {
  await signIn(page);
  await page.goto('/?glass=full'); // previews are off on glass-lite (TVs / this low-core sandbox)
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('Shift'); // a user activation (a remote press on a TV) — sound may play
  await expect(page.getByTestId('hero-preview')).toBeVisible({ timeout: 4000 });
  await expect(page.getByTestId('hero-preview')).toHaveAttribute('data-phase', 'on', { timeout: 4000 }); // shown once it really plays
  // round 10: Preview sound (on by default) after the reveal — the key press was the user activation — ramped in to the preview level,
  // which by default matches the player's own volume (Settings → Preview volume 'match', shared/previewVolume.ts); a fresh profile's
  // player is at full volume
  await expect.poll(() => page.getByTestId('hero-preview').locator('video').evaluate((v) => [(v as HTMLVideoElement).muted, Math.round((v as HTMLVideoElement).volume * 10) / 10]), { timeout: 3000 }).toEqual([false, 1]);
  await expect(page.getByTestId('hero-sound')).toHaveAttribute('aria-label', 'Mute preview');
  // focus goes down the page → the preview stops (on a row reached with the page still at its top it plays on: hero-under.spec.ts)
  for (let i = 0; i < 5 && (await page.evaluate(() => window.scrollY)) <= 8; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(600);
  }
  await expect(page.getByTestId('hero-preview')).toHaveCount(0);
  // round 11: back in the hero → it plays again (round 10 played once and never came back)
  for (let i = 0; i < 5 && !(await page.locator('.hero [data-focused="true"]').count()); i++) {
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(600);
  }
  await expect(page.getByTestId('hero-preview')).toHaveAttribute('data-phase', 'on', { timeout: 4000 });
});

// ---------- Settings → Connect TMDB, against a fake TMDB intercepted in the browser ----------
const V3 = '0123456789abcdef0123456789abcdef';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const movie = (id: number, title: string, genre = 28) => ({ id, title, original_title: title, poster_path: `/p${id}.jpg`, backdrop_path: `/b${id}.jpg`, adult: false, overview: 'Placeholder overview from the fake TMDB.', release_date: '2025-05-01', genre_ids: [genre], original_language: 'en', popularity: 100, vote_count: 900, video: false, vote_average: 7.2 });
const tv = (id: number, name: string, genre = 18) => ({ id, name, original_name: name, poster_path: `/p${id}.jpg`, backdrop_path: `/b${id}.jpg`, overview: 'Placeholder.', first_air_date: '2024-02-01', genre_ids: [genre], origin_country: ['US'], original_language: 'en', popularity: 80, vote_count: 400, vote_average: 7.9 });
const page1 = <T,>(results: T[]) => ({ page: 1, results, total_pages: 1, total_results: results.length });
let tmdbCalls: string[] = [];
async function fakeTmdb(route: Route) {
  const url = new URL(route.request().url());
  tmdbCalls.push(url.pathname + url.search);
  if (url.hostname === 'image.tmdb.org') return route.fulfill({ status: 200, contentType: 'image/png', body: png });
  if (url.searchParams.get('api_key') !== V3) return route.fulfill({ status: 401, json: { status_message: 'Invalid API key' } });
  const p = url.pathname.replace(/^\/3/, '');
  const providers = { results: [{ provider_id: 3008, provider_name: 'Netflix', logo_path: '/n.png', display_priority: 1, display_priorities: {} }, { provider_id: 3384, provider_name: 'Max', logo_path: '/m.png', display_priority: 2, display_priorities: {} }] };
  if (p === '/configuration') return route.fulfill({ json: { images: {} } });
  if (p.startsWith('/watch/providers/')) return route.fulfill({ json: providers });
  if (p === '/trending/all/day') return route.fulfill({ json: page1(Array.from({ length: 12 }, (_, i) => ({ ...movie(700 + i, `Fake Trending ${i}`), media_type: 'movie' }))) });
  if (p === '/discover/movie' || p === '/discover/tv') {
    const prov = Number((url.searchParams.get('with_watch_providers') ?? '0').split('|')[0]);
    const g = Number((url.searchParams.get('with_genres') ?? '0').split('|')[0]);
    const pg = Number(url.searchParams.get('page') ?? 1);
    // a service's plain popularity list draws from a wider pool than the genre lists (as real catalogs do), so its
    // "Popular on" row has titles the categories didn't already show (round 8 diversity cap)
    const n = (i: number) => (prov + g * 3 + pg * 20 + i * 7) % (g ? 300 : 600);
    return route.fulfill({ json: page1(Array.from({ length: 20 }, (_, i) => (p === '/discover/movie' ? movie(10000 + n(i), `Fake Film ${n(i)}`, g || 28) : tv(20000 + n(i), `Fake Series ${n(i)}`, g || 18)))) });
  }
  if (p === '/search/movie' || p === '/search/tv' || p === '/search/multi') {
    const q = url.searchParams.get('query') ?? '';
    let id = 0;
    for (const ch of q) id = (id * 31 + ch.charCodeAt(0)) % 90000;
    const hit = p === '/search/tv' ? tv(30000 + id, q) : movie(30000 + id, q);
    return route.fulfill({ json: page1(p === '/search/multi' ? [{ ...hit, media_type: 'movie' }] : [hit]) });
  }
  const m = p.match(/^\/movie\/(\d+)$/);
  if (m) return route.fulfill({ json: { ...movie(Number(m[1]), `Fake Film ${m[1]}`), genres: [{ id: 28, name: 'Action' }], runtime: 101, tagline: '', spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }], production_companies: [{ id: 1, name: 'Fake Studio', logo_path: '', origin_country: 'US' }], credits: { id: 1, cast: [], crew: [] }, images: { id: 1, backdrops: [], posters: [], logos: [{ file_path: '/logo.png', iso_639_1: 'en', vote_average: 5, aspect_ratio: 3, height: 100, width: 300, vote_count: 1 }] }, videos: { id: 1, results: [] }, release_dates: { id: 1, results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'PG-13', descriptors: [], iso_639_1: '', note: '', release_date: '2025-05-01', type: 3 }] }] }, recommendations: page1([]) } });
  return route.fulfill({ status: 404, json: {} });
}

test('Settings → Connect TMDB: key stays in this browser; rows, art and service pages come from TMDB (fake)', async ({ page }) => {
  tmdbCalls = [];
  await page.route(/https:\/\/(api|image)\.themoviedb\.org\/.*|https:\/\/image\.tmdb\.org\/.*/, fakeTmdb);
  await signIn(page);
  await page.goto('/settings/demo');
  await page.getByTestId('tmdb-key').fill('not-a-key');
  await page.getByTestId('tmdb-connect-btn').click();
  await expect(page.getByTestId('tmdb-error')).toContainText('doesn’t look like');
  await page.getByTestId('tmdb-key').fill(V3);
  await page.getByTestId('tmdb-connect-btn').click();
  await expect(page.getByTestId('tmdb-connect')).toContainText('Connected');
  expect(await page.evaluate(() => localStorage.getItem('evsiu.cinema.tmdbKey'))).toBe(JSON.stringify(V3));
  await page.goto('/');
  await expect(page.getByTestId('row-top10-all')).toBeVisible(); // fused across Netflix + Max
  await expect(page.getByTestId('row-svc-max')).toBeVisible();
  await expect(page.getByTestId('attribution')).toContainText('not endorsed or certified by TMDB');
  await expect(page.getByTestId('attribution')).toContainText('JustWatch');
  await page.getByTestId('row-svc-max').scrollIntoViewIfNeeded();
  await expect
    .poll(() => page.locator('[data-testid="row-svc-max"] img').evaluateAll((els) => els.some((e) => (e as HTMLImageElement).src.startsWith('https://image.tmdb.org/t/p/'))), { timeout: 8000 })
    .toBe(true);
  // discover asks TMDB per service with the region and flatrate monetization
  expect(tmdbCalls.some((c) => c.startsWith('/3/discover/movie') && c.includes('with_watch_providers=3384') && c.includes('watch_region=US'))).toBe(true);
  // a service the snapshot couldn't show now works
  await page.goto('/service/max');
  await expect(page.getByTestId('row-max-top10')).toBeVisible();
  // TMDB title page with a logo
  const first = page.locator('[data-testid="row-max-top10"] [data-testid^="top10-"]').first();
  await first.click();
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.locator('.title-logo img')).toBeVisible();
  // disconnecting removes the key
  await page.goto('/settings/demo');
  await page.getByTestId('tmdb-disconnect').click();
  expect(await page.evaluate(() => localStorage.getItem('evsiu.cinema.tmdbKey'))).toBe('null');
});
