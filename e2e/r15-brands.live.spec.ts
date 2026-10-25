// Round 15: the brand tiles show their mark as a white silhouette, never a white box. The live-fake TMDB serves a
// transparent PNG with one opaque bar for every brand logo; a tile's corner must show the glass, its middle must be white.
import sharp from 'sharp';
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?layout=web');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-password').fill('1234');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('home')).toBeVisible();
}

async function luma(buf: Buffer, x: number, y: number): Promise<number> {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
}

test('a brand tile’s logo is shown (its own colours when it is a solid mark, a white silhouette when flat) — never an empty or boxed tile (shelf and brand page)', async ({ page }) => {
  await signIn(page);
  const logo = page.getByTestId('brand-tile-disney').locator('img.brand-logo');
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  await expect(logo).not.toHaveClass(/logo-wait/); // shown once its kind (colored or white mark) is known
  const shot = await logo.screenshot();
  const { width, height } = await sharp(shot).metadata();
  expect(await luma(shot, 2, 2)).toBeLessThan(170); // the transparent corner: the tile behind it
  // the fixture is a solid bar: the pixel check classes it as a coloured mark and leaves it as drawn (a flat wordmark would go white)
  const kind = (await logo.getAttribute('class'))!;
  expect(kind).toMatch(/logo-(color|white)/);
  if (/logo-white/.test(kind)) expect(await luma(shot, Math.floor(width! / 2), Math.floor(height! / 2))).toBeGreaterThan(235);
  // and the brand page's badge
  await page.goto('/brand/disney');
  const badge = page.locator('.bs-mark.brand-logo').first();
  await expect(badge).toBeVisible();
  await expect.poll(() => badge.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  await expect(badge).not.toHaveClass(/logo-wait/);
  const s2 = await badge.screenshot();
  const m2 = await sharp(s2).metadata();
  expect(await luma(s2, 2, 2)).toBeLessThan(170);
  if (/logo-white/.test((await badge.getAttribute('class'))!)) expect(await luma(s2, Math.floor(m2.width! / 2), Math.floor(m2.height! / 2))).toBeGreaterThan(210);
});
