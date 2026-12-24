// A part of the app (a page's script or stylesheet) whose first request is lost: Safari cancels the ones a page before it was still
// loading, a phone drops one on a weak connection. It is asked for again; the page never reloads itself for it (24 Dec 2026).
import { expect, test, type Page } from '@playwright/test';

async function home(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
/** loses requests for each file that fits (the nth request, at the page's mth load), and counts the page's own loads */
async function lose(page: Page, file: RegExp, isLost: (nth: number, load: number) => boolean) {
  const asked = new Map<string, number>();
  let loads = 0;
  page.on('request', (r) => { if (r.isNavigationRequest()) loads++; });
  await page.route(file, (r) => {
    const url = r.request().url().split('?')[0]!;
    const n = (asked.get(url) ?? 0) + 1;
    asked.set(url, n);
    return isLost(n, loads) ? r.abort() : r.continue();
  });
  return { asked, loads: () => loads };
}

for (const [what, file] of [['script', /assets\/leaguePage-[\w-]+\.js/], ['stylesheet', /assets\/leaguePage-[\w-]+\.css/]] as const) {
  test(`a page's ${what} whose first request is lost is asked for again`, async ({ page }) => {
    await home(page);
    const lost = await lose(page, file, (nth) => nth === 1);
    await page.goto('/sports/league/nba');
    await expect(page.getByTestId('league-page')).toBeVisible();
    expect(Math.max(...lost.asked.values()), 'the first request was lost').toBeGreaterThan(1);
    await page.waitForTimeout(800);
    expect(lost.loads(), 'times the page loaded').toBe(1);
  });
}

test('a part that stays away still reloads the page once, into the build that has it', async ({ page }) => {
  await home(page);
  const lost = await lose(page, /assets\/leaguePage-[\w-]+\.js/, (_nth, load) => load === 1);
  await page.goto('/sports/league/nba').catch(() => {}); // (the reload may cut this load off)
  await expect(page.getByTestId('league-page')).toBeVisible();
  expect(lost.loads()).toBe(2);
});
