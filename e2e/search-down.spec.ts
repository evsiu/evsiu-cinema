// Search itself is down (every indexer paused, as on 23 and 26 Dec 2026): a title that would have to be fetched says so before
// anyone presses Play; with search working, or for a title in the library, there is nothing to say.
import { expect, test } from '@playwright/test';

for (const layout of ['', '&layout=tv']) {
  test(`a title that can't be fetched says search is down${layout ? ' (TV)' : ''}`, async ({ page }) => {
    const q = `mockSpeed=6&fx=off${layout}`;
    await page.goto(`/profiles?${q}`);
    await page.getByTestId('profile-edison').click();
    await page.waitForSelector('[data-testid="home"]', { timeout: 20000 });
    const open = async (where: string, extra: string) => {
      await page.goto(`/browse?kind=movie&where=${where}&${q}${extra}`);
      await page.locator('[data-testid^="card-"]').first().click();
      await expect(page.getByTestId('title-page')).toBeVisible();
    };
    await open('ondemand', '&mockProwlarr=paused');
    await expect(page.getByTestId('title-search-down')).toContainText('Search is down');
    await page.screenshot({ path: test.info().outputPath('search-down.png') });
    await open('ondemand', '');
    await expect(page.getByTestId('title-play')).toBeVisible();
    await expect(page.getByTestId('title-search-down')).toHaveCount(0);
  });
}
