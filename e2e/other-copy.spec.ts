import { test, expect, type Page } from '@playwright/test';

async function openMenu(page: Page) {
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('actions-menu')).toBeVisible();
}

// 26 Dec 2026: a friend's Naruto came as a French copy with nothing in English. The menu offers another copy only then.
test('Get another copy: only when nothing is in your language, then says what it is doing', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await openMenu(page); // the copy has English and Spanish
  await expect(page.getByTestId('menu-mylist')).toBeVisible();
  await expect(page.getByTestId('menu-other-copy')).toHaveCount(0);

  await page.goto('/settings/language');
  await page.getByTestId('setting-defaultAudioLang').click();
  await page.getByTestId('pick-defaultAudioLang-fr').click();
  await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('French');
  await openMenu(page);
  const row = page.getByTestId('menu-other-copy');
  await expect(row).toHaveText('Get another copy');
  await row.click();
  await expect(row).toHaveText('Looking for another copy');
  await expect(row).toHaveText('Another copy is on its way', { timeout: 20_000 });
});
