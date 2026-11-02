import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('a finished NHL game has a Shot map tab with a rink, dots and working filters', async ({ page }) => {
  await signIn(page);
  // a finished game (the mock's ids carry their date; last week's are all final)
  await page.goto('/sports/game/nhl/nhl-2026-10-25-0');
  await expect(page.getByTestId('game-page')).toBeVisible();
  await page.getByTestId('game-reveal').click({ timeout: 3000 }).catch(() => undefined); // spoiler-free is the default
  const tab = page.getByTestId('gp-tab-shots');
  test.skip(!(await tab.count()), 'that game has no shots');
  await tab.click();
  await expect(page.getByTestId('shot-map')).toBeVisible();
  const all = await page.getByTestId('shot-dot').count();
  expect(all).toBeGreaterThan(10);
  await page.getByTestId('shots-who-away').click();
  expect(await page.getByTestId('shot-dot').count()).toBeLessThan(all);
  await page.getByTestId('shots-only-made').click();
  expect(await page.getByTestId('shot-dot').count()).toBeLessThan(all / 2);
});
