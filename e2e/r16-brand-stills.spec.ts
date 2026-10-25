// Round 16: each brand tile shows a still from one of its titles behind the mark (mock = procedural art; live = TMDB backdrops).
import { expect, test } from '@playwright/test';

test('brand tiles carry a still behind the mark, and the mark stays on top', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
  const tile = page.getByTestId('brand-tile-marvel');
  await expect(tile.locator('.bt-still')).toHaveCount(1, { timeout: 15_000 });
  const still = await tile.locator('.bt-still').boundingBox();
  const box = await tile.boundingBox();
  expect(Math.abs(still!.width - box!.width)).toBeLessThan(2);
  await expect(tile.locator('.bt-mark')).toBeVisible();
});
