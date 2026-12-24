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
  await expect(page.getByTestId('home')).toBeVisible();
}

test('the shelf: the season is the first card, then every house, in order', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-10-20');
  const shelf = page.getByTestId('brand-shelf');
  await expect(shelf).toBeVisible();
  // seasons and holidays are a row of their own, above the brands
  const ids = [
    ...(await page.getByTestId('season-shelf').locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('brand-tile-', '')))),
    ...(await shelf.locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('brand-tile-', '')))),
  ];
  expect(ids[0]).toBe('season');
  // v36: a season-wide card (Fall) AND a card per holiday on now (Halloween …), then the houses
  expect(ids.filter((i) => i.startsWith('season-')).length).toBeGreaterThanOrEqual(1);
  expect(ids.filter((i) => !i.startsWith('season'))).toEqual(shelfBrands().map((b) => b.id));
  await expect(page.getByTestId('brand-tile-season')).toContainText('Fall');
  await expect(page.getByTestId('brand-tile-season-halloween')).toContainText('Halloween');
  await expect(page.getByTestId('season-line').first()).toHaveText('This season');
  // the label sits straight on the art: no glass plate, a scrim strength set for the picture, white lettering
  const st = page.getByTestId('brand-tile-season');
  expect(await st.locator('.bt-plate').count()).toBe(0);
  const lab = await st.evaluate((el) => {
    const t = el.querySelector('.bt-title') as HTMLElement;
    const x = el.querySelector('.bt-text') as HTMLElement;
    const a = el.getBoundingClientRect();
    const b = x.getBoundingClientRect();
    return { color: getComputedStyle(t).color, bf: getComputedStyle(x).backdropFilter, a: parseFloat(getComputedStyle(el).getPropertyValue('--st-a')), inside: b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1 };
  });
  expect(lab.color).toBe('rgb(255, 255, 255)');
  expect(['none', undefined, '']).toContain(lab.bf);
  expect(lab.a).toBeGreaterThanOrEqual(0.3);
  expect(lab.a).toBeLessThanOrEqual(0.9);
  expect(lab.inside).toBe(true);
  // under the hero, above the first row
  const order = await page.locator('[data-testid="season-shelf"], [data-testid="brand-shelf"], [data-row-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-row-id') ?? (e.getAttribute('data-testid') === 'season-shelf' ? 'SEASONS' : 'SHELF')));
  expect(order.slice(0, 2)).toEqual(['SEASONS', 'SHELF']);
});

test('every tile opens a page with its stage and rows, without errors', async ({ page }) => {
  const errors: string[] = [];
  // WebKit's words for a request that was still open when the test left the page (the same address, so nothing can refuse it)
  // (and Firefox's for a font: 2152398850 = NS_BINDING_ABORTED, cut off by leaving; any other font error still counts)
  const LEFT = /127\.0\.0\.1:\d+\/\S* due to access control checks|download failed .*status=2152398850/;
  page.on('pageerror', (e) => !LEFT.test(String(e.message)) && errors.push(String(e.message)));
  page.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && !LEFT.test(m.text()) && errors.push(m.text()));
  await signIn(page);
  test.slow(); // some twenty-five pages one after another
  for (const id of ['season', 'season-halloween', ...BRANDS.map((b) => b.id)]) {
    await page.goto('/?date=2026-10-20');
    const tile = page.getByTestId(`brand-tile-${id}`);
    // a house inside another tile (Pixar inside Disney+) is not on the shelf: it opens from its parent's page
    if (await tile.count()) {
      await tile.scrollIntoViewIfNeeded();
      await tile.click();
    } else await page.goto(`/brand/${id}`);
    await expect(page).toHaveURL(new RegExp(`/brand/${id}$`));
    const root = page.getByTestId('brand-page');
    await expect(root).toBeVisible();
    await expect(root).toHaveAttribute('data-brand', id);
    // rows, or an honest sentence (a service that isn't in this demo's data)
    await expect(page.locator('[data-testid="brand-stage"], [data-testid="brand-note"], [data-testid="brand-unavailable"]').first()).toBeVisible();
    const rows = await page.locator(`[data-testid="brand-page"] [data-row-id]`).count();
    const note = await page.getByTestId('brand-note').count();
    expect(rows > 0 || note > 0, `${id}: rows or a note`).toBe(true);
    if (!id.startsWith('season')) await expect(page.getByTestId('brand-stage')).toContainText(BRANDS.find((b) => b.id === id)!.tagline);
    // the page's last pieces (its season scene) are in before it is left: a piece cut off by leaving is an error in Firefox
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
    await page.goBack();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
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

test('the season page: Halloween on Oct 20; something is in season on every day of the year (Jan 10)', async ({ page }) => {
  await signIn(page);
  await page.goto('/brand/season?date=2026-10-20');
  await expect(page.getByTestId('brand-stage')).toContainText('Fall');
  await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first()).toBeVisible();
  await page.goto('/brand/season-halloween?date=2026-10-20');
  await expect(page.getByTestId('brand-stage')).toContainText('Halloween');
  await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first()).toBeVisible();
  // v34: every day of the year has something in season (Jan 10: Snow Days / Awards Season) — the tile is live, never "Coming up" or empty
  await page.goto('/?date=2026-01-10');
  const tile = page.getByTestId('brand-tile-season');
  await expect(tile).toBeVisible();
  await expect(page.getByTestId('season-line').first()).toContainText(/This season|In season now/);
  await tile.click();
  await expect(page.getByTestId('brand-stage')).toBeVisible();
  await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first()).toBeVisible();
});

test('Kids: only the family houses on the shelf; a grown-up brand page says it is not available', async ({ page }) => {
  await signIn(page, 'kids');
  // both shelves draw after Home's first rows: read them once their tiles are there
  await expect(page.getByTestId('season-shelf').locator('[data-testid^="brand-tile-"]').first()).toBeVisible();
  await expect(page.getByTestId('brand-shelf').locator('[data-testid^="brand-tile-"]').first()).toBeVisible();
  const ids = [
    ...(await page.getByTestId('season-shelf').locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('brand-tile-', '')))),
    ...(await page.getByTestId('brand-shelf').locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('brand-tile-', '')))),
  ];
  expect(ids[0]).toBe('season');
  expect(ids.filter((i) => !i.startsWith('season'))).toEqual(shelfBrands({ kids: true }).map((b) => b.id));
  for (const hidden of ['marvel', 'blumhouse', 'a24', 'netflix']) expect(ids).not.toContain(hidden);
  await page.goto('/brand/blumhouse');
  await expect(page.getByTestId('brand-unavailable')).toContainText('Kids');
});

test('D-pad: Right walks the shelf, Enter opens the tile, Back returns to Home', async ({ page }) => {
  await signIn(page);
  await page.goto('/?date=2026-10-20');
  await page.mouse.move(1, 1); // the season row is centred now: the pointer left over the profile picker would sit on one of its tiles and steal the focus (hover focuses)
  // the remote: Down from the hero's buttons lands on the shelf's first card (the season). The walk starts from the hero's Play itself:
  // the page's own first focus can come late on a loaded machine, and a press made before it (or a recovery onto the first row on screen)
  // sent the walk down the page instead of onto the shelf, which tested the runner's speed, not the D-pad
  const nav = () => page.evaluate(() => (window as unknown as { __evsiuNav?: { getCurrentFocusKey(): string | null } }).__evsiuNav?.getCurrentFocusKey() ?? null);
  await expect.poll(nav, { timeout: 10_000 }).toBeTruthy();
  await expect(page.locator('[data-fk="HERO-play"]')).toBeVisible();
  // and the shelf itself is laid out: a Down made while it was still arriving went on to the first row below it (CI: no tile focused)
  await expect(page.getByTestId('brand-tile-season')).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => {
    await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus(k: string): void } }).__evsiuNav.setFocus('HERO-play'));
    return nav();
  }, { timeout: 10_000 }).toBe('HERO-play');
  const focusedTile = () => page.locator('[data-testid^="brand-tile-"][data-focused="true"]').first().getAttribute('data-testid', { timeout: 500 }).catch(() => null);
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedTile, { timeout: 5000, message: `Down from the banner's Play; focus is on ${await nav()}` }).toBe('brand-tile-season');
  await expect(page.getByTestId('brand-tile-season')).toHaveAttribute('data-focused', 'true');
  // season-wide card, then the holiday cards, then the houses
  // the season row is its own row now: Right walks it card by card (as many cards as the date has) and Left walks back; Down from its first
  // card lands on the first house. Right past the last season card stays put (no jump to the brand row below: a row ends where it ends).
  const seasonIds = await page.getByTestId('season-shelf').locator('[data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  expect(seasonIds.length).toBeGreaterThanOrEqual(2);
  const step = async (key: 'ArrowRight' | 'ArrowLeft' | 'ArrowDown', want: string) => {
    await page.keyboard.press(key);
    await expect.poll(focusedTile, { timeout: 3000 }).toBe(want);
  };
  for (let i = 1; i < seasonIds.length; i++) await step('ArrowRight', seasonIds[i]!);
  const lastSeason = seasonIds[seasonIds.length - 1]!;
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  expect(await focusedTile()).toBe(lastSeason);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  expect(await focusedTile()).toBe(lastSeason);
  for (let i = seasonIds.length - 2; i >= 0; i--) await step('ArrowLeft', seasonIds[i]!);
  // the season row is centred, so Down lands on the house nearest below it (spatial nav), not always the first one: the one whose centre is closest to the focused card's
  const below = await page.evaluate((from) => {
    const c = (e: Element) => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
    const x = c(document.querySelector(`[data-testid="${from}"]`)!);
    const ids = [...document.querySelectorAll('[data-testid="brand-shelf"] [data-testid^="brand-tile-"]')].map((e) => ({ id: e.getAttribute('data-testid')!, d: Math.abs(c(e) - x) }));
    ids.sort((a, b) => a.d - b.d);
    return ids.map((i) => i.id);
  }, seasonIds[0]!);
  await page.keyboard.press('ArrowDown');
  // focus hand-over can mark both tiles for one frame (a strict locator throws on that instead of retrying): wait for the one focused tile
  const focusedOnly = () => page.locator('[data-testid^="brand-tile-"][data-focused="true"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')).join(' '));
  await expect.poll(focusedOnly).toBe(below[0]!);
  await page.keyboard.press('ArrowRight');
  const shelfIds = await page.locator('[data-testid="brand-shelf"] [data-testid^="brand-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  await expect.poll(focusedOnly).toBe(shelfIds[shelfIds.indexOf(below[0]!) + 1]!);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/brand/${shelfIds[shelfIds.indexOf(below[0]!) + 1]!.replace('brand-tile-', '')}$`));
  await page.goBack();
  // Home reveals as one piece (its rows' art first): on a loaded runner that took over the default 5 s
  await expect(page.getByTestId('brand-shelf')).toBeVisible({ timeout: 15_000 });
});
