// The D-pad at a region's edge, and the Live guide's programme card (10 Dec 2026).
// Fire TV: on Live, presses queued while the guide lagged (0.6-0.9 s per key) ran out of the guide's top row and on to the top bar. A held
// or queued press now stops at the edge (the guide's, and the page's first row below the top bar); one more fresh press leaves.
// The programme details are a Liquid Glass card beside the focused programme (after the cursor rests), not a strip under the guide.
import { expect, test, type Page } from '@playwright/test';
import { press } from './support/dpad';

type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const row = (page: Page) =>
  page.evaluate(() => {
    const on = document.querySelector<HTMLElement>('.guide2-ch.row-on');
    return on ? Math.round(new DOMMatrix(getComputedStyle(on).transform).m42 / on.offsetHeight) : -1;
  });

async function signIn(page: Page, q: string) {
  await page.goto(`/profiles?mockSpeed=6&${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** a held key: the first keydown, then auto-repeats every 40 ms */
async function hold(page: Page, k: string, ms: number) {
  await page.keyboard.down(k);
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await page.waitForTimeout(40);
    await page.keyboard.down(k);
  }
  await page.keyboard.up(k);
  await page.waitForTimeout(300);
}

async function openGuide(page: Page) {
  await signIn(page, 'layout=tv');
  await page.goto('/live?mockSpeed=6&layout=tv');
  await expect(page.locator('.gp').first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => {
    await page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus('GUIDE'));
    return key(page);
  }, { timeout: 15_000 }).toBe('GUIDE');
}

test.describe('D-pad at an edge (TV layout)', () => {
  test('the guide: a held Up stops on its top row; a fresh press leaves it, but not for the top bar', async ({ page }) => {
    await openGuide(page);
    for (let i = 0; i < 3; i++) await press(page, 'ArrowDown');
    await expect.poll(() => row(page)).toBe(3);
    await hold(page, 'ArrowUp', 1500);
    expect(await key(page)).toBe('GUIDE');
    expect(await row(page)).toBe(0);
    await page.waitForTimeout(400);
    await press(page, 'ArrowUp');
    const out = await key(page);
    expect(out).not.toBe('GUIDE');
    expect(out ?? '').not.toMatch(/^TAB-/);
  });

  test('Home: a held Up stops on the first row under the top bar; a fresh press goes on to the bar', async ({ page }) => {
    await signIn(page, 'layout=tv');
    for (let i = 0; i < 4; i++) await press(page, 'ArrowDown');
    expect(await key(page)).not.toMatch(/^TAB-/);
    await hold(page, 'ArrowUp', 3000);
    expect(await key(page) ?? '').not.toMatch(/^TAB-/);
    await page.waitForTimeout(400);
    await press(page, 'ArrowUp');
    expect(await key(page) ?? '').toMatch(/^TAB-/);
  });
});

test.describe('Live guide programme card', () => {
  test('TV: the card shows once the cursor rests, hides while it moves; no strip under the guide', async ({ page }) => {
    await openGuide(page);
    await expect(page.getByTestId('guide-detail')).toHaveCount(0);
    await press(page, 'ArrowDown');
    const card = page.getByTestId('guide-peek');
    await expect(card).toBeVisible({ timeout: 5000 });
    await expect(card.locator('.gpk-title')).not.toBeEmpty();
    // inside the guide, and not on top of the programme it is about
    const g = (await page.getByTestId('guide-grid').boundingBox())!;
    const c = (await card.boundingBox())!;
    const f = (await page.locator('.gp.focused').boundingBox())!;
    expect(c.x).toBeGreaterThanOrEqual(g.x);
    expect(c.x + c.width).toBeLessThanOrEqual(g.x + g.width + 1);
    expect(c.y >= f.y + f.height - 1 || c.y + c.height <= f.y + 1).toBe(true);
    await page.keyboard.press('ArrowDown');
    await expect(card).toHaveCount(0, { timeout: 300 });
    await expect(page.getByTestId('guide-peek')).toBeVisible({ timeout: 5000 });
  });

  test('desktop: resting the mouse on a programme shows its card', async ({ page }) => {
    await signIn(page, 'layout=web');
    await page.goto('/live?mockSpeed=6&layout=web');
    const cell = page.locator('.gp').nth(4);
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await page.mouse.move(0, 0);
    await cell.hover();
    await expect(page.getByTestId('guide-peek')).toBeVisible({ timeout: 5000 });
    await page.mouse.move(5, 5);
    await expect(page.getByTestId('guide-peek')).toHaveCount(0);
  });
});
