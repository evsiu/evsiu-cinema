// Back in the TV app, the same everywhere (Edison, 23 Dec 2026: "it has some consistency issues"). A fake window.evsiuNative stands in for
// the app and counts what the page asks of it: leaving, opening the player, closing it again.
import { expect, test, type Page } from '@playwright/test';

async function tvApp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __app: { exits: number; plays: number; closes: number; spec: string }; evsiuNative: object };
    w.__app = { exits: 0, plays: 0, closes: 0, spec: '' };
    w.evsiuNative = {
      capabilities: () => '{}', version: () => 'test (1)', features: () => '',
      play: (s: string) => { w.__app.plays++; w.__app.spec = s; return true; },
      closePlayer: () => void w.__app.closes++,
      exitApp: () => void w.__app.exits++,
    };
  });
  await page.goto('/profiles?layout=tv');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}
const app = (page: Page) => page.evaluate(() => (window as unknown as { __app: { exits: number; plays: number; closes: number; spec: string } }).__app);
const path = (page: Page) => page.evaluate(() => location.pathname);
const back = (page: Page) => page.keyboard.press('Escape');
const event = (page: Page, e: object) =>
  page.evaluate((o) => {
    const w = window as unknown as { __app: { spec: string }; __evsiuNativeEvent?: (j: string) => void };
    w.__evsiuNativeEvent?.(JSON.stringify({ playSessionId: JSON.parse(w.__app.spec).playSessionId, positionSec: 5, ...o }));
  }, e);
const ready = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuBackRule?: number }).__evsiuBackRule)).toBe(1);
  await page.waitForTimeout(600);
};

test('two quick Backs from another tab end on Home, the app stays; Back on Home asks, and the next one leaves', async ({ page }) => {
  await tvApp(page);
  await page.goto('/movies?layout=tv');
  await ready(page);
  await back(page);
  await expect.poll(() => path(page)).toBe('/');
  await expect(page.getByTestId('home')).toBeVisible();
  expect((await app(page)).exits).toBe(0);
  await back(page);
  await expect(page.getByText('Press Back again to leave')).toBeVisible();
  expect((await app(page)).exits).toBe(0);
  await back(page);
  await expect.poll(async () => (await app(page)).exits).toBe(1);
  expect(await path(page)).toBe('/');
});

test('a title evsiu Home opened: Back returns to evsiu Home; a page further in goes back one page first', async ({ page }) => {
  await tvApp(page);
  await page.goto('/title/movie/m-meridian?link=1&layout=tv');
  await expect(page.getByTestId('title-more')).toBeVisible();
  await ready(page);
  await page.getByTestId('title-more').click();
  await page.waitForTimeout(400);
  await back(page); // closes the menu only
  await page.waitForTimeout(400);
  expect((await app(page)).exits).toBe(0);
  await back(page);
  await expect.poll(async () => (await app(page)).exits).toBe(1);
});

test('the same title opened inside the app goes to Home, as before', async ({ page }) => {
  await tvApp(page);
  await page.goto('/title/movie/m-meridian?layout=tv');
  await expect(page.getByTestId('title-more')).toBeVisible();
  await ready(page);
  await back(page);
  await expect.poll(() => path(page)).toBe('/');
  expect((await app(page)).exits).toBe(0);
});

test('a film evsiu Home opened: closing the player returns to evsiu Home', async ({ page }) => {
  await tvApp(page);
  await page.goto('/play/m-meridian?link=1&layout=tv');
  await expect.poll(async () => (await app(page)).plays, { timeout: 20_000 }).toBe(1);
  await event(page, { type: 'start' });
  await event(page, { type: 'closed' });
  await expect.poll(async () => (await app(page)).exits).toBe(1);
});

test('Back while the film is still opening: the player is called back and never comes up over the page', async ({ page }) => {
  await tvApp(page);
  await page.goto('/play/m-meridian?layout=tv');
  await expect.poll(async () => (await app(page)).plays, { timeout: 20_000 }).toBe(1);
  await back(page);
  await expect.poll(() => path(page)).not.toMatch(/^\/play/);
  await expect.poll(async () => (await app(page)).closes).toBe(1);
  const at = await path(page);
  await event(page, { type: 'start' }); // an older app opens it all the same
  await expect.poll(async () => (await app(page)).closes).toBe(2);
  await event(page, { type: 'closed' });
  await page.waitForTimeout(500);
  expect(await path(page)).toBe(at);
});

// The address changes at once, the page a moment later (the cross-fade, nav/pageFade.ts): Back in that moment belongs to the page being opened,
// not to the one still on screen. It said "Press Back again to leave" on Who's watching, and over a title just opened from Home.
const backAt = (page: Page, when: string) =>
  page.evaluate((re) => new Promise<void>((done) => {
    const look = () => {
      if (!new RegExp(re).test(location.pathname)) return void setTimeout(look, 0);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      done();
    };
    look();
  }), when);

test("Back the moment Who's watching opens at the start leaves the app", async ({ page }) => {
  await tvApp(page);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.context().clearCookies();
  await page.addInitScript(() => {
    const look = () => {
      if (location.pathname !== '/profiles' || !(window as unknown as { __evsiuBackRule?: number }).__evsiuBackRule) return void setTimeout(look, 0);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    };
    look();
  });
  await page.goto('/?layout=tv');
  await expect.poll(async () => (await app(page)).exits).toBe(1);
  await expect(page.getByText('Press Back again to leave')).toHaveCount(0);
});

test('Back the moment a title is opened from Home goes back to Home, with nothing asked', async ({ page }) => {
  await tvApp(page);
  await ready(page);
  const pressed = backAt(page, '^/title/');
  await page.locator('[data-testid^="card-"]').first().evaluate((el) => (el as HTMLElement).click());
  await pressed;
  await expect.poll(() => path(page)).toBe('/');
  await page.waitForTimeout(1200); // longer than any fade: the title must not come up after all
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('title-page')).toHaveCount(0);
  await expect(page.getByText('Press Back again to leave')).toHaveCount(0);
  expect(await path(page)).toBe('/');
});

test('Back right after an old Live link opened: Live does not write its address over the page Back returned to', async ({ page }) => {
  await tvApp(page);
  await page.goto('/movies?layout=tv');
  await ready(page);
  // (entries as the router writes them: with a key of their own)
  await page.evaluate(() => {
    history.pushState({ usr: null, key: 'livelink', idx: 1 }, '', '/live/recordings');
    window.dispatchEvent(new PopStateEvent('popstate'));
    // the moment the Live page is drawn, before it has corrected its address
    new MutationObserver((_, o) => {
      if (!document.querySelector('[data-testid="live-page"]')) return;
      o.disconnect();
      history.back();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.waitForTimeout(2500);
  expect(await path(page)).toBe('/movies');
  await expect(page.getByTestId('live-page')).toHaveCount(0);
});
