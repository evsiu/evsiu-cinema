import { expect, test, type Page } from '@playwright/test';
async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const shot = (page: Page, n: string) => page.screenshot({ path: `test-results/audit/${n}.png` });
async function go(page: Page, url: string) { await page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url); await page.waitForTimeout(900); }
for (const mode of ['tv', 'phone'] as const) {
  test(`audit ${mode}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(mode === 'tv' ? { width: 1920, height: 1080 } : { width: 390, height: 844 });
    await signIn(page);
    if (mode === 'tv') await page.evaluate(() => { const h = document.documentElement; h.classList.add('layout-tv', 'kbd', 'glass-lite'); h.classList.remove('layout-web'); });
    await go(page, '/sports'); await shot(page, `${mode}-01-hub-watch`);
    await page.getByTestId('sports-view-scores').click().catch(() => {}); await page.waitForTimeout(500); await shot(page, `${mode}-02-hub-leagues`);
    for (const lg of ['nba', 'f1']) {
      await go(page, `/sports/league/${lg}`);
      await shot(page, `${mode}-03-${lg}-overview`);
      for (const tab of ['scores', 'standings', 'leaders', 'news']) { await page.getByTestId(`league-tab-${tab}`).click().catch(() => {}); await page.waitForTimeout(500); await shot(page, `${mode}-03-${lg}-${tab}`); }
    }
    await go(page, '/sports/league/nba'); await page.getByTestId('league-tab-scores').click().catch(() => {});
    await page.waitForTimeout(400);
    const hrefs = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="game-"], .sg-card')].slice(0, 3).map((e) => (e as HTMLElement).dataset.testid ?? e.className));
    console.log('cards', JSON.stringify(hrefs));
    await page.locator('.sg-card').first().click().catch(() => {}); await page.waitForTimeout(1200); await shot(page, `${mode}-04-game-a`);
    console.log('url', page.url());
    await page.mouse.wheel(0, 900); await page.waitForTimeout(500); await shot(page, `${mode}-04-game-b`);
  });
}
