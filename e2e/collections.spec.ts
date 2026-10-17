// Collections & seasonal programming in the browser (demo / MockSource, real titles from the bundled snapshot):
// ?date=2026-10-20 → a decorated Halloween row near the top of Home with its hub tile; a December date → Christmas;
// the Settings toggle removes the decorations; the Collections hub lists every group and searches; Movies loads its
// rotating collection rows lazily; a Kids profile only gets the kid-safe season row. Screenshots (TV / web / phone)
// go to COLLECTIONS_SHOTS (default: test-results/collections).
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.COLLECTIONS_SHOTS ?? 'test-results/collections';

async function signIn(page: Page, who: 'edison' | 'kids' = 'edison') {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId(`profile-${who}`).click();
  if (who === 'edison') for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const cards = (page: Page, lane: string) => page.getByTestId(lane).locator('[data-testid^="card-"]');

test('?date=2026-10-20: a decorated Halloween row near the top of Home, with its hub tile', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-10-20');
  const section = page.getByTestId('seasonal-section');
  await expect(section).toHaveAttribute('data-season', 'halloween');
  await expect(page.getByTestId('seasonal-hub-tile')).toContainText('Halloween');
  await expect(cards(page, 'lane-halloween').first()).toBeVisible();
  expect(await cards(page, 'lane-halloween').count()).toBeGreaterThanOrEqual(4);
  await expect(page.getByTestId('lane-halloween')).toContainText('Halloween Haunts');
  await expect(page.getByTestId('lane-halloween').locator('.row-ornament')).toBeVisible();
  await expect(page.getByTestId('seasonal-backdrop')).toHaveCount(1);
  // near the top: before the category rows
  const order = await page.locator('[data-row-id], [data-testid="seasonal-section"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-row-id') ?? 'SEASON'));
  expect(order.indexOf('SEASON')).toBeLessThan(order.findIndex((id) => id.startsWith('cat-')));
  await page.screenshot({ path: `${SHOTS}/tv-home-halloween.png` });
  await page.getByTestId('lane-halloween').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/tv-home-halloween-row.png` });
});

test('a December date shows Christmas instead (and no Halloween)', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-12-15');
  await expect(page.getByTestId('seasonal-section')).toHaveAttribute('data-season', 'christmas');
  await expect(cards(page, 'lane-christmas').first()).toBeVisible();
  await expect(page.getByTestId('lane-halloween')).toHaveCount(0);
  await expect(page.getByTestId('lane-christmas').locator('.row-ornament')).toBeVisible();
  await page.getByTestId('lane-christmas').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/tv-home-christmas-row.png` });
});

test('Settings → Seasonal decorations Off removes ornaments and the backdrop, keeps the rows', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings?date=2026-10-20');
  const toggle = page.getByTestId('setting-seasonalDecor');
  await expect(toggle).toContainText('On');
  await toggle.click();
  await expect(toggle).toContainText('Off');
  await page.goto('/?date=2026-10-20');
  await expect(cards(page, 'lane-halloween').first()).toBeVisible();
  await expect(page.locator('.row-ornament')).toHaveCount(0);
  await expect(page.getByTestId('seasonal-backdrop')).toHaveCount(0);
});

test('Home rotates ~6 collections a day below its rows, loaded on scroll', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-10-20');
  const lanes = page.getByTestId('collection-lanes-home').locator('.collection-lane');
  await expect(lanes).toHaveCount(6);
  await page.getByTestId('collections-more').scrollIntoViewIfNeeded();
  await expect.poll(async () => page.getByTestId('collection-lanes-home').locator('[data-testid^="card-"]').count()).toBeGreaterThanOrEqual(8);
});

test('Collections hub: every group, searchable, into a collection page', async ({ page }) => {
  await signIn(page);
  await page.goto('/collections?date=2026-10-20');
  for (const g of ['seasonal', 'genres', 'moods', 'occasions', 'acclaim', 'eras', 'franchises', 'studios']) await expect(page.getByTestId(`hub-group-${g}`)).toBeVisible();
  const n = Number((await page.getByTestId('collections-count').textContent())!.match(/\d+/)![0]);
  expect(n).toBeGreaterThanOrEqual(80);
  await page.screenshot({ path: `${SHOTS}/tv-collections-hub.png` });
  await page.getByTestId('collections-search').fill('heist');
  await expect(page.getByTestId('collection-tile-heist')).toBeVisible();
  await expect(page.getByTestId('collection-tile-westerns')).toHaveCount(0);
  await page.getByTestId('collection-tile-heist').click();
  await expect(page.getByTestId('curated-page')).toContainText('Heists & Capers');
  // the collection's titles arrive after the page (built on demand by the BFF / the mock): wait for them
  await expect.poll(() => page.locator('.title-grid [data-testid^="card-"]').count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
  await page.screenshot({ path: `${SHOTS}/tv-collection-heist.png` });
});

test('Browse links into the hub; Movies has its own collection rows (films only)', async ({ page }) => {
  await signIn(page);
  await page.goto('/browse');
  await page.getByTestId('collections-group-franchises').click();
  await expect(page.getByTestId('hub-group-franchises')).toBeVisible();
  await expect(page.getByTestId('hub-group-genres')).toHaveCount(0);
  await page.goto('/movies?date=2026-10-20');
  const lanes = page.getByTestId('collection-lanes-movie');
  await lanes.locator('.collection-lane').first().scrollIntoViewIfNeeded();
  await expect.poll(async () => lanes.locator('[data-testid^="card-"]').count()).toBeGreaterThanOrEqual(4);
});

test('Kids: only the kid-safe Halloween row, only rated titles', async ({ page }) => {
  await signIn(page, 'kids');
  await page.goto('/?date=2026-10-20');
  await expect(cards(page, 'lane-halloween-family').first()).toBeVisible();
  await expect(page.getByTestId('lane-halloween')).toHaveCount(0);
  await expect(page.getByTestId('lane-halloween-supernatural')).toHaveCount(0);
  await page.goto('/collections');
  await expect(page.getByTestId('collection-tile-slasher')).toHaveCount(0);
  await expect(page.getByTestId('collection-tile-pixar')).toBeVisible();
});

test.describe('layouts (screenshots)', () => {
  test('web 1280×800 and phone 390×844', async ({ page }) => {
    await signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?date=2026-10-20');
    await page.getByTestId('lane-halloween').locator('[data-testid^="card-"]').first().waitFor();
    await page.getByTestId('seasonal-section').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/web-home-halloween.png` });
    await page.goto('/collections?date=2026-12-15');
    await page.screenshot({ path: `${SHOTS}/web-collections-hub-december.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?date=2026-10-20');
    await page.getByTestId('lane-halloween').locator('[data-testid^="card-"]').first().waitFor();
    await page.getByTestId('seasonal-section').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/phone-home-halloween.png` });
    await page.goto('/collections?date=2026-10-20');
    await page.screenshot({ path: `${SHOTS}/phone-collections-hub.png` });
    // no horizontal page scroll on a phone
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});
