// Back on a slow server, and on a page whose rows changed meanwhile (see back-place.spec.ts): the place is waited for, and what arrives above it
// afterwards does not push it off the screen.
import { expect, test, type Page } from '@playwright/test';
import type { Row } from '../shared/types';

type Nav = { getCurrentFocusKey(): string };
const place = (page: Page) =>
  page.evaluate(() => {
    const k = (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey();
    const el = document.querySelector<HTMLElement>(`#main [data-fk="${k}"]`);
    const r = el?.getBoundingClientRect();
    return { item: el?.getAttribute('data-testid') ?? null, row: el?.closest('[data-row-id]')?.getAttribute('data-row-id') ?? null, top: Math.round(r ? r.top + r.height / 2 : -1), y: Math.round(scrollY) };
  });
async function settled(page: Page) {
  let prev = await place(page);
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(250);
    const now = await place(page);
    if (JSON.stringify(now) === JSON.stringify(prev)) return now;
    prev = now;
  }
  return prev;
}
const press = async (page: Page, k: string, n: number) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(k);
    await page.waitForTimeout(180);
  }
};
async function signIn(page: Page) {
  await page.goto('/profiles?layout=tv');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-password').fill('1234');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('home')).toBeVisible();
}
/** the server takes this long over every answer from now on */
const slow = (page: Page, ms: number) =>
  page.route('**/api/**', async (r) => {
    await new Promise((x) => setTimeout(x, ms));
    await r.fallback().catch(() => undefined); // the test may be over
  });

for (const reloaded of [false, true]) {
  test(`a tile on a slow server: Back returns to the same title${reloaded ? ' (the app was reloaded meanwhile, nothing of the page is in hand)' : ''}`, async ({ page }) => {
    await signIn(page);
    await page.goto('/brand/disney');
    await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first()).toBeVisible();
    await page.waitForTimeout(800);
    await press(page, 'ArrowDown', 3);
    await press(page, 'ArrowRight', 2);
    const before = await settled(page);
    expect(before.y).toBeGreaterThan(200);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/title\//);
    await page.waitForTimeout(800);
    if (reloaded) await page.reload();
    await expect(page.locator('[data-fk="TITLE-play"]')).toBeVisible();
    await slow(page, 3_000);
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/brand\/disney/);
    await expect.poll(async () => (await place(page)).item, { timeout: 40_000 }).toBe(before.item);
    const after = await settled(page);
    expect(after.row).toBe(before.row);
    expect(Math.abs(after.top - before.top), `down: ${before.top} -> ${after.top}`).toBeLessThanOrEqual(24);
  });
}

test('Home changed while the film played: the ring is on the same title at the same height, below the row that came in', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(1000);
  let changed = false;
  await page.route('**/api/home*', async (route) => {
    if (!changed) return route.fallback();
    const headers = { ...route.request().headers() };
    delete headers['if-none-match'];
    const res = await route.fetch({ headers });
    const home = (await res.json()) as { rows: Row[] };
    const trending = home.rows.find((r) => r.id === 'trending')!;
    // a row above it that was not there, and one more title at the front of its own row
    const spare = home.rows.find((r) => r.id !== 'trending' && r.items.some((i) => !trending.items.some((t) => t.title.id === i.title.id)))!;
    const extra = spare.items.find((i) => !trending.items.some((t) => t.title.id === i.title.id))!;
    trending.items = [extra, ...trending.items];
    home.rows = [{ id: 'came-in', title: 'Came in meanwhile', layout: 'poster', items: spare.items }, ...home.rows];
    await new Promise((x) => setTimeout(x, 2_000));
    await route.fulfill({ response: res, json: home });
  });
  for (let i = 0; i < 12 && (await place(page)).row !== 'trending'; i++) await press(page, 'ArrowDown', 1);
  await press(page, 'ArrowRight', 3);
  const before = await settled(page);
  expect(before.row).toBe('trending');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  changed = true;
  await page.waitForTimeout(5_500); // (an answer younger than 5 s is not asked for again)
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.locator('[data-row-id="came-in"]')).toHaveCount(1);
  await page.waitForTimeout(700);
  const after = await settled(page);
  expect(after.item).toBe(before.item);
  expect(after.row).toBe('trending');
  expect(Math.abs(after.top - before.top), `down: ${before.top} -> ${after.top}`).toBeLessThanOrEqual(24);
});
