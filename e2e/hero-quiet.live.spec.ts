// A Home screen nobody is using stops moving the banner on and starting trailers (21 Dec 2026: a desktop tab left open asked
// /api/preview/<id>/status?prebuffer=1 about 110 times a minute, slide after slide, all night). After 10 minutes without a key,
// pointer, wheel or touch the banner stays on its slide and asks nothing; the next input brings both back. A hidden tab asks nothing.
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

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

const watch = (page: Page) => {
  const asked: { url: string; at: number }[] = [];
  page.on('request', (r) => { if (/\/api\/preview\//.test(r.url())) asked.push({ url: r.url(), at: Date.now() }); });
  return (since: number) => asked.filter((x) => x.at >= since).length;
};
const slide = (page: Page) => page.locator('.hero-img.in').first().getAttribute('src');

test('unattended Home: the banner stays put and asks for no trailers until the next input', async ({ page }) => {
  test.setTimeout(120_000);
  await page.clock.install();
  const count = watch(page);
  await signIn(page);
  // attended: the banner moves on by itself and asks for each slide's preview
  const t0 = Date.now();
  const first = await slide(page);
  await expect.poll(() => slide(page), { timeout: 30_000 }).not.toBe(first);
  expect(count(t0), 'preview reads while someone is there').toBeGreaterThan(0);
  // 11 minutes with no input
  await page.clock.fastForward('11:00');
  await page.waitForTimeout(1500);
  const quietFrom = Date.now();
  const held = await slide(page);
  await page.waitForTimeout(25_000);
  expect(await slide(page), 'banner moved on with nobody there').toBe(held);
  expect(count(quietFrom), 'preview reads with nobody there').toBe(0);
  // the next input brings it back
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  const back = Date.now();
  await expect.poll(() => count(back), { timeout: 15_000 }).toBeGreaterThan(0);
});

test('hidden Home tab: no trailer reads while hidden', async ({ page }) => {
  const count = watch(page);
  await signIn(page);
  await page.waitForTimeout(3000);
  await setHidden(page, true);
  const from = Date.now() + 500;
  await page.waitForTimeout(15_000);
  expect(count(from), 'preview reads while the tab was hidden').toBe(0);
});
