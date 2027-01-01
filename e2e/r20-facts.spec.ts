// Round 20 (mock project): the title page's TMDB facts — rating, status / next-episode line, facts block, keyword chips that
// search the catalog, and the teasers / clips shelf that opens a video.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-1').waitFor({ timeout: 1500 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('a movie page: score, facts, keywords that search, a teaser that opens', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-tessellate?mockSpeed=6');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByTestId('title-score')).toContainText('★');
  await expect(page.getByTestId('title-facts')).toContainText('Original language');
  await expect(page.getByTestId('title-facts')).toContainText('United States of America');
  await expect(page.getByTestId('section-videos')).toBeVisible();
  await page.getByTestId('video-aqz-KE-bpKQ').click();
  await expect(page.getByTestId('trailer-overlay')).toBeVisible();
  await page.getByTestId('trailer-close').click();
  await expect(page.getByTestId('trailer-overlay')).toHaveCount(0);
  // deleted scenes have a shelf of their own
  await expect(page.getByTestId('section-extras').getByRole('heading')).toHaveText('Deleted Scenes & Extras');
  await page.getByTestId('video-eRsGyueVLvQ').click();
  await expect(page.getByTestId('trailer-overlay')).toBeVisible();
  await page.getByTestId('trailer-close').click();
  await expect(page.getByTestId('trailer-overlay')).toHaveCount(0);
  const kw = page.getByTestId('title-keywords').locator('.chip').first();
  const word = (await kw.textContent())!.trim();
  await kw.click();
  await expect(page).toHaveURL(new RegExp(`/search\\?q=${encodeURIComponent(word)}`));
});
