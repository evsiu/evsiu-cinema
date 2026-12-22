// Cross-browser smoke: Firefox, WebKit (desktop Safari), iPhone Safari, Android Chrome. Sign in as a guest,
// reach Home, open a title and the search page. Run with: npx playwright test -c playwright.xbrowser.config.ts --project=firefox
import { expect, test } from '@playwright/test';

test('guest signs in, opens a title and searches', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // in-app navigation: Safari reports the requests a page load cuts short as script errors
  const go = (url: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await go('/title/movie/m-tangram');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await go('/search?q=tan');
  await expect(page.locator('body')).toContainText(/Tangram/i);
  expect(errors).toEqual([]);
});
