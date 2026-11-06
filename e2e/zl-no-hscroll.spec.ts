// zl: no page may scroll sideways. The categorised Cast & Crew grid once measured 624px on a 390px phone (movie and show
// pages slid right); the Change Picture grid did the same at tablet width. Checks the non-sports pages at phone/tablet/desktop widths.
import { expect, test } from '@playwright/test';

const ROUTES = ['/', '/movies', '/shows', '/live', '/mylist', '/downloads', '/search?q=christmas', '/settings', '/settings/picture', '/profiles/new', '/title/movie/m-meridian', '/title/show/s-lowtide', '/person/p-mara'];
for (const w of [360, 390, 768, 1024]) {
  test(`no horizontal scroll at ${w}px`, async ({ browser }) => {
    test.setTimeout(180_000);
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    await page.goto('/profiles?mockSpeed=6&layout=web&date=2026-07-15');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/profiles?mockSpeed=6&layout=web&date=2026-07-15');
    await page.getByTestId('profile-edison').click();
    await expect(page.getByTestId('home')).toBeVisible();
    const bad: string[] = [];
    for (const r of ROUTES) {
      await page.goto(r);
      await page.waitForTimeout(1100);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      if (sw > w + 1) bad.push(`${r} scrollWidth=${sw}`);
    }
    expect(bad).toEqual([]);
    await ctx.close();
  });
}
