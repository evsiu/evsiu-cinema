import { expect, test, type Page } from '@playwright/test';
import { loadFresh, reload } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('Customize hides an overview section and the choice survives a reload', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await page.getByTestId('league-nba').click();
  await expect(page.getByTestId('league-page')).toBeVisible();
  await expect(page.getByTestId('mini-table')).toBeVisible();
  await page.getByTestId('customize-toggle').click();
  await expect(page.getByTestId('customize-panel')).toBeVisible();
  await page.getByTestId('customize-standings').click();
  await expect(page.getByTestId('mini-table')).toHaveCount(0);
  await reload(page);
  await expect(page.getByTestId('league-page')).toBeVisible();
  await expect(page.getByTestId('mini-table')).toHaveCount(0);
  await page.getByTestId('customize-toggle').click();
  await page.getByTestId('customize-standings').click();
  await expect(page.getByTestId('mini-table')).toBeVisible();
});
