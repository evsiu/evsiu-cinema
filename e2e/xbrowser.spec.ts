// Cross-browser smoke: Firefox, WebKit (desktop Safari), iPhone Safari, Android Chrome. Sign in as a guest,
// reach Home, open a title and the search page. Run with: npx playwright test --project=firefox --project=webkit --project=iphone --project=pixel
import { expect, test } from '@playwright/test';

test('guest signs in, opens a title and searches', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/title/movie/m-tangram?mockSpeed=12');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await page.goto('/search?q=tan');
  await expect(page.locator('body')).toContainText(/Tangram/i);
  expect(errors).toEqual([]);
});
