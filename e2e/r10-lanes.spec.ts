// Round 10: seasonal / collection lanes on Home, checked by really scrolling (a full-page capture outruns lazy
// loading): every lane fills its cards once it is in view — never a bare header; a lane with no titles renders
// nothing (no ornament, no header); row placeholders and loading lanes show skeleton cards, not empty space.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, date: string) {
  await page.goto(`/profiles?mockSpeed=6&date=${date}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&date=${date}`);
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const laneState = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="lane-"]:not([data-testid^="lane-loading"])')].map((l) => {
      const r = l.getBoundingClientRect();
      return {
        id: l.getAttribute('data-collection'),
        inView: r.top < innerHeight && r.bottom > 0,
        header: !!l.querySelector('.row:not(.lane-loading) .row-title'),
        cards: l.querySelectorAll('.row:not(.row-placeholder) .card').length,
        placeholder: !!l.querySelector('.row-placeholder:not(.lane-loading)'),
        loading: !!l.querySelector('.lane-loading'),
        ornament: !!l.querySelector('.row-ornament'),
        skeletons: l.querySelectorAll('.skeleton').length,
      };
    }),
  );

test('Halloween: every seasonal / collection lane fills its cards when scrolled into view; empty lanes render nothing', async ({ page }) => {
  await signIn(page, '2026-10-20');
  await expect(page.getByTestId('seasonal-section')).toBeVisible();
  const seen = new Map<string, { cards: number; header: boolean; ornament: boolean }>();
  // scroll down the page a screen at a time, letting each lane load
  for (let y = 0; y < 40; y++) {
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(450);
    for (const l of await laneState(page)) {
      if (!l.inView) continue;
      // a lane in view is either loading (skeleton cards), a row with cards, or nothing at all
      if (l.header && !l.placeholder) expect(l.cards, `lane ${l.id}: header without cards`).toBeGreaterThan(0);
      if (l.ornament) expect(l.header || l.placeholder, `lane ${l.id}: ornament without a row`).toBe(true);
      if (l.loading) expect(l.skeletons, `lane ${l.id}: loading without skeletons`).toBeGreaterThan(0);
      if (l.placeholder) expect(l.skeletons, `lane ${l.id}: placeholder row without skeleton cards`).toBeGreaterThan(0);
      if (l.cards || !seen.has(l.id!)) seen.set(l.id!, { cards: l.cards, header: l.header, ornament: l.ornament });
    }
    const atEnd = await page.evaluate(() => innerHeight + scrollY >= document.scrollingElement!.scrollHeight - 4);
    if (atEnd) break;
  }
  // once settled, every lane in the document is either filled or empty (never a header alone, never a lone ornament)
  await page.waitForTimeout(1500);
  for (const l of await laneState(page)) {
    if (l.loading) continue;
    if (!l.header) expect(l.ornament, `lane ${l.id}: lone ornament`).toBe(false);
  }
  const filled = [...seen.values()].filter((x) => x.cards > 0).length;
  expect(filled, 'at least the Halloween lanes filled').toBeGreaterThanOrEqual(2);
});

test('row placeholders below the fold carry skeleton cards (no bare headers)', async ({ page }) => {
  await signIn(page, '2026-07-15');
  const ph = page.locator('.row-placeholder:not(.lane-loading)').first();
  await expect(ph).toHaveCount(1);
  expect(await ph.locator('.skeleton').count()).toBeGreaterThan(3);
});
