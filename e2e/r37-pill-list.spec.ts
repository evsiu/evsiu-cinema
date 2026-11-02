import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('league chips open the list of live / today games and a row opens the game', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await page.getByTestId('league-nba').click();
  await expect(page.getByTestId('league-page')).toBeVisible();
  const today = page.getByTestId('pill-today');
  test.skip(!(await today.count()), 'no games today in the mock data');
  await today.click();
  const list = page.getByTestId('pill-list');
  await expect(list).toBeVisible();
  expect(await list.locator('li').count()).toBeGreaterThan(0);
  await list.locator('li').first().click();
  await expect(page).toHaveURL(/\/sports\/game\//);
});
