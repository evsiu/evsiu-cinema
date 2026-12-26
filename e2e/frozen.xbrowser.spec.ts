// A server that hangs (26 Dec 2026: the app inside a friend's server froze): it still accepts every connection and never answers, so nothing
// fails, everything just waits. The app must say it can't reach the server instead of staying blank, and carry on by itself once the server
// answers again. A small proxy in front of the real server code does the hanging, so this is a real silent socket, not a mocked fetch.
import { createServer, request, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { reload } from './support/reload';

const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 4321);

let hangs: (path: string) => boolean = () => false;
let held: ServerResponse[] = [];
let refuse = false;
let proxy: Server;
let url = '';

test.beforeAll(async () => {
  proxy = createServer((req, res) => {
    if (refuse) return void req.socket.destroy();
    if (hangs(req.url ?? '/')) return void held.push(res);
    const up = request({ host: '127.0.0.1', port: LIVE_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
test.beforeEach(() => {
  hangs = () => false;
  refuse = false;
  held = [];
});
test.afterEach(() => restart());
test.afterAll(() => {
  proxy.closeAllConnections();
  proxy.close();
});

/** the server is killed and starts again: every waiting connection breaks, nothing answers for `ms`, then all is well */
async function restart(ms = 0) {
  refuse = ms > 0;
  hangs = () => false;
  for (const r of held.splice(0)) r.destroy();
  if (ms) await new Promise((r) => setTimeout(r, ms));
  refuse = false;
}
const picker = (page: Page) => page.getByTestId('profile-edison');

test('opened while the server hangs: it says so, and opens by itself when the server is back', async ({ page }) => {
  hangs = (p) => p.startsWith('/api/') || p.startsWith('/healthz');
  await page.goto(url);
  await expect(page.getByTestId('boot-reconnecting')).toBeVisible();
  await restart(3000);
  await expect(picker(page)).toBeVisible({ timeout: 30_000 });
});

async function openHome(page: Page) {
  await page.goto(url);
  await picker(page).click();
  await expect(page.getByTestId('home').or(page.getByTestId('pin-password'))).toBeVisible();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}
/** in-app navigation, the way a tap goes through the router */
const go = (page: Page, to: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, to);

test('the server hangs while the app is open: it says so, and the page loads by itself when the server is back', async ({ page }) => {
  await openHome(page);
  // the page's script is here already: only its data is missing
  await go(page, '/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-play')).toBeVisible();
  hangs = () => true;
  await go(page, '/title/movie/tmdb-movie-900002');
  await expect(page.getByTestId('server-silent')).toBeVisible({ timeout: 25_000 });
  // longer than the app's own retries last: the page has given up by then, and still comes back alone
  await restart(20_000);
  await expect(page.getByTestId('title-page')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('server-silent')).toHaveCount(0);
  await expect(page.getByTestId('error-note')).toHaveCount(0);
});

test('a page opened for the first time while the server hangs, its script included: no dead browser page, it opens by itself', async ({ page }) => {
  await openHome(page);
  hangs = () => true;
  await go(page, '/title/movie/tmdb-movie-900001');
  await page.waitForTimeout(5000);
  await restart(6000);
  await expect(page.getByTestId('title-play')).toBeVisible({ timeout: 40_000 });
});

// Installed on a phone or computer, or opened before in this browser: the app's own saved copy starts when the server says nothing.
test.describe('with the saved copy', () => {
  test.use({ serviceWorkers: 'allow' });
  test('everything hangs, the page itself too: the saved copy opens, says so, and carries on', async ({ page }) => {
    await page.goto(url);
    await expect(picker(page)).toBeVisible();
    const saved = await page.evaluate(async () => {
      if (!window.isSecureContext || !('serviceWorker' in navigator)) return false;
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      return true;
    });
    test.skip(!saved, 'this browser keeps no saved copy here');
    // the second visit goes through the worker, which keeps the page and its files
    await reload(page);
    await expect(picker(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await reload(page);
    await expect(picker(page)).toBeVisible();
    hangs = () => true;
    // (by an empty page first, as support/reload.ts: Playwright's Firefox loses touch with a page reloaded under a worker)
    const here = page.url();
    await page.goto('about:blank');
    await page.goto(here, { waitUntil: 'commit' });
    await expect(page.getByTestId('boot-reconnecting')).toBeVisible({ timeout: 30_000 });
    await restart(3000);
    await expect(picker(page)).toBeVisible({ timeout: 40_000 });
  });
});
