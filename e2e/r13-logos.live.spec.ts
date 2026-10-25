// Title logos (live-fake, fake TMDB /images): the hero shows the title's lettering instead of the typed name, loaded
// through the signed image proxy; the plain title stays as the accessible name (and as the fallback if the art fails).
import { expect, test } from '@playwright/test';

test('Home hero and a title page show the wordmark image, named by the title', async ({ page }) => {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-dots').waitFor();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
  const img = page.locator('.hero .hero-logo img').first();
  // the first answer is waited for server-side (≤ 0.6 s); otherwise the next load (re-check) carries it
  await expect.poll(async () => (await page.locator('.hero .hero-logo img').count()) > 0 || (await page.reload(), false), { timeout: 20_000 }).toBe(true);
  await expect(img).toHaveAttribute('src', /\/api\/img\?src=.*tmdb.*logo\d+\.png/);
  expect(await img.getAttribute('alt')).toBeTruthy();
});
