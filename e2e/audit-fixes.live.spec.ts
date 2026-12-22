// Audit fixes (2026-10-17) against the real BFF (MODE=live, fake Jellyfin + Seerr): no endless title polling for an
// On-demand title, the Trailer button only for a known trailer (YouTube in a full-screen overlay), Cancel notify
// me, errors that used to be silent (Live TV, Search, Up Next), no offline-downloads feature, the PIN pad's OK.
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
      await page.getByTestId('pin-password').fill('1234');
      await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the BFF's title answer, patched (On demand, a trailer, a pending notify …) */
async function patchTitle(page: Page, id: string, patch: Record<string, unknown>) {
  await page.route(new RegExp(`/api/title/movie/${id}(\\?|$)`), async (route) => {
    const res = await route.fetch();
    const j = await res.json();
    return route.fulfill({ json: { ...j, ...patch, user: { ...j.user, ...(patch.user as object) } } });
  });
}

test('PIN pad: a password of unknown length submits with OK', async ({ page }) => {
  await signIn(page);
});

test('an On-demand title page is not polled (it used to refetch every 3 s forever)', async ({ page }) => {
  await signIn(page);
  await patchTitle(page, 'tmdb-movie-900996', { id: 'tmdb-movie-900996', availability: { state: 'ondemand' }, lanes: undefined });
  // the page open 5 s asks for the film (dwell fetch): answered here, so the shared live-fake BFF starts no real fetch that
  // later tests see (live.spec's Ashfall then never showed "On demand" when it ran after this one in the same shard)
  await page.route('**/api/request', (r) => r.fulfill({ json: { titleId: 'tmdb-movie-900996', availability: { state: 'ondemand' } } }));
  const hits: string[] = [];
  page.on('request', (r) => new URL(r.url()).pathname === '/api/title/movie/tmdb-movie-900996' && hits.push(r.url()));
  await page.goto('/title/movie/tmdb-movie-900996');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await page.waitForTimeout(8000);
  expect(hits.length).toBe(1);
});

test('Trailer: no button without a known trailer; a YouTube trailer plays full screen in an overlay, Esc closes it', async ({ page }) => {
  await signIn(page);
  await page.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body>yt</body></html>' }));
  await patchTitle(page, 'tmdb-movie-900995', { id: 'tmdb-movie-900995', trailer: undefined, extras: [] });
  await page.goto('/title/movie/tmdb-movie-900995');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByTestId('title-trailer')).toHaveCount(0);
  await patchTitle(page, 'tmdb-movie-900994', { id: 'tmdb-movie-900994', trailer: { kind: 'youtube', key: 'Official001' }, extras: [] });
  await page.goto('/title/movie/tmdb-movie-900994');
  await page.getByTestId('title-trailer').click();
  await expect(page.getByTestId('trailer-overlay')).toBeVisible();
  // the BFF serves the whole video as one MP4 (the app's own <video>: the embed shows no picture on Fire TV)
  const vid = page.getByTestId('trailer-video');
  await expect(vid).toHaveAttribute('src', /\/api\/yt\/Official001\?t=/, { timeout: 20_000 });
  await expect.poll(() => vid.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.2);
  await expect(page).toHaveURL(/\/title\/movie\/tmdb-movie-900994$/); // not the player, no 404 toast
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trailer-overlay')).toHaveCount(0);
  await expect(page.getByTestId('title-page')).toBeVisible();
  // the server can't serve it: a browser falls back to the youtube-nocookie embed
  await page.route('**/api/yt/*/status*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ready: false, state: 'failed' }) }));
  await page.getByTestId('title-trailer').click();
  await expect(page.getByTestId('trailer-frame')).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/Official001\?autoplay=1&controls=1/);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trailer-overlay')).toHaveCount(0);
});

test('Trailer on a TV: the MP4 plays with a D-pad bar (play/pause focused first, Close on the right)', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signIn(page);
  await patchTitle(page, 'tmdb-movie-900992', { id: 'tmdb-movie-900992', trailer: { kind: 'youtube', key: 'Official001' }, extras: [] });
  await page.goto('/title/movie/tmdb-movie-900992?layout=tv');
  await page.getByTestId('title-trailer').click();
  const vid = page.getByTestId('trailer-video');
  await expect(vid).toHaveAttribute('src', /\/api\/yt\/Official001\?t=/, { timeout: 20_000 });
  expect(await vid.evaluate((v: HTMLVideoElement) => v.controls)).toBe(false);
  await expect(page.locator('[data-fk="TRAILER-play"]')).toHaveAttribute('data-focused', 'true', { timeout: 5000 });
  await expect.poll(() => vid.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.2);
  await page.keyboard.press('Enter');
  await expect.poll(() => vid.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-fk="TRAILER-close"]')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('trailer-overlay')).toHaveCount(0);
});

test('Cancel notify me on the title page: DELETE /api/notify/:id', async ({ page }) => {
  await signIn(page);
  await patchTitle(page, 'tmdb-movie-900993', { id: 'tmdb-movie-900993', availability: { state: 'ondemand' }, user: { notify: true } });
  await page.goto('/title/movie/tmdb-movie-900993');
  const del = page.waitForRequest((r) => r.method() === 'DELETE' && new URL(r.url()).pathname === '/api/notify/tmdb-movie-900993');
  await page.getByTestId('title-notify-cancel').click();
  await del;
  await expect(page.locator('.toast').filter({ hasText: 'We won’t notify you' })).toBeVisible();
});

test('errors say so: Live TV unavailable, Search with Retry, Remove from Up Next', async ({ page }) => {
  await signIn(page);
  // the guide failing is not "no channels"
  // the server stays down until Try again is pressed: the error shows while the page's 24 h request is still being retried, so a server that
  // is back before the press heals the page by itself and takes the button away under the click
  let liveDown = true;
  await page.route('**/api/live?*', (r) => !liveDown ? r.continue() : r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Live TV unavailable (Jellyfin answered 500)', code: 'live_unavailable' }) }));
  await page.goto('/live');
  await expect(page.getByTestId('live-unavailable')).toBeVisible();
  await expect(page.getByTestId('live-no-channels')).toHaveCount(0);
  await page.getByTestId('live-retry').click();
  liveDown = false;
  await expect(page.getByTestId('live-unavailable')).toHaveCount(0);

  // Search: an inline error with Retry instead of an empty page
  let failSearch = true;
  await page.route('**/api/search/page?*', (r) => (failSearch ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Seerr is down' }) }) : r.continue()));
  await page.goto('/search?q=meridian');
  await expect(page.getByTestId('search-error')).toContainText('Seerr is down');
  failSearch = false;
  await page.getByTestId('search-retry').click();
  await expect(page.getByTestId('search-error')).toHaveCount(0);
  await expect(page.getByTestId('top-hit')).toBeVisible();

  // Remove from Up Next failing: a toast, and the card stays (the menu too, so it can be tried again)
  await page.route('**/api/continue/*', (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Jellyfin said no' }) }) : r.continue()));
  await page.goto('/');
  const first = page.getByTestId('row-upnext').locator('[data-testid^="continue-"]').first();
  await first.hover();
  await first.locator('.card-more').click();
  await page.getByTestId('remove-continue').click();
  await expect(page.locator('.toast').filter({ hasText: /Couldn’t remove .* from Continue Watching — Jellyfin said no/ })).toBeVisible();
  // the layer closes once its action has run (Hold-Select layer); the card is still there and offers Remove again
  await expect(first).toBeVisible();
  await first.hover();
  await first.locator('.card-more').click();
  await expect(page.getByTestId('remove-continue')).toBeVisible();
});

test('Downloads is its own tab, not a Settings entry', async ({ page }) => {
  // the offline Downloads feature came back as a tab (pages/downloads.tsx; a Download button only on movie and show pages):
  // this used to check that /downloads was not a page, and passed only when it looked before the lazy page had drawn
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByTestId('open-downloads')).toHaveCount(0);
  await page.getByTestId('tab-downloads').click();
  await expect(page).toHaveURL(/\/downloads$/);
  await expect(page.getByTestId('downloads-page')).toBeVisible();
});
