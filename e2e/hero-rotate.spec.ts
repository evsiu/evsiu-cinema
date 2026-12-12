// The Home banner moves on by itself (Edison, 11 Dec 2026: "the top banners ... dont look like they [auto scroll] anymore"):
// with the TV's focus resting on its Play button and a preview playing, the next title still comes once the remote is idle.
import { expect, test } from '@playwright/test';

test('Home banner advances by itself with focus on its Play button (TV) and a preview playing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/?mockSpeed=6&layout=tv');
  await expect(page.getByTestId('hero-play')).toBeVisible();
  const label = async () => (await page.locator('.hero-img.in').first().getAttribute('src')) ?? '';
  const startSrc = await label();
  // no key presses from here: the banner must move on within the slide time + the preview hold (9 s .. 24 s) plus a check tick
  await expect.poll(label, { timeout: 45_000, intervals: [1000] }).not.toBe(startSrc);
});
