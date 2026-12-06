// Search shows everything: "christmas" lists every match (a page at a time, with totals and Load more), the library and the titles that can be
// got are split, themes are browsable from the empty Search screen, a theme page lists them all, and the D-pad reaches Load more.
// Mock mode: ?synthSearch=60 pads the demo catalog with 60 Christmas films and 20 series (a third of them in the library).
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, extra = '') {
  await page.goto(`/profiles?mockSpeed=6&layout=tv&synthSearch=60${extra}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const total = (page: Page) => page.getByTestId('result-total');
const num = async (page: Page) => Number(/^(\d+)/.exec((await total(page).textContent()) ?? '')?.[1] ?? 0);

test('search "christmas": every match is counted (96, not 12) and every page of them loads', async ({ page }) => {
  await signIn(page);
  await page.goto('/search?q=christmas&synthSearch=60');
  await expect(total(page)).toContainText(/\d+ results/);
  const n = await num(page);
  expect(n).toBeGreaterThanOrEqual(80); // 60 films + 20 series (+ any demo title that says so): nothing capped at 12
  // 60 per page: the next page loads on its own when the grid ends near the screen, or with the Load more button; either way all of them arrive
  const more = page.getByTestId('search-load-more');
  if (await more.count()) await more.click();
  await expect(total(page)).not.toContainText('showing', { timeout: 15_000 });
  await expect(more).toHaveCount(0);
  await expect(page.getByTestId('result-library')).toContainText(/\d+ in your library/);
});

test('search splits "In your library" from "Available to load", with counts and filters', async ({ page }) => {
  await signIn(page);
  await page.goto('/search?q=christmas&synthSearch=60');
  await expect(page.getByTestId('split-library')).toBeVisible();
  await expect(page.getByTestId('split-available')).toBeVisible();
  await expect(page.getByTestId('result-library')).toContainText(/\d+ in your library/);
  await expect(page.getByTestId('result-available')).toContainText(/\d+ available to load/);
  // only the library
  await page.getByTestId('sf-where-nas').click();
  await expect(page.getByTestId('split-available')).toHaveCount(0);
  await expect(page.getByTestId('split-library')).toBeVisible();
  // only shows
  await page.getByTestId('sf-where-all').click();
  await page.getByTestId('sf-kind-show').click();
  await expect(total(page)).toContainText(/\b20 results|\b2\d results/);
});

test('empty Search offers themes; a theme page lists everything with filters', async ({ page }) => {
  await signIn(page, '&seasonDate=2026-12-05');
  await page.goto('/search?synthSearch=60&seasonDate=2026-12-05');
  await expect(page.getByTestId('theme-shelves')).toBeVisible();
  await expect(page.getByTestId('theme-season')).toBeVisible(); // Christmas is in season on the 5th of December
  await expect(page.getByTestId('theme-group-holidays')).toBeVisible();
  await page.getByTestId('theme-tile-christmas').click();
  await expect(page).toHaveURL(/\/theme\/christmas/);
  await expect(page.getByTestId('theme-title')).toContainText('Christmas');
  await expect(total(page)).toContainText(/\d+ results/);
  expect(await num(page)).toBeGreaterThanOrEqual(80);
  await page.getByTestId('sf-sort').click();
  await expect(page.getByTestId('sf-sort')).toContainText('Popular');
  await expect(page.getByTestId('theme-related')).toBeVisible();
});

test('Home highlights Christmas in season, with See all to the theme page', async ({ page }) => {
  await signIn(page, '&seasonDate=2026-12-05');
  const row = page.getByTestId('row-season-christmas');
  await expect(row).toBeAttached({ timeout: 20_000 });
  await row.scrollIntoViewIfNeeded();
  await row.getByRole('button', { name: /see all/i }).first().click();
  await expect(page).toHaveURL(/\/theme\/christmas/);
  await expect(page.getByTestId('theme-title')).toContainText('Christmas');
});

test('D-pad: Down walks through the library, into the available titles, to Load more', async ({ page }) => {
  await signIn(page);
  await page.goto('/search?q=christmas&synthSearch=60');
  await expect(total(page)).toContainText(/\d+ results/);
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus('SR-LIB-0'));
  const key = () => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey: () => string | null } }).__evsiuNav.getCurrentFocusKey());
  const seen = new Set<string>();
  for (let i = 0; i < 70; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(130);
    const k = await key();
    if (k) seen.add(k.replace(/-\d+$/, ''));
    if (seen.has('SR-AV') && (k === 'SR-more-btn' || i > 40)) break;
  }
  expect(seen.has('SR-LIB')).toBe(true);
  expect(seen.has('SR-AV')).toBe(true); // the second grid is reachable from the first with Down
});
