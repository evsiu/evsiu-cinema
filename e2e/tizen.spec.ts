// The packaged Samsung TV build (dist/tizen): a classic, non-module bundle lowered to Chromium 85, opened from
// file:// (module scripts would be blocked there), first-run server setup, refusal of a tunnel address, then the
// live BFF (fake upstreams) through CORS "null".
import { expect, test } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const TIZEN_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';
const file = pathToFileURL(resolve('dist/tizen/index.html')).href;

test.use({ userAgent: TIZEN_UA });

test('tizen: classic bundle from file:// → first-run server setup → refuses the tunnel → profiles from the LAN BFF', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(file);
  expect(await page.locator('script[type="module"]').count()).toBe(0); // classic scripts only
  await expect(page.getByTestId('server-setup')).toBeVisible();
  // pretend the address goes through Cloudflare: the BFF answers via=tunnel → setup refuses it
  await page.route('**/api/config', async (route) => {
    const res = await route.fetch({ headers: { ...route.request().headers(), 'cf-ray': '8abc-LAX' } });
    await route.fulfill({ response: res });
  });
  await page.getByTestId('server-url').fill(baseURL!);
  await page.getByTestId('server-connect').click();
  await expect(page.getByTestId('server-error')).toContainText('Cloudflare tunnel');
  await page.unroute('**/api/config');
  await page.getByTestId('server-connect').click();
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __evsiu: { mode: string } }).__evsiu.mode)).toBe('live');
  expect(await page.evaluate(() => localStorage.getItem('evsiu.server'))).toBe(baseURL);
  // the TV class is detected (Samsung UA) and images are asked for as WebP
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-dots').waitFor();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
  const img = await page.locator('img[src*="/api/img?"]').first().getAttribute('src');
  expect(img).toContain('f=webp');
  await page.screenshot({ path: 'test-results/screens/60-tizen-file-home-1080.png' });
  // round 6: the BFF is on another origin here (file:// page → http://<nas>), so the 600 ms dwell over Play on a Ready
  // title preconnects to it (the socket the crossorigin <video> will use)
  await page.evaluate(() => (location.hash = '#/title/movie/tmdb-movie-900001'));
  await expect(page.locator('[data-testid="title-play"][data-focused="true"]')).toBeVisible();
  await page.waitForTimeout(900);
  const origin = new URL(baseURL!).origin;
  expect(await page.evaluate(() => [...document.querySelectorAll('link[rel="preconnect"]')].map((l) => [(l as HTMLLinkElement).href.replace(/\/$/, ''), (l as HTMLLinkElement).crossOrigin]))).toContainEqual([origin, 'anonymous']);
  expect(errors).toEqual([]);
});
