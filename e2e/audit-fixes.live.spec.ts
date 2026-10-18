// Audit fixes (2026-10-17) against the real BFF (MODE=live, fake Jellyfin + Seerr): no endless title polling for an
// On-demand title, the Trailer button only for a known trailer (YouTube in a full-screen overlay), Cancel notify
// me, errors that used to be silent (Live TV, Search, Up Next), Downloads in live mode, the PIN pad's OK.
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, viaPad = false) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-dots').waitFor();
  if (await page.getByTestId('pin-password').count()) {
    if (viaPad) {
      // the Jellyfin password typed on the pad: its length isn't known, so OK submits (no auto-submit at 4)
      await page.getByTestId('pin-use-pad').click();
      for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
      await expect(page.getByTestId('home')).toHaveCount(0);
      await page.getByTestId('pin-ok').click();
    } else {
      await page.getByTestId('pin-password').fill('1234');
      await page.getByTestId('pin-password-go').click();
    }
  } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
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
  await signIn(page, true);
});

test('an On-demand title page is not polled (it used to refetch every 3 s forever)', async ({ page }) => {
  await signIn(page);
  await patchTitle(page, 'tmdb-movie-900996', { id: 'tmdb-movie-900996', availability: { state: 'ondemand' }, lanes: undefined });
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
  await expect(page.getByTestId('trailer-frame')).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/Official001\?autoplay=1&controls=1/);
  await expect(page).toHaveURL(/\/title\/movie\/tmdb-movie-900994$/); // not the player, no 404 toast
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trailer-overlay')).toHaveCount(0);
  await expect(page.getByTestId('title-page')).toBeVisible();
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
  await page.route('**/api/live?*', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Live TV unavailable (Jellyfin answered 500)', code: 'live_unavailable' }) }));
  await page.goto('/live');
  await expect(page.getByTestId('live-unavailable')).toBeVisible();
  await expect(page.getByTestId('live-no-channels')).toHaveCount(0);
  await page.unroute('**/api/live?*');
  await page.getByTestId('live-retry').click();
  await expect(page.getByTestId('live-unavailable')).toHaveCount(0);

  // Search: an inline error with Retry instead of an empty page
  let failSearch = true;
  await page.route('**/api/search?*', (r) => (failSearch ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Seerr is down' }) }) : r.continue()));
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
  await expect(page.locator('.toast').filter({ hasText: /Couldn’t remove .* from Up Next — Jellyfin said no/ })).toBeVisible();
  await expect(page.getByTestId('remove-continue')).toBeVisible();
});

test('live mode has no offline downloads: no Downloads entry, and /downloads explains what Get does', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByTestId('open-downloads')).toHaveCount(0);
  await page.goto('/downloads');
  await expect(page.getByTestId('downloads-live')).toContainText('saved to your NAS');
});
