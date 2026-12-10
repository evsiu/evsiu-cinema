// Settings > Ads > Your ads against the real server (live-fake): a video uploaded in parts through LiveSource -> BFF, converted by ffmpeg
// into an MP4 every screen plays, listed with its length and still, renamed, removed. The folder is left as it was found.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test('import a video, see it converted with its length and still, rename it, remove it', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  await page.goto('/settings');
  const ads = page.getByTestId('setting-ads');
  if (!/On/.test((await ads.textContent()) ?? '')) {
    await ads.click();
    await expect(ads).toContainText('On');
  }
  const lib = page.getByTestId('ad-library');
  await expect(lib).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('ad-file').setInputFiles({ name: 'Spring_promo.webm', mimeType: 'video/webm', buffer: readFileSync('web/public/media/demo-ad.webm') });
  const row = lib.getByTestId('ad-item-Spring promo');
  await expect(row).toBeVisible({ timeout: 120_000 });
  await expect(row).toContainText(/0:1[12]/); // its length, read from the converted file
  await expect.poll(() => row.locator('.ad-thumb img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth), { timeout: 15_000 }).toBeGreaterThan(100);
  // what every player gets: an H.264 + AAC MP4 with its codecs, so a browser can rule it out up front
  const list = await page.evaluate(async () => (await fetch('/api/ads')).json());
  expect(list).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Spring promo', type: 'video/mp4', codecs: expect.stringMatching(/^avc1\..+mp4a\.40\.2$/) })]));
  await row.getByTestId('ad-rename').click();
  await page.getByTestId('ad-name-input').fill('Volt Mobile');
  await page.getByTestId('ad-name-input').press('Enter');
  const renamed = lib.getByTestId('ad-item-Volt Mobile');
  await expect(renamed).toBeVisible();
  await renamed.getByTestId('ad-remove').click();
  await renamed.getByTestId('ad-remove').click();
  await expect(renamed).toHaveCount(0);
  expect(await page.evaluate(async () => (await (await fetch('/api/ads')).json()).length)).toBe(0);
  // ads back off, as the suite expects: wait for the (debounced) save to reach the server, or the next spec on this live-fake server
  // inherits ads On (the player tests on the same shard then failed)
  const saved = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('/api/settings') && (r.postDataJSON() as { settings?: { ads?: boolean } } | null)?.settings?.ads === false);
  await ads.click();
  await expect(ads).toContainText('Off');
  await saved;
});
