// D-pad navigation on a TV layout with real key presses (docs/dpad-navigation.md, web/src/nav/dpad.ts): Left / Right stay in the row and
// never skip a neighbour, Up / Down land on the nearest row at the same column (not the first card of the next rail), going back
// returns to where you came from, and the top bar neither swallows moves nor is entered at a remembered tab.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const focus = (page: Page, k: string) => page.evaluate((x) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(x), k);
/** one press, then wait until the focus has settled (the held-key guard drops presses landing within 55 ms) */
async function press(page: Page, k: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown') {
  const before = await key(page);
  await page.keyboard.press(k);
  await expect.poll(() => key(page), { timeout: 3000 }).not.toBe(before);
  await page.waitForTimeout(120);
}
const centreX = (page: Page, k: string) => page.evaluate((x) => { const r = document.querySelector(`[data-fk="${x}"]`)!.getBoundingClientRect(); return r.left + r.width / 2; }, k);

test.describe('D-pad geometry (TV layout)', () => {
  test('Movies: Down keeps the column from rail to rail and Up comes back; Left / Right step one card', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await expect(page.getByTestId('kind-page').or(page.locator('[data-fk="ROW-trending-0"]')).first()).toBeVisible();
    await expect(page.locator('[data-fk="ROW-cat-action-3"]')).toBeAttached();
    // the third and fourth card: both show without the rail sliding (a TV shows five or six posters since 26 Dec, it showed nine)
    await focus(page, 'ROW-trending-2');
    await expect.poll(() => key(page)).toBe('ROW-trending-2');
    await page.waitForTimeout(300);
    await press(page, 'ArrowDown');
    expect(await key(page)).toBe('ROW-cat-action-2'); // the audit's old result: ROW-cat-action-0
    await press(page, 'ArrowRight');
    expect(await key(page)).toBe('ROW-cat-action-3');
    await press(page, 'ArrowUp');
    expect(await key(page)).toBe('ROW-trending-3');
    await press(page, 'ArrowLeft');
    expect(await key(page)).toBe('ROW-trending-2');
    // straight back along the way you came
    await press(page, 'ArrowDown');
    const below = await key(page);
    await press(page, 'ArrowUp');
    expect(await key(page)).toBe('ROW-trending-2');
    expect(below).toBe('ROW-cat-action-2');
  });

  test('Movies: Right along a rail visits every card in order (none skipped) and Left comes back', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await expect(page.locator('[data-fk="ROW-trending-7"]')).toBeAttached();
    await focus(page, 'ROW-trending-0');
    await expect.poll(() => key(page)).toBe('ROW-trending-0');
    await page.waitForTimeout(300);
    for (let i = 1; i <= 7; i++) {
      await press(page, 'ArrowRight');
      expect(await key(page)).toBe(`ROW-trending-${i}`);
    }
    for (let i = 6; i >= 0; i--) {
      await press(page, 'ArrowLeft');
      expect(await key(page)).toBe(`ROW-trending-${i}`);
    }
  });

  test('Home: Up from the hero buttons enters the top bar at the tab above them, not at the remembered one', async ({ page }) => {
    await signIn(page);
    await page.goto('/?mockSpeed=6&layout=tv');
    await expect(page.locator('[data-fk="HERO-play"]')).toBeAttached();
    // remember a far tab first
    await focus(page, 'TAB-Downloads');
    await page.waitForTimeout(200);
    await focus(page, 'HERO-play');
    await expect.poll(() => key(page)).toBe('HERO-play');
    await page.waitForTimeout(400);
    const hx = await centreX(page, 'HERO-play');
    await press(page, 'ArrowUp');
    const tab = (await key(page))!;
    expect(tab).toMatch(/^TAB-/);
    expect(tab).not.toBe('TAB-Downloads');
    // the nearest tab across to the hero button
    const tabs = await page.evaluate(() => [...document.querySelectorAll('[data-fk^="TAB-"]')].map((e) => { const r = e.getBoundingClientRect(); return { k: e.getAttribute('data-fk')!, x: r.left + r.width / 2 }; }));
    const nearest = tabs.reduce((a, b) => (Math.abs(b.x - hx) < Math.abs(a.x - hx) ? b : a));
    expect(tab).toBe(nearest.k);
  });

  test('Top bar: Right from the last tab reaches the settings button and Left comes back', async ({ page }) => {
    await signIn(page);
    await page.goto('/mylist?mockSpeed=6&layout=tv');
    await page.waitForTimeout(800);
    await focus(page, 'TAB-Downloads');
    await expect.poll(() => key(page)).toBe('TAB-Downloads');
    await press(page, 'ArrowRight');
    expect(await key(page)).toBe('TOP-bell');
    await press(page, 'ArrowLeft');
    expect(await key(page)).toBe('TAB-Downloads');
  });

  test('Title page: the button row is walked in order and Left retraces it exactly', async ({ page }) => {
    await signIn(page);
    await page.goto('/title/movie/m-meridian?mockSpeed=6&layout=tv');
    await expect(page.locator('[data-fk="TITLE-play"]')).toBeAttached();
    await focus(page, 'TITLE-play');
    await expect.poll(() => key(page)).toBe('TITLE-play');
    await page.waitForTimeout(400);
    const walked: string[] = ['TITLE-play'];
    for (let i = 0; i < 6; i++) {
      const before = await key(page);
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(150);
      const now = await key(page);
      if (now === before) break;
      walked.push(now!);
    }
    expect(walked.length).toBeGreaterThan(1);
    for (let i = walked.length - 2; i >= 0; i--) {
      await press(page, 'ArrowLeft');
      expect(await key(page)).toBe(walked[i]);
    }
  });

  test('a key with nothing beyond it stays put (no wrap, no jump to another row)', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await expect(page.locator('[data-fk="ROW-trending-7"]')).toBeAttached();
    await focus(page, 'ROW-trending-0');
    await expect.poll(() => key(page)).toBe('ROW-trending-0');
    await page.waitForTimeout(300);
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(250);
    expect(await key(page)).toBe('ROW-trending-0');
  });
});
