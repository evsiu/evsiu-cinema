// Downloads & offline (live-fake): save a title on this device, then play it with the network gone.
// The fake Jellyfin serves a small MP4 (direct play), so this exercises the licence API, the Cache API store, the
// service worker's /_dl/ route with Range, the Downloads page and the offline player.
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test('download a movie, play it offline, delete it', async ({ page, context }) => {
  await signIn(page);
  page.on('response', (r) => /downloads|_dl|\/api\/play/.test(r.url()) && console.log('RESP', r.request().method(), r.status(), r.url().slice(0, 90)));
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text().slice(0, 200)));
  await page.goto('/title/movie/tmdb-movie-900001');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('title-download').click();
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();

  await page.waitForTimeout(2500);
  console.log('TOASTS', JSON.stringify(await page.locator('[class*=toast]').allInnerTexts()));
  await page.getByTestId('tab-downloads').click(); // in-app: a full reload would stop the download
  const item = page.locator('.dl-item').first();
  await expect(item).toBeVisible();
  await expect(item.locator('.dl-state')).toContainText(/Watch within 1\d days/, { timeout: 60_000 });

  // network gone: the list and the file still work
  console.log('SWREG', await page.evaluate(async () => { try { const r = await navigator.serviceWorker.register('/sw.js'); return 'ok ' + r.scope; } catch (e) { return 'ERR ' + (e as Error).message; } }));
  console.log('SWHEAD', JSON.stringify(await page.evaluate(async () => { const r = await fetch('/sw.js'); return [r.status, r.headers.get('content-type'), (await r.text()).slice(0, 40)]; })));
  console.log('SWSTATE', JSON.stringify(await page.evaluate(async () => ({ ctl: !!navigator.serviceWorker.controller, regs: (await navigator.serviceWorker.getRegistrations()).map((r) => r.active?.state), caches: await caches.keys() }))));
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  await page.locator('[data-testid^="download-play-"]').first().click();
  const v = page.getByTestId('offline-player').locator('video');
  await expect(v).toBeVisible();
  await expect.poll(async () => v.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  await expect.poll(async () => v.evaluate((el: HTMLVideoElement) => el.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.2);
  await context.setOffline(false);

  // the first Play started the short clock
  await page.getByTestId('offline-close').click();
  await expect(page.locator('.dl-state').first()).toContainText(/Leaves in/);

  // delete
  await page.locator('[data-testid^="download-delete-"]').first().click();
  await page.getByTestId('download-delete-confirm').click();
  await expect(page.getByTestId('downloads-empty')).toBeVisible();
  const left = await page.evaluate(async () => (await (await caches.open('evsiu-dl-v1')).keys()).length);
  expect(left).toBe(0);
});
