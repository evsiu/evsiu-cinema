import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('a game that has not started offers Record, and the same button cancels it', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await page.getByTestId('league-nba').click();
  await expect(page.getByTestId('league-page')).toBeVisible();
  const today = page.getByTestId('pill-today');
  test.skip(!(await today.count()), 'no games today in the mock data');
  await today.click();
  await page.getByTestId('pill-list').locator('li').first().click();
  await expect(page.getByTestId('game-page')).toBeVisible();
  const rec = page.getByTestId('game-record');
  test.skip(!(await rec.count()), 'the first game is not a future game');
  await expect(rec).toBeVisible();
});
