// Round 16: the player's Quality picker (mock): switch at the current position, cap the bitrate, keep the choice.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const pos = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test('player Quality button: 720p restarts at the same spot with a lower bitrate; the choice shows as selected', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(() => pos(page), { timeout: 30_000 }).toBeGreaterThan(2);
  const bitrate = () => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { session: { bitrateMbps?: number } } }).__evsiuPlayer?.session.bitrateMbps ?? 0);
  const before = await bitrate();
  await page.getByTestId('vp-more').click();
  await page.getByTestId('vp-quality').click();
  await expect(page.getByTestId('quality-panel')).toBeVisible();
  await expect(page.getByTestId('quality-auto')).toHaveClass(/on/);
  const t0 = await pos(page);
  await page.getByTestId('quality-720p').click();
  await expect(page.getByTestId('quality-panel')).toBeHidden();
  await expect.poll(() => bitrate()).toBeLessThanOrEqual(8);
  expect(before).toBeGreaterThan(8);
  await expect.poll(() => pos(page), { timeout: 15_000 }).toBeGreaterThan(t0 - 1);
  await page.getByTestId('vp-more').click();
  await page.getByTestId('vp-quality').click();
  await expect(page.getByTestId('quality-720p')).toHaveClass(/on/);
});

test('title page: quality chips change the saved streaming quality', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await expect(page.getByTestId('title-quality-auto')).toHaveClass(/on/);
  await page.getByTestId('title-quality-720p').click();
  await expect(page.getByTestId('title-quality-720p')).toHaveClass(/on/);
  await page.reload();
  await expect(page.getByTestId('title-quality-720p')).toHaveClass(/on/);
});
