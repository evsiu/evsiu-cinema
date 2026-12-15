// Sports hub reopened on a remembered view (sessionStorage evsiu.sports.view): the remote's first focus lands on that
// view's tab, never on an element of another view (the Leagues list does not exist on Watch or Home), and Down then
// moves into the view's own content.
import { expect, test, type Page } from '@playwright/test';
import { signIn, VPS } from './support/sportsLayout';

const tv = VPS.find((v) => v.tv) ?? VPS[0];
const focusedTestId = (page: Page) => page.evaluate(() => document.querySelector('.is-focused')?.getAttribute('data-testid') ?? null);
const focusedInside = (page: Page, sel: string) => page.evaluate((s) => !!document.querySelector('.is-focused')?.closest(s), sel);

for (const view of ['watch', 'scores', 'home'] as const) {
  test(`reopening Sports on ${view} puts TV focus on that view's tab, and Down reaches the view`, async ({ page }) => {
    await signIn(page, tv);
    await page.evaluate((v) => sessionStorage.setItem('evsiu.sports.view', v), view);
    await page.goto('/sports?mockSpeed=6&mockQuiet=0&layout=tv');
    await expect(page.getByTestId(`sports-view-${view}`)).toHaveClass(/\bon\b/);
    await expect.poll(() => focusedTestId(page), { timeout: 10_000 }).toBe(`sports-view-${view}`);
    if (view !== 'scores') expect(await page.getByTestId('lr-list').count()).toBe(0);
    // D-pad Down leaves the title bar (tabs, then tools) and lands on something the open view drew
    for (let i = 0; i < 3 && (await focusedInside(page, '.sp-titlebar')); i++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(150);
    }
    await expect.poll(() => focusedInside(page, '.sp-titlebar')).toBe(false);
    expect(await page.evaluate(() => !!document.querySelector('.is-focused')?.closest('[data-testid="sports-page"]'))).toBe(true);
  });
}
