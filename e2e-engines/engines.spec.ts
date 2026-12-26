// The TV layout on the two engines the Zidoo-class boxes use (19 Dec 2026): Gecko (the gecko build of the TV app, GeckoView)
// and Chromium 83 (the Z9X 8K's own system web view, still used by the standard build there). Every top-level page and subtab
// opens without a script error, and every flex row keeps its gap (Chromium 83 has no flexbox `gap`: web/src/app/flexGap.ts).
// Run: npx playwright test -c playwright.engines.config.ts  (CHROMIUM_83=/path/to/chrome for the Chromium 83 project)
import { expect, test, type Page } from '@playwright/test';
import { PAGES } from './pages';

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
        // layout boxes, not getBoundingClientRect: the focused item is scaled up into the gap by design
        .map((k) => ({ k, r: { left: k.offsetLeft, top: k.offsetTop, width: k.offsetWidth, height: k.offsetHeight, right: k.offsetLeft + k.offsetWidth } }))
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

/** a few pages per test, so they can run side by side */
const GROUP = 12;
const groups = Array.from({ length: Math.ceil(PAGES.length / GROUP) }, (_, i) => PAGES.slice(i * GROUP, (i + 1) * GROUP));

async function enter(page: Page): Promise<void> {
  // a fresh context per test: storage is already empty (a second goto to the same URL failed on Firefox with NS_ERROR_FAILURE)
  await page.goto('/profiles?layout=tv&mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.locator('html')).toHaveClass(/layout-tv/);
  // signed in for real: a page opened before that lands on "Who's watching?", and every check below would look at that page instead
  await expect(page).not.toHaveURL(/\/profiles/);
}

for (const [i, pages] of groups.entries()) {
  test(`pages ${i + 1}/${groups.length} on this engine (${pages[0]} …): they open, no script errors, rows keep their spacing`, async ({ page }) => {
    test.setTimeout(4 * 60_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
    await enter(page);
    const misses: string[] = [];
    for (const p of pages) {
      await page.goto(p);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(800);
      // the page's own crash note (components/PageBoundary.tsx) catches a render error before it becomes a script error
      if (await page.getByTestId('page-crash').count()) errors.push(`${p}: the page crashed`);
      if (!p.startsWith('/profiles') && new URL(page.url()).pathname.startsWith('/profiles')) errors.push(`${p}: "Who's watching?" opened instead`);
      if (!(await page.locator('#main').innerText()).trim()) errors.push(`${p}: the page is empty`);
      for (const m of await gapMisses(page)) misses.push(`${p} ${m}`);
    }
    expect(errors, 'errors').toEqual([]);
    expect(misses, 'flex rows closer than their gap').toEqual([]);
  });
}

test('the D-pad moves the focus on this engine', async ({ page, browserName }) => {
  await enter(page);
  await page.goto('/');
  // the ring is somewhere once the page is drawn (a busy machine needs more than a fixed wait: keys pressed before that go nowhere)
  const ring = () => page.evaluateHandle(() => (document.activeElement === document.body ? null : document.activeElement));
  await expect.poll(async () => (await ring()).evaluate((e) => !!e), `the ring is on something on ${browserName}`).toBe(true);
  await page.waitForTimeout(800);
  const from = await ring();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => from.evaluate((was) => !!document.activeElement && document.activeElement !== document.body && document.activeElement !== was), `focus moved with the D-pad on ${browserName}`).toBe(true);
});

test('a row whose ends are pushed in by auto margins keeps its gap (two tiles in the season row)', async ({ page }) => {
  await enter(page);
  const gap = (id: string) => page.evaluate((k) => {
    const [a, b] = Array.from(document.querySelectorAll<HTMLElement>(`#${k} > *`));
    return b!.offsetLeft - a!.offsetLeft - a!.offsetWidth;
  }, id);
  await page.evaluate(() => {
    const s = document.createElement('style');
    s.textContent = '.t-row{display:flex;gap:20px;width:600px}.t-row>*{width:100px;height:10px}.t-ends>:first-child{margin-left:auto}.t-ends>:last-child{margin-right:auto}';
    document.head.append(s);
    document.body.insertAdjacentHTML('beforeend', '<div class="t-row t-ends" id="t-two"><i></i><i></i></div><div class="t-row t-ends" id="t-late"><i></i></div>');
  });
  await expect.poll(() => gap('t-two')).toBe(20);
  // a second tile that comes later: the first one was also the last until then
  await page.waitForTimeout(100);
  await page.evaluate(() => document.getElementById('t-late')!.append(document.createElement('i')));
  await expect.poll(() => gap('t-late')).toBe(20);
});
