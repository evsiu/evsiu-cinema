// Search shows everything: "christmas" lists every match (a page at a time, with totals and Load more), the library and the titles that can be
// got are split, themes are browsable from the empty Search screen, a theme page lists them all, and the D-pad reaches Load more.
// Mock mode: ?synthSearch=60 pads the demo catalog with 60 Christmas films and 20 series (a third of them in the library).
import { expect, test, type Page } from '@playwright/test';
import { reload } from './support/reload';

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
  // the button can go away under the click when the next page has already loaded on its own (the checks below cover both)
  if (await more.count()) await more.click({ timeout: 10_000 }).catch(() => undefined);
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

// 10 Dec (Edison: "do we have to press Enter when we search?"): no field waits for Enter. Browse's "Search everything" opens the
// full Search at the first letter and typing carries on there; a page whose own list has nothing that matches hands over by itself.
test('page search fields never wait for Enter: Browse hands over at once and keeps the typing; Back does not bounce', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/browse');
  await page.getByTestId('browse-find').click();
  await page.keyboard.type('the', { delay: 60 });
  await expect(page.getByTestId('search-page')).toBeVisible();
  await expect(page.getByTestId('search-input')).toBeFocused();
  await page.keyboard.type(' long', { delay: 60 });
  await expect(page.getByTestId('search-input')).toHaveValue(/^the long$|^t.*long$/);
  await expect(page.getByTestId('result-total')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('browse-page')).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId('browse-page')).toBeVisible(); // stays: no jump back to Search
});

// 24 Dec: the glow's code arrives after the field, and went around it: the field was made anew under the typing, which lost the keyboard
test('the glow on the search field arrives without taking the field away from someone who is typing', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await signIn(page);
  await page.route(/border-beam|BorderBeam|index\.es-/, async (r) => (await held, r.continue()));
  await page.goto('/search?layout=web&fx=full');
  const field = page.getByTestId('search-input');
  await field.click();
  await page.keyboard.type('lo');
  release();
  await expect(page.locator('.line-beam')).toBeAttached();
  await expect(field).toBeFocused();
  await page.keyboard.type('ng');
  await expect(field).toHaveValue('long');
});

test('TV: the Movies search field opens the grid keyboard on the Search page, limited to movies', async ({ page }) => {
  await signIn(page);
  await page.goto('/movies');
  await page.getByTestId('kind-movie-find-field').click();
  await expect(page.getByTestId('search-keyboard')).toBeVisible();
  await expect(page).toHaveURL(/\/search\?in=movie/);
});

// 10 Dec (Edison: switch the TV keyboard to other languages, Chinese included): the language key cycles EN / 简 / 繁 / あ / 한
test('TV keyboard languages: pinyin picks a character, Hangul builds syllables, the choice is remembered', async ({ page }) => {
  await signIn(page);
  await page.goto('/search?layout=tv');
  await expect(page.getByTestId('kb-lang')).toHaveText('EN');
  // the page puts the ring on "a" as it opens: moved before that, it went back to "a" and OK typed the letter
  await expect(page.getByTestId('kb-a')).toHaveAttribute('data-focused', 'true');
  const tap = async (k: string) => {
    await page.evaluate((key) => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus(key), `KEY-${k}`);
    await page.waitForTimeout(60);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(60);
  };
  await tap('lang');
  await expect(page.getByTestId('kb-lang')).toHaveText('简');
  for (const k of 'ai') await tap(k);
  await expect(page.getByTestId('search-input')).toHaveValue('ai'); // still composing
  await expect(page.getByTestId('kb-cand-0')).toHaveText('爱');
  await tap('cand-0');
  await expect(page.getByTestId('search-input')).toHaveValue('爱');
  await expect(page.getByTestId('kb-cand-0')).toHaveCount(0);
  await tap('clear');
  for (let i = 0; i < 3; i++) await tap('lang'); // 繁, あ, 한
  await expect(page.getByTestId('kb-lang')).toHaveText('한');
  for (const k of 'ㅎㅏㄴㄱㅜㄱ') await tap(k);
  await expect(page.getByTestId('search-input')).toHaveValue('한국');
  await reload(page);
  await expect(page.getByTestId('kb-lang')).toHaveText('한');
});
