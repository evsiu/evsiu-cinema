// Round 30: your own ads (mock: one demo ad) and the player registering itself as a media player.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('ads off: playback starts with no ad; the OS media session is registered', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect(page.getByTestId('video')).toBeVisible();
  await expect(page.getByTestId('ad-break')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.mediaSession?.metadata?.title ?? ''), { timeout: 20_000 }).not.toBe('');
  await expect.poll(() => page.evaluate(() => navigator.mediaSession?.playbackState), { timeout: 20_000 }).toBe('playing');
});

test('ads on: a pre-roll with a counter plays first, then the title starts', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/ads');
  await page.getByTestId('setting-ads').click(); // Off → On
  await page.goto('/play/m-glasshouse?restart=1');
  await expect(page.getByTestId('ad-break')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('ad-counter')).toContainText(/Ad · \d+:\d\d/);
  // the title waits behind the ad
  expect(await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.screenshot({ path: 'test-results/shots/r30-ad.png' });
  await expect(page.getByTestId('ad-skip')).toBeVisible({ timeout: 15_000 }); // skippable after 5 s
  await page.getByTestId('ad-skip').click();
  await expect(page.getByTestId('ad-break')).toHaveCount(0);
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused), { timeout: 20_000 }).toBe(true);
});

test('live channel: no ad on tuning in (nor by the clock); the channel plays at once', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/ads');
  await page.getByTestId('setting-ads').click();
  await page.goto('/live/channels');
  await page.locator('.channel-tile').first().click();
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20_000 }).toBe(true);
  // the pre-roll used to cover the first seconds: nothing may cover them now
  await expect(page.getByTestId('ad-break')).toHaveCount(0);
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('ad-break')).toHaveCount(0);
  expect(await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});
