// Round 35: going back from a playing video docks it as a floating mini player that keeps playing; expand returns, close ends it.
import { expect, test, type Page } from '@playwright/test';
import { waitForPlayback } from './support/player';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const time = (page: Page) => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);

test('leaving a playing video docks it; it keeps playing; expand and close work', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1100 });
  await signIn(page);
  await page.goto('/search');
  // the page must be up first: a Search page still mounting writes its own URL (replaceState) over the push below
  await expect(page.getByTestId('search-page')).toBeVisible();
  // in-app navigation (one document), the way a tap on Play moves through the router
  await page.evaluate(() => { history.pushState({}, '', '/play/s-orbit?episode=s-orbit-s2e6&restart=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await waitForPlayback(page, 0.5);
  await page.goBack();
  const mini = page.getByTestId('mini-player');
  await expect(mini).toBeVisible();
  const box = await mini.boundingBox();
  expect(box!.width).toBeLessThan(400);
  expect(box!.y).toBeGreaterThan(300); // down in the corner, not full screen
  const t0 = await time(page);
  await page.waitForTimeout(1500);
  expect(await time(page)).toBeGreaterThan(t0); // still playing while browsing
  await page.getByTestId('mini-playpause').click({ force: true });
  await expect.poll(() => page.evaluate(() => document.querySelector('video')!.paused)).toBe(true);
  await page.getByTestId('mini-expand').click({ force: true });
  await expect(page).toHaveURL(/\/play\/s-orbit/);
  await expect(page.getByTestId('mini-player')).toHaveCount(0);
  await expect(page.getByTestId('video-player')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('mini-player')).toBeVisible();
  await page.getByTestId('mini-close').click({ force: true });
  await expect(page.getByTestId('mini-player')).toHaveCount(0);
  await expect(page.locator('video')).toHaveCount(0);
});
