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
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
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

// An installed Samsung app runs the version its server has (tizen/boot.js, scripts/build-tizen.mjs): a server update is a TV update.
test('tizen: the installed app runs the server’s own version, and its own copy only when the server has none', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const startedFrom = () => page.evaluate(() => (window as unknown as { __evsiuStart?: string }).__evsiuStart ?? '');
  const apps = () => page.evaluate(() => [...document.scripts].map((s) => s.src).filter((s) => /\/assets\/app-/.test(s)));
  const start = `${baseURL}/tv/samsung/start.js`;

  // first run: nothing but the package, then the server's version as soon as the address is known
  await page.goto(file);
  await expect(page.getByTestId('server-setup')).toBeVisible();
  expect(await startedFrom()).toMatch(/^file:/);
  await page.getByTestId('server-url').fill(baseURL!);
  await page.getByTestId('server-connect').click();
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  expect(await startedFrom()).toBe(start);
  expect((await apps()).every((s) => s.startsWith(baseURL!))).toBe(true);
  // its look too: stylesheet and fonts came over (fonts are CORS-checked from a file:// page)
  expect(await page.evaluate(() => document.fonts.ready.then(() => [...document.fonts].filter((f) => f.status === 'loaded').length))).toBeGreaterThan(0);
  expect(await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'error').length)).toBe(0);

  // a server from before this answers the app shell (HTML) there: the packaged copy
  await page.route(start, (r) => r.fulfill({ status: 200, contentType: 'text/html', headers: { 'x-content-type-options': 'nosniff' }, body: '<!doctype html>' }));
  await page.reload();
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  expect(await startedFrom()).toMatch(/^file:/);
  await page.unroute(start);

  // a server that takes too long: the packaged copy, and the late answer doesn't start a second app
  await page.route(start, async (r) => {
    await new Promise((done) => setTimeout(done, 9000));
    await r.continue().catch(() => undefined);
  });
  await page.reload();
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  await page.waitForTimeout(4500);
  expect(await startedFrom()).toMatch(/^file:/);
  expect(await apps()).toHaveLength(1);
  await page.unroute(start);

  // a server that hangs (it takes every connection and never answers): the packaged copy says so, then opens once it is back
  let hung = true;
  await page.route(`${baseURL}/**`, (r) => (hung ? undefined : r.continue()));
  await page.reload({ waitUntil: 'commit' });
  await expect(page.getByTestId('server-silent')).toBeVisible({ timeout: 40_000 });
  hung = false;
  await expect(page.getByTestId('profile-edison')).toBeVisible({ timeout: 25_000 });
  await page.unroute(`${baseURL}/**`);

  // the server went away between start.js and the app: the packaged copy
  await page.route(/\/tv\/samsung\/assets\/app-/, (r) => r.abort());
  await page.reload();
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  expect(await startedFrom()).toMatch(/^file:/);
  expect(errors).toEqual([]);
});
