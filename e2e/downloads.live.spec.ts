// Downloads & offline (live-fake): save a title on this device, then play it with the network gone.
// The fake Jellyfin serves a small MP4 (direct play), so this exercises the licence API, the Cache API store, the
// service worker's /_dl/ route with Range, the Downloads page and the offline player.
import { expect, test, type Page } from '@playwright/test';
import { reload } from './support/reload';
import { reach } from './support/gone';

test.describe.configure({ mode: 'serial' });
// the suite blocks service workers by default; offline playback needs one
test.use({ serviceWorkers: 'allow' });

async function signIn(page: Page, base = '') {
  await page.goto(`${base}/profiles`);
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test('download a movie, play it offline, delete it', async ({ page, context, baseURL }) => {
  const server = await reach(context, baseURL!, process.env.RELAY === '1' || undefined);
  // the browser's storage quota follows the machine's free disk (a CI runner has about 1 GB): this spec is about the download,
  // not the space check (tests/unit covers plan.ts), so the device reports room for the plan's estimate
  await context.addInitScript(() => {
    const st = navigator.storage as unknown as { estimate?: () => Promise<{ usage?: number; quota?: number }> } | undefined;
    const real = st?.estimate?.bind(st);
    if (st && real) st.estimate = async () => ({ ...(await real()), quota: 50 * 1024 ** 3 });
  });
  await signIn(page, server.base);
  await page.goto(`${server.base}/title/movie/tmdb-movie-900001`);
  await page.getByTestId('title-download').click(); // the Download button on the movie page (no longer inside the ... menu)
  await page.getByTestId('dl-q-small').click();
  // Start is offered once the device's free space has been read (a slow runner clicked it while it was still disabled and the sheet stayed open)
  const start = page.getByTestId('dl-start');
  await expect(start, `Start download: ${await start.getAttribute('aria-label').catch(() => '')}`).not.toHaveClass(/\bdisabled\b/, { timeout: 15_000 });
  await start.click();
  await expect(page.locator('.dl-panel')).toHaveCount(0);

  await page.waitForTimeout(2500);
  await page.getByTestId('tab-downloads').click(); // in-app: a full reload would stop the download
  const item = page.locator('.dl-item').first();
  await expect(item).toBeVisible();
  await expect(item.locator('.dl-state')).toContainText(/Watch within 1\d days/, { timeout: 60_000 });

  // network gone: the list and the file still work
  await server.gone();
  await reload(page);
  await expect(page.getByTestId('offline-app')).toBeVisible({ timeout: 45_000 });
  await page.locator('[data-testid^="download-play-"]').first().click();
  const v = page.getByTestId('offline-player').locator('video');
  await expect(v).toBeVisible();
  await expect.poll(async () => v.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  await expect.poll(async () => v.evaluate((el: HTMLVideoElement) => el.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.2);
  await page.getByTestId('offline-close').click();
  // the first Play started the short clock (the offline list says so)
  await expect(page.locator('.dl-state').first()).toContainText(/Leaves in/);

  // back online: the app replaces the offline screen by itself
  await server.back();
  await expect(page.getByTestId('downloads-page')).toBeVisible({ timeout: 60_000 });

  // delete
  await page.locator('[data-testid^="download-delete-"]').first().click();
  await page.getByTestId('download-delete-confirm').click();
  await expect(page.getByTestId('downloads-empty')).toBeVisible();
  // the row goes first and its pieces right after it (engine.ts, wipe), so they are waited for: every one of them has to go
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('evsiu-dl-v1')).keys()).length), { timeout: 10_000, message: 'pieces of the deleted film still stored' }).toBe(0);
});
