// LG webOS app (clients/webos): the launcher from file:// asks for the server, then frames the server's own web app (so the TV always
// runs what the NAS serves). Checks: the server screen refuses a dead address; the app shell may be framed by the file:// launcher (CSP
// frame-ancestors file:); the web app knows it runs in the LG app (TV layout, glass-lite); Back on the profile picker and a second
// Back on Home close the app; Settings > Server address returns to the launcher; LG's Pause key (19) never moves the focus up; a relaunch
// goes straight to the app. Run: npm run build && node clients/webos/build-webos.mjs && npx playwright test -c playwright.webos.config.ts
import { expect, test, type Frame, type Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { pickSetting } from './support/settings';

const SERVER = `http://127.0.0.1:${Number(process.env.E2E_WEBOS_PORT ?? 4329)}`;
const LAUNCHER = pathToFileURL(join(process.cwd(), 'dist/webos/index.html')).href;

/** an LG remote key as the TV's engine sends it (no key name, only the code) */
const lgKey = (f: Frame, keyCode: number) =>
  f.evaluate((kc) => {
    const e = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, cancelable: true });
    Object.defineProperty(e, 'keyCode', { get: () => kc });
    (document.activeElement || document.body).dispatchEvent(e);
  }, keyCode);

const closes = (page: Page) => page.evaluate(() => (window as unknown as { __closed: number }).__closed);

async function appFrame(page: Page): Promise<Frame> {
  await expect(page.locator('#app')).toBeVisible();
  let f: Frame | undefined;
  await expect.poll(() => (f = page.frames().find((x) => x.url().startsWith(SERVER))) !== undefined).toBe(true);
  return f!;
}

test('LG launcher: connect, framed web app, Back exits, change server, Pause key, relaunch', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // LG's way out is window.close(): count the calls instead
  await page.addInitScript(() => {
    (window as unknown as { __closed: number }).__closed = 0;
    window.close = () => void (window as unknown as { __closed: number }).__closed++;
  });
  await page.goto(LAUNCHER);
  await expect(page.locator('#screen')).toBeVisible();
  await expect(page.locator('#url')).toBeFocused();
  await page.screenshot({ path: 'test-results/webos/1-server-screen.png' });

  // a dead address: a message, the screen stays
  await page.fill('#url', '127.0.0.1:9');
  await page.keyboard.press('Enter');
  await expect(page.locator('#msg')).toContainText('No evsiu Media server answered');

  // the real one, typed the way people do (no http://)
  await page.fill('#url', SERVER.replace('http://', ''));
  await page.keyboard.press('Enter');
  const f = await appFrame(page);
  await expect.poll(() => f.url(), { timeout: 30_000 }).toContain('/profiles');
  await expect.poll(() => f.evaluate(() => document.documentElement.className)).toMatch(/layout-tv/);
  await expect.poll(() => f.evaluate(() => document.documentElement.className)).toMatch(/glass-lite/);
  await page.screenshot({ path: 'test-results/webos/2-profiles-in-frame.png' });

  // Back (461) on the profile picker closes the LG app
  await lgKey(f, 461);
  await expect.poll(() => closes(page)).toBe(1);

  // into Home
  await f.getByTestId('profile-edison').click();
  if (await f.getByTestId('pin-password').count()) {
    await f.getByTestId('pin-password').fill('1234');
    await f.getByTestId('pin-password-go').click();
  }
  await expect.poll(() => new URL(f.url()).pathname).toBe('/');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/webos/3-home.png' });

  // LG's Pause key is keyCode 19 (Android's DPAD_UP): on Home it must not move the focus
  const focusKey = () => f.evaluate(() => (window as unknown as { __evsiuNav?: { getCurrentFocusKey(): string } }).__evsiuNav?.getCurrentFocusKey() ?? document.activeElement?.outerHTML.slice(0, 80));
  await lgKey(f, 40); // Down: a row
  await page.waitForTimeout(400);
  const before = await focusKey();
  await lgKey(f, 19);
  await page.waitForTimeout(400);
  expect(await focusKey()).toBe(before);

  // Back on Home says how to leave and stays; the second one leaves the app (the same on every TV: native/leave.ts)
  await lgKey(f, 461);
  await expect(f.getByText('Press Back again to leave')).toBeVisible();
  await page.waitForTimeout(600);
  expect(await closes(page)).toBe(1);
  await lgKey(f, 461);
  await expect.poll(() => closes(page)).toBe(2);

  // Settings is split into categories (PR 333): Soundbar audio and the server address live under This TV
  // Soundbar audio (the Fire TV's crackle fix, for LG): Best → Dolby Digital 5.1, kept on the TV
  await f.evaluate(() => (location.href = '/settings/this-tv'));
  await expect(f.getByTestId('setting-sound')).toContainText('Best');
  await pickSetting(f, 'sound', 'Dolby Digital 5.1');
  expect(await f.evaluate(() => localStorage.getItem('evsiu.tvSound'))).toBe('dd');
  await pickSetting(f, 'sound', 'Best');
  // Settings > This TV > Server address: back to the launcher's server screen, filled in
  await f.evaluate(() => (location.href = '/settings/this-tv'));
  await expect(f.getByTestId('change-server')).toBeVisible();
  await expect(f.getByTestId('change-server')).toContainText(SERVER);
  await f.getByTestId('change-server').click();
  await expect(page.locator('#screen')).toBeVisible();
  await expect(page.locator('#url')).toHaveValue(SERVER);
  await expect(page.locator('#app')).toBeHidden();

  // relaunch: straight to the app, no server screen
  await page.reload();
  await appFrame(page);
  await expect(page.locator('#screen')).toBeHidden();

  // relaunch while the server hangs (it takes the connection and never answers): the same, not a black screen
  let hung = true;
  await page.route(`${SERVER}/api/config`, (r) => (hung ? undefined : r.continue()));
  await page.reload();
  await expect(page.locator('#title')).toContainText('reach your evsiu Media server', { timeout: 15_000 });
  await expect(page.locator('#retry')).toBeFocused();
  hung = false;
  await appFrame(page);
  await expect(page.locator('#screen')).toBeHidden();
  await page.unroute(`${SERVER}/api/config`);

  // relaunch while the server restarts: the launcher says so, then opens the app by itself once the server answers
  await page.route(`${SERVER}/api/config`, (r) => r.abort('connectionrefused'));
  await page.reload();
  await expect(page.locator('#title')).toContainText('reach your evsiu Media server');
  await expect(page.locator('#retry')).toBeFocused();
  await page.waitForTimeout(4000);
  await expect(page.locator('#screen')).toBeVisible();
  // an address being typed is never taken away
  await page.locator('#url').focus();
  await page.unroute(`${SERVER}/api/config`);
  await page.waitForTimeout(4000);
  await expect(page.locator('#screen')).toBeVisible();
  await page.locator('#retry').focus();
  await appFrame(page);
  await expect(page.locator('#screen')).toBeHidden();
  expect(errors).toEqual([]);
});

test('an address typed without its port is found on the app’s own one', async ({ page }) => {
  const asked: string[] = [];
  await page.route('http://tv-test.invalid**/**', (r) => {
    const u = new URL(r.request().url());
    asked.push(u.host + u.pathname);
    if (u.port !== '8095') return r.fulfill({ status: 404, body: 'a router page' });
    if (u.pathname === '/api/config') return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { mode: 'live', via: 'lan', streaming: true } });
    return r.fulfill({ contentType: 'text/html', body: '<title>app</title>' });
  });
  await page.goto(LAUNCHER);
  await page.fill('#url', 'tv-test.invalid');
  await page.keyboard.press('Enter');
  await expect(page.locator('#app')).toHaveAttribute('src', /^http:\/\/tv-test\.invalid:8095\//);
  expect(await page.evaluate(() => localStorage.getItem('evsiu.server'))).toBe('http://tv-test.invalid:8095');
  // saved with its port: the next start asks that address alone
  asked.length = 0;
  await page.reload();
  await expect(page.locator('#app')).toHaveAttribute('src', /:8095\//);
  expect(asked.filter((x) => x.endsWith('/api/config'))).toEqual(['tv-test.invalid:8095/api/config']);
});

test('the TV keeps who is watching and its settings when the app is closed and opened again', async ({ playwright, userAgent }, info) => {
  const dir = info.outputPath('tv');
  const start = async () => {
    const ctx = await playwright.chromium.launchPersistentContext(dir, { ...info.project.use.launchOptions, userAgent, viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(LAUNCHER);
    return { ctx, page };
  };
  const one = await start();
  await one.page.fill('#url', SERVER);
  await one.page.keyboard.press('Enter');
  const f = await appFrame(one.page);
  await f.getByTestId('profile-edison').click();
  if (await f.getByTestId('pin-password').count()) {
    await f.getByTestId('pin-password').fill('1234');
    await f.getByTestId('pin-password-go').click();
  }
  await expect.poll(() => new URL(f.url()).pathname).toBe('/');
  await f.evaluate(() => localStorage.setItem('evsiu.tvSound', 'dd'));
  await one.page.waitForTimeout(1500);
  await one.ctx.close();
  const two = await start();
  const g = await appFrame(two.page);
  await expect.poll(() => g.evaluate(() => localStorage.getItem('evsiu.tvSound'))).toBe('dd');
  expect(await g.evaluate(() => Object.keys(localStorage).some((k) => /live\.(session|profile)/.test(k)))).toBe(true);
  await two.ctx.close();
});

test('the app shell may be framed only by a file:// page', async ({ request }) => {
  const r = await request.get(`${SERVER}/`);
  expect(r.headers()['content-security-policy']).toMatch(/frame-ancestors file:(;|$)/);
  expect(r.headers()['x-frame-options']).toBeUndefined();
});
