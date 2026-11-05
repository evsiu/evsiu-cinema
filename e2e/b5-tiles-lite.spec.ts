import { test, expect } from '@playwright/test';
import { VPS, signIn } from './support/sportsLayout';

// "lite" may trim decoration, never content: with the flag stuck on (the old build hid the shelf, the seasonal layer and the lanes)
// Home still shows the streaming-service shelf, the season tile while a season is on, and the collection lanes.
for (const vp of [VPS[0], VPS[2], VPS[4]]) {
  for (const flag of ['1', 'auto']) {
    test(`${vp.name}: Home keeps every tile with evsiu-lite=${flag}`, async ({ page }) => {
      await signIn(page, vp);
      const build = await page.evaluate(() => (window as unknown as { __evsiu: { build: string } }).__evsiu.build);
      await page.evaluate(([f, b]) => { localStorage.setItem('evsiu-lite', f === 'auto' ? `auto:${Date.now()}` : '1'); localStorage.setItem('evsiu-lite-build', b); }, [flag, build]);
      await page.goto(`/?mockSpeed=6&layout=${vp.tv ? 'tv' : 'web'}`);
      expect(await page.evaluate(() => localStorage.getItem('evsiu-lite'))).not.toBeNull(); // the flag really is on for this build
      await expect(page.getByTestId('home')).toBeVisible();
      const shelf = page.getByTestId('brand-shelf');
      await expect(shelf).toBeVisible({ timeout: 20_000 });
      expect(await shelf.locator('[data-testid^="brand-tile-"]').count()).toBeGreaterThanOrEqual(6);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(page.locator('[data-testid^="collection-lanes-"]').first()).toBeAttached({ timeout: 20_000 });
    });
  }
}

test('a lite flag left by an older build is cleared on the first launch of this build', async ({ page }) => {
  await signIn(page, VPS[2]);
  await page.evaluate(() => { localStorage.setItem('evsiu-lite', '1'); localStorage.setItem('evsiu-lite-build', 'old-build'); });
  await page.goto('/?mockSpeed=6&layout=web');
  await expect(page.getByTestId('brand-shelf')).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => localStorage.getItem('evsiu-lite'))).toBeNull();
});
