// The TV layout on the two engines the Zidoo-class boxes use (19 Dec 2026): Gecko (the gecko build of the TV app, GeckoView)
// and Chromium 83 (the Z9X 8K's own system web view, still used by the standard build there). Every top-level page and subtab
// opens without a script error, and every flex row keeps its gap (Chromium 83 has no flexbox `gap`: web/src/app/flexGap.ts).
// Run: npx playwright test -c playwright.engines.config.ts  (CHROMIUM_83=/path/to/chrome for the Chromium 83 project)
import { expect, test, type Page } from '@playwright/test';

const PAGES = [
  '/', '/movies', '/shows', '/sports', '/live', '/live/channels', '/live/recordings', '/mylist', '/search', '/browse', '/collections',
  '/genre/scifi', '/brand/marvel', '/service/netflix', '/title/movie/m-meridian', '/title/show/s-lowtide', '/person/p-elias',
  '/settings/playback', '/settings/appearance', '/settings/about', '/settings/install', '/sports/f1', '/sports/olympics', '/downloads',
];

/** flex rows whose children sit closer together than the row's own `gap` (what a missing flexbox gap looks like) */
async function gapMisses(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      if (el.closest('svg')) continue;
      const cs = getComputedStyle(el);
      if (cs.display !== 'flex' && cs.display !== 'inline-flex') continue;
      if (!cs.flexDirection.startsWith('row')) continue;
      const gap = parseFloat(cs.columnGap);
      if (!(gap > 0)) continue;
      const kids = Array.from(el.children)
        .filter((k): k is HTMLElement => k instanceof HTMLElement && getComputedStyle(k).position !== 'absolute' && getComputedStyle(k).position !== 'fixed' && getComputedStyle(k).display !== 'none' && getComputedStyle(k).display !== 'contents')
        .map((k) => ({ k, r: k.getBoundingClientRect() }))
        .filter((x) => x.r.width > 0 && x.r.height > 0);
      for (let i = 1; i < kids.length; i++) {
        const a = kids[i - 1].r;
        const b = kids[i].r;
        // same line only (a wrapped item starts a new line)
        if (Math.abs(a.top - b.top) > Math.min(a.height, b.height) / 2) continue;
        const dist = cs.flexDirection === 'row-reverse' ? a.left - b.right : b.left - a.right;
        if (dist < gap - 1.5) {
          const name = `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0, 2).join('.') : ''}`;
          out.push(`${name}: ${dist.toFixed(1)}px < gap ${gap}px`);
          break;
        }
      }
    }
    return out;
  });
}

test('every page on this engine: no script errors, rows keep their spacing', async ({ page, browserName }) => {
  test.setTimeout(8 * 60_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  // a fresh context per test: storage is already empty (a second goto to the same URL failed on Firefox with NS_ERROR_FAILURE)
  await page.goto('/profiles?layout=tv&mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.locator('html')).toHaveClass(/layout-tv/);
  const misses: string[] = [];
  for (const p of PAGES) {
    await page.goto(p);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(800);
    for (const m of await gapMisses(page)) misses.push(`${p} ${m}`);
  }
  // D-pad moves the focus on the TV layout
  await page.goto('/');
  await page.waitForTimeout(800);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement && document.activeElement !== document.body), `focus after D-pad on ${browserName}`).toBe(true);
  expect(errors, 'script errors').toEqual([]);
  expect(misses, 'flex rows closer than their gap').toEqual([]);
});
