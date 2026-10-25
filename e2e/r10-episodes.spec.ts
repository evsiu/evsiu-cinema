// Round 16: no Get / download step. Tapping any episode (on the NAS or not) plays it: an On-demand one goes straight to
// the Preparing screen. Plus: a chunk from an older build is a real 404 (never index.html), so the app can reload itself.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('episodes: no Get buttons or sheet; tapping an episode goes to the player', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling');
  for (const id of ['title-get', 'title-get-season', 'episode-sheet']) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId('title-play')).toHaveAttribute('data-focused', 'true');
  await page.getByTestId('episode-1-2').click();
  await expect(page).toHaveURL(/\/play\//);
  await expect(page.getByTestId('get-confirm')).toHaveCount(0);
  await expect(page.getByTestId('prepare')).not.toContainText(/download|get this|get season/i);
});

test('a hashed asset from an older build is a 404, not index.html', async ({ page }) => {
  const r = await page.request.get('/assets/index-OLDBUILD.js');
  expect(r.status()).toBe(404);
  expect(r.headers()['content-type']).not.toContain('text/html');
});
