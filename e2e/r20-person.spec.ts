// Round 20 (mock project): the person page's TMDB facts — life line with age, aliases, IMDb link.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-1').waitFor({ timeout: 1500 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('person page shows life line, aliases and IMDb link', async ({ page }) => {
  await signIn(page);
  await page.goto('/person/p-elias?mockSpeed=6');
  await expect(page.getByTestId('person-life')).toContainText('Born Mar 14, 1961');
  await expect(page.getByTestId('person-life')).toContainText('age');
  await expect(page.getByText('Also known as E. Thorne')).toBeVisible();
  await expect(page.getByRole('link', { name: 'IMDb' })).toHaveAttribute('href', /imdb\.com\/name\/nm0000002/);
});
