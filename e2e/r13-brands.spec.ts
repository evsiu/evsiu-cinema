// Round 13: the brand shelf (Home, under the hero) and its pages — demo / MockSource.
//  • the shelf is on Home, the in-season tile is the FIRST card, then the houses and services;
//  • every tile opens its own page (stage with the brand's mark or name, tagline, rows) with no console errors;
//  • the season page lists what's in season now; between seasons the tile says "Coming up" and the page says when;
//  • a Kids profile only gets the family houses;
//  • D-pad: Right/Left walk the shelf, Enter opens a tile, Back returns to Home.
import { expect, test, type Page } from '@playwright/test';
import { BRANDS, shelfBrands } from '../shared/catalog/brands';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, who: 'edison' | 'kids' = 'edison', path = '/profiles?mockSpeed=6') {
  await page.goto(path);
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto(path);
  await page.getByTestId(`profile-${who}`).click();
  if (who === 'edison') for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('the shelf: the season is the first card, then every house, in order', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-10-20');
  const shelf = page.getByTestId('brand-shelf');
  await expect(shelf).toBeVisible();
  const ids = await shelf.locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('brand-tile-', '')));
  expect(ids[0]).toBe('season');
  expect(ids.slice(1)).toEqual(shelfBrands().map((b) => b.id));
  await expect(page.getByTestId('brand-tile-season')).toContainText('Halloween');
  await expect(page.getByTestId('season-line')).toHaveText('In season now');
  // under the hero, above the first row
  const order = await page.locator('[data-testid="brand-shelf"], [data-row-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-row-id') ?? 'SHELF'));
  expect(order[0]).toBe('SHELF');
});

test('every tile opens a page with its stage and rows, without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  page.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await signIn(page);
  for (const id of ['season', ...BRANDS.map((b) => b.id)]) {
    await page.goto('/?date=2026-10-20');
    const tile = page.getByTestId(`brand-tile-${id}`);
    await tile.scrollIntoViewIfNeeded();
    await tile.click();
    await expect(page).toHaveURL(new RegExp(`/brand/${id}$`));
    const root = page.getByTestId('brand-page');
    await expect(root).toBeVisible();
    await expect(root).toHaveAttribute('data-brand', id);
    // rows, or an honest sentence (a service that isn't in this demo's data)
    await expect(page.locator('[data-testid="brand-stage"], [data-testid="brand-note"], [data-testid="brand-unavailable"]').first()).toBeVisible();
    const rows = await page.locator(`[data-testid="brand-page"] [data-row-id]`).count();
    const note = await page.getByTestId('brand-note').count();
    expect(rows > 0 || note > 0, `${id}: rows or a note`).toBe(true);
    if (id !== 'season') await expect(page.getByTestId('brand-stage')).toContainText(BRANDS.find((b) => b.id === id)!.tagline);
    await page.goBack();
    await expect(page.getByTestId('home')).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('each brand page has its own look: motif + accent differ across pages', async ({ page }) => {
  await signIn(page);
  const seen = new Map<string, string>();
  for (const id of ['marvel', 'pixar', 'starwars', 'netflix', 'natgeo', 'a24']) {
    await page.goto(`/brand/${id}`);
    const root = page.getByTestId('brand-page');
    await expect(root).toBeVisible();
    const motif = await root.getAttribute('data-motif');
    const accent = await root.evaluate((el) => getComputedStyle(el).getPropertyValue('--b-accent').trim());
    seen.set(id, `${motif}|${accent}`);
  }
  expect(new Set(seen.values()).size).toBe(seen.size);
});

test('the season page: Halloween on Oct 20; "Coming up" in a gap with a date and no empty tile', async ({ page }) => {
  await signIn(page);
  await page.goto('/brand/season?date=2026-10-20');
  await expect(page.getByTestId('brand-stage')).toContainText('Halloween');
  await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first()).toBeVisible();
  // 2026-01-10: nothing in season → the next one is Awards Season, 10 days away
  await page.goto('/?date=2026-01-10');
  const tile = page.getByTestId('brand-tile-season');
  await expect(tile).toBeVisible();
  await expect(page.getByTestId('season-line')).toContainText(/Coming up|tomorrow/);
  await tile.click();
  await expect(page.getByTestId('brand-note')).toContainText(/returns in \d+ days|returns tomorrow/);
  await page.getByTestId('brand-back-home').click();
});

test('Kids: only the family houses on the shelf; a grown-up brand page says it is not available', async ({ page }) => {
  await signIn(page, 'kids');
  const ids = await page.getByTestId('brand-shelf').locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('brand-tile-', '')));
  expect(ids[0]).toBe('season');
  expect(ids.slice(1)).toEqual(shelfBrands({ kids: true }).map((b) => b.id));
  for (const hidden of ['marvel', 'blumhouse', 'a24', 'netflix']) expect(ids).not.toContain(hidden);
  await page.goto('/brand/blumhouse');
  await expect(page.getByTestId('brand-unavailable')).toContainText('Kids');
});

test('D-pad: Right walks the shelf, Enter opens the tile, Back returns to Home', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-10-20');
  // the remote: Down from the hero's buttons lands on the shelf's first card (the season)
  for (let i = 0; i < 4 && !(await page.getByTestId('brand-tile-season').getAttribute('data-focused')); i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(250);
  }
  await expect(page.getByTestId('brand-tile-season')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-testid^="brand-tile-"][data-focused="true"]')).toHaveAttribute('data-testid', 'brand-tile-disney');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-testid^="brand-tile-"][data-focused="true"]')).toHaveAttribute('data-testid', 'brand-tile-marvel');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/brand\/marvel$/);
  await page.goBack();
  await expect(page.getByTestId('brand-shelf')).toBeVisible();
});
