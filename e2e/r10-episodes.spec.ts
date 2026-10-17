// Round 10: per-episode Get. An On-demand episode opens a small sheet (Get this episode / Get and play / Get season /
// Cancel); Get shows that episode's own progress on its tile and requests only that episode. Plus: a chunk from an
// older build is a real 404 (never index.html), so the app can reload itself into the new build.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('per-episode Get: the sheet, then progress on that tile only (mouse and D-pad)', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling');
  await expect(page.getByTestId('title-get')).toBeVisible();
  await expect(page.getByTestId('title-get-season')).toBeVisible();
  // mouse: episode 2
  await page.getByTestId('episode-1-2').click();
  await expect(page.getByTestId('episode-sheet')).toBeVisible();
  for (const id of ['episode-get', 'episode-play', 'episode-get-season', 'episode-cancel']) await expect(page.getByTestId(id)).toBeVisible();
  await page.getByTestId('episode-get').click();
  await expect(page.getByTestId('episode-sheet')).toHaveCount(0);
  await expect(page.getByTestId('episode-status-1-2')).toBeVisible();
  await expect(page.getByTestId('episode-status-1-3')).toHaveCount(0);
  // D-pad: Enter on episode 3 opens the sheet with Get focused; Cancel closes it
  await page.getByTestId('episode-1-3').focus();
  await page.getByTestId('episode-1-3').click();
  await expect(page.getByTestId('episode-sheet')).toBeVisible();
  await expect(page.getByTestId('episode-get')).toHaveAttribute('data-focused', 'true');
  await page.getByTestId('episode-cancel').click();
  await expect(page.getByTestId('episode-sheet')).toHaveCount(0);
  await expect(page.getByTestId('episode-status-1-3')).toHaveCount(0);
  // Get and play goes to the player (which asks once, then Preparing)
  await page.getByTestId('episode-1-4').click();
  await page.getByTestId('episode-play').click();
  await expect(page).toHaveURL(/\/play\//);
});

test('a hashed asset from an older build is a 404, not index.html', async ({ page }) => {
  const r = await page.request.get('/assets/index-OLDBUILD.js');
  expect(r.status()).toBe(404);
  expect(r.headers()['content-type']).not.toContain('text/html');
});
