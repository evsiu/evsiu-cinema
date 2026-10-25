// Round 16: a brand with nothing to show yet (e.g. the demo has no Hulu data) lays out under the top bar, inside the gutter.
import { expect, test } from '@playwright/test';

test('empty brand page: note and way back sit below the top bar, inside the gutter', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/brand/hulu');
  const note = (await page.getByTestId('brand-note').boundingBox())!;
  const back = (await page.getByTestId('brand-back-home').boundingBox())!;
  expect(note.y).toBeGreaterThan(100);
  expect(note.x).toBeGreaterThan(40);
  expect(back.x).toBeGreaterThan(40);
});
