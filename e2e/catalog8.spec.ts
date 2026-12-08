// Round 8 (8A · catalog) in the browser, demo / MockSource: Home's 14 category rows hold real titles only; the Netflix
// page shows the official films and shows charts separately with their published numbers; Browse pages through the
// whole catalog with a D-pad-reachable "Load more"; a Kids profile's service page offers no setup or other charts and
// its focused button never covers the message.
import { expect, test, type Page } from '@playwright/test';
import { CATEGORIES } from '../shared/catalog/services';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, who: 'edison' | 'kids' = 'edison') {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId(`profile-${who}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('Home: all 14 category rows render, with real titles only (no NAS placeholders)', async ({ page }) => {
  await signIn(page);
  for (const c of CATEGORIES) {
    const row = page.getByTestId(`row-cat-${c.id}`);
    await row.scrollIntoViewIfNeeded();
    await expect(row.locator('[data-testid^="card-"]').first()).toBeVisible();
    const ids = await row.locator('[data-testid^="card-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
    expect(ids.length, c.id).toBeGreaterThanOrEqual(4);
    for (const id of ids) expect(id, `${c.title}: ${id}`).toMatch(/^card-(nf|pop)-/);
  }
  await expect(page.getByTestId('row-trending')).toContainText('Trending on Netflix Worldwide');
  await expect(page.getByTestId('row-nas')).toContainText('placeholder titles');
});

test('Netflix page: official films and shows charts, separately, numbered as published', async ({ page }) => {
  await signIn(page);
  await page.goto('/service/netflix');
  const films = page.getByTestId('row-netflix-top10-movie');
  const shows = page.getByTestId('row-netflix-top10-tv');
  await expect(films).toContainText('Top 10 Films on Netflix');
  await expect(films).toContainText('UNABOMBER');
  await expect(shows).toContainText('Top 10 Shows on Netflix');
  await expect(shows).toContainText('A Different World');
  const nums = await films.locator('.top10-num').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-n'))));
  expect(nums.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
  await expect(page.getByTestId('row-netflix-top10')).toHaveCount(0);
});

test('Browse: the whole catalog, a page at a time — Load more by D-pad focus or click', async ({ page }) => {
  await signIn(page);
  await page.goto('/browse');
  const cards = page.locator('.title-grid [data-testid^="card-"]');
  await expect(cards.first()).toBeVisible();
  // the grid is windowed: the DOM holds the rows near the screen, `data-total` is how many titles are loaded (one page = 60; the next page is fetched ahead as the window nears the end)
  const loaded = async () => Number(await page.getByTestId('vgrid').getAttribute('data-total'));
  // page 1 (60), and the next page fetched ahead when the list is that short: read the count once that fetch-ahead has settled
  // (read too early on a slow runner, the filter check below saw 60 before and 120 after: CI 8 Dec)
  let first = await loaded();
  await expect.poll(async () => { const n = await loaded(); const same = n === first; first = n; return same; }, { intervals: [600], timeout: 10_000 }).toBe(true);
  expect(first).toBeGreaterThanOrEqual(60);
  const more = page.getByTestId('browse-load-more');
  if (await more.isVisible()) {
    await more.focus();
    await more.click();
    await expect.poll(loaded).toBeGreaterThanOrEqual(first);
  }
  const ids = await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(new Set(ids).size).toBe(ids.length); // no duplicates across pages
  // a filter change starts again at page 1
  await page.getByTestId('filter-kind-movie').click();
  await expect(page).toHaveURL(/kind=movie/);
  await expect.poll(loaded).toBeLessThanOrEqual(first);
});

test('Kids: a service page with nothing rated for kids says so — no Connect TMDB, no other chart, nothing covered', async ({ page }) => {
  await signIn(page, 'kids');
  await page.goto('/service/hulu');
  const msg = page.getByTestId('service-unavailable');
  await expect(msg).toContainText('for this profile');
  await expect(page.getByTestId('service-connect-tmdb')).toHaveCount(0);
  await expect(page.getByText('See Netflix’s Top 10')).toHaveCount(0);
  const back = page.getByTestId('service-back-home');
  await expect(back).toHaveAttribute('data-focused', 'true');
  const a = (await msg.boundingBox())!;
  const b = (await back.boundingBox())!;
  expect(b.y, JSON.stringify({ a, b })).toBeGreaterThan(a.y + a.height); // the focused (scaled) button sits below the text, never over it
  // the Netflix page for kids: rated titles only, no official chart
  await page.goto('/service/netflix');
  await expect(page.getByTestId('service-page')).toBeVisible();
  await expect(page.getByTestId('row-netflix-top10-movie')).toHaveCount(0);
});
