// Batch 7: the same D-pad walk in every engine and at every size: Home, TV layout (keyboard), 6 rows down and back, none skipped, ring on screen,
// and the page scroll animation settles on the row line. Run by the chromium / firefox / webkit projects of playwright.b7x.config.ts.
import { expect, test, type Page } from '@playwright/test';

async function signInKb(page: Page, layout: string) {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const cur = (page: Page) => page.evaluate(() => (window as any).__evsiuNav.getCurrentFocusKey() as string);

for (const layout of ['tv', 'web']) {
  test(`Home ${layout}: six rows down and back, in order, ring on screen`, async ({ page }) => {
    test.setTimeout(120_000);
    await signInKb(page, layout);
    await page.goto(`/?mockSpeed=6&layout=${layout}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    await page.evaluate(() => (window as any).__evsiuNav.setFocus('HERO-play'));
    await page.waitForTimeout(600);
    const down: string[] = [await cur(page)];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(450);
      down.push(await cur(page));
      const m = await page.evaluate(() => {
        const el = document.querySelector(`[data-fk="${(window as any).__evsiuNav.getCurrentFocusKey()}"]`) as HTMLElement;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: innerHeight - r.bottom };
      });
      expect(m.top, `${down[down.length - 1]} above the screen`).toBeGreaterThanOrEqual(-1);
      expect(m.bottom, `${down[down.length - 1]} below the screen`).toBeGreaterThanOrEqual(-1);
    }
    expect(new Set(down).size, down.join(' > ')).toBe(down.length);
    expect(down.slice(1).every((k) => !/^(TAB|TOP)/.test(k))).toBeTruthy();
    for (let i = down.length - 2; i >= 0; i--) {
      await page.keyboard.press('ArrowUp');
      await page.waitForTimeout(450);
      expect(await cur(page)).toBe(down[i]);
    }
    // the page scroll animation has finished: nothing is still moving
    let y1 = await page.evaluate(() => scrollY);
    let settled = false;
    for (let i = 0; i < 12 && !settled; i++) {
      await page.waitForTimeout(350);
      const y2 = await page.evaluate(() => scrollY);
      settled = y2 === y1;
      y1 = y2;
    }
    expect(settled, 'scroll animation settles').toBe(true);
  });
}
