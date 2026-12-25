// Browse all (Movies / TV Shows → "Browse all"): the 4K chip is gone, Language lists languages and filters the grid, and the grid is
// windowed (a long list keeps the DOM small, the D-pad still walks it). Mock mode (MockSource): /browse?browseSynth=N pads the demo catalog.
import { expect, test } from '@playwright/test';
import { press } from './support/dpad';

test.beforeEach(async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
});

for (const [path, kind, label] of [['/movies', 'movie', 'movies'], ['/shows', 'show', 'tv shows']] as const) {
  test(`${path}: no 4K chip; Browse all opens the ${kind} grid; Language filters it`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByTestId('browse-all')).toBeVisible();
    await expect(page.locator('.kind-actions')).not.toContainText('4K');
    await page.getByTestId('browse-all').click();
    await expect(page).toHaveURL(new RegExp(`/browse\\?kind=${kind}`));
    await expect(page.getByTestId('browse-page')).toBeVisible();
    await expect(page.locator('.title-grid .poster-card').first()).toBeVisible();
    await expect(page.getByTestId('filter-bar')).not.toContainText('4K');
    expect(label).toBeTruthy();
    // Language: Enter on the chip lists the languages; choosing one filters the grid by original language
    await page.goto(path);
    await page.getByTestId(`kind-${kind}-language`).click();
    await expect(page.getByTestId('language-picker')).toBeVisible();
    await expect(page.getByTestId('language-picker')).not.toContainText('4K');
    await page.getByTestId('lang-any').click();
    await expect(page).toHaveURL(/language=any/);
    await expect(page.getByTestId('filter-language')).toContainText('Any language');
    await page.getByTestId('filter-language').click();
    await page.getByTestId('lang-ja').click();
    await expect(page).toHaveURL(/language=ja/);
    await expect(page.getByTestId('language-picker')).toHaveCount(0);
    // (the demo catalog has no original language on most titles, so the grid's own filtering is covered by tests/contract/browse-language.test.ts)
    await expect(page.getByTestId('filter-language')).toContainText('Japanese');
    await expect(page.locator('.title-grid .poster-card').first()).toBeVisible();
  });
}

test('Browse all: 2000 titles keep the DOM small and the D-pad walks the whole list', async ({ page }) => {
  await page.goto('/browse?kind=movie&browseSynth=2000');
  await expect(page.locator('.title-grid .poster-card').first()).toBeVisible();
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
  }
  const loaded = Number((await page.getByTestId('result-count').textContent())!.split(' ')[0]);
  expect(loaded).toBeGreaterThanOrEqual(120);
  // (a very fast scroll keeps a few more rows ready until the next slow one: that one comes first, then the count)
  await page.evaluate(() => window.scrollBy(0, -2));
  await expect.poll(() => page.locator('.title-grid .poster-card').count()).toBeLessThan(90);
  expect(await page.evaluate(() => document.getElementsByTagName('*').length)).toBeLessThan(2500);
  // D-pad: down through the rows moves focus by one row of cards at a time and keeps it on screen
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId('filter-kind-movie').focus();
  const seen: string[] = [];
  for (let i = 0; i < 14; i++) {
    await press(page, 'ArrowDown');
    seen.push((await page.locator('[data-focused="true"]').first().getAttribute('data-fk')) ?? '');
  }
  const idx = seen.map((k) => /^BROWSE-(\d+)$/.exec(k)?.[1]).filter(Boolean).map(Number);
  expect(idx.length).toBeGreaterThan(3);
  for (let i = 1; i < idx.length; i++) expect(idx[i]! - idx[i - 1]!).toBeGreaterThan(0);
  const box = await page.locator('[data-focused="true"]').first().boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(1080);
});

// Safari on CI, 24 and 25 Dec 2026: the press chose a card left over from the bottom of the list, which was then taken away
test('Browse all: Down right after a jump to the top goes to the first row, not to a row of the old place', async ({ page }) => {
  await page.goto('/browse?kind=movie&browseSynth=2000');
  await expect(page.locator('.title-grid .poster-card').first()).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
  }
  await page.evaluate(() => {
    (document.querySelector('[data-testid="filter-kind-movie"]') as HTMLElement).focus({ preventScroll: true });
    window.scrollTo(0, 0);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  await expect(page.locator('[data-focused="true"]').first()).toHaveAttribute('data-fk', /^BROWSE-\d$/);
  await expect(page.locator('[data-focused="true"]').first()).toBeInViewport();
});

test('Back from a title returns to the same card in the Browse grid', async ({ page }) => {
  await page.goto('/browse?kind=movie');
  await expect(page.locator('.title-grid .poster-card').first()).toBeVisible();
  await page.getByTestId('filter-kind-movie').focus();
  let fk = '';
  for (let i = 0; i < 12 && !/^BROWSE-/.test(fk); i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    fk = (await page.locator('[data-focused="true"]').first().getAttribute('data-fk')) ?? '';
  }
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(250);
  }
  fk = (await page.locator('[data-focused="true"]').first().getAttribute('data-fk')) ?? '';
  expect(fk).toMatch(/^BROWSE-\d+$/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/(movie|title)\//);
  await page.goBack();
  await expect(page.getByTestId('browse-page')).toBeVisible();
  await expect(page.locator(`[data-fk="${fk}"]`)).toHaveAttribute('data-focused', 'true');
});
