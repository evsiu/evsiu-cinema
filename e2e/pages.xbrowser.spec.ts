// Every page of the app on every browser family and screen size (playwright.xbrowser.config.ts): it opens without a script error, shows
// its content, fits the width of the screen (no sideways scrolling) and keeps every control reachable; then the everyday actions.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh, reload } from './support/reload';

const PAGES = [
  '/', '/movies', '/shows', '/sports', '/sports/f1', '/sports/olympics', '/live', '/live/channels', '/live/recordings', '/mylist', '/search', '/browse',
  '/collections', '/genre/scifi', '/brand/marvel', '/service/netflix', '/title/movie/m-meridian', '/title/show/s-lowtide', '/person/p-elias', '/downloads',
  '/settings/playback', '/settings/appearance', '/settings/about', '/settings/install',
];

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
/** in-app navigation, the way a tap goes through the router */
const go = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);

/** what sticks out of the screen: the page itself scrolling sideways, or a button cut by the edge outside a row that scrolls */
const cutOff = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const w = document.documentElement.clientWidth;
    const extra = document.documentElement.scrollWidth - w;
    if (extra > 1) out.push(`page is ${extra}px too wide`);
    const scrolls = (el: Element | null): boolean => {
      for (let e = el; e && e !== document.body; e = e.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(e).overflowX)) return true;
      return false;
    };
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, a, input, [role="button"]'))) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight * 3 || getComputedStyle(el).visibility === 'hidden') continue;
      if ((r.right > w + 2 || r.left < -2) && !scrolls(el.parentElement)) out.push(`${el.dataset.testid ?? el.className} at ${Math.round(r.left)}..${Math.round(r.right)} of ${w}`);
    }
    return out;
  });

test('every page opens, without a script error, inside the screen', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const bad: string[] = [];
  let at = '';
  // "ResizeObserver loop…" is the browser's own note that a size change found while it was laying out is told one frame later (the ResizeObserver
  // standard); nothing in the app threw, and nothing is lost. WebKit reports it as a page error now and then, on a busy machine only.
  page.on('pageerror', (e) => { if (!/^ResizeObserver loop/.test(e.message)) bad.push(`${at}: ${e.message}`); });
  await signIn(page);
  for (at of PAGES) {
    await go(page, at);
    await expect.poll(() => page.evaluate(() => (document.querySelector('main, .page') as HTMLElement | null)?.innerText.trim().length ?? 0), { message: at }).toBeGreaterThan(20);
    await page.waitForTimeout(600);
    for (const c of await cutOff(page)) bad.push(`${at}: ${c}`);
  }
  expect(bad).toEqual([]);
});

test('pages opened from scratch, one after another, never take the browser down', async ({ page }) => {
  // Safari can lose a script the page before was still loading (22 Dec 2026, twice in CI). It never asks for that script again on the same
  // page (nor do Firefox and Chromium 85), so the app reloads the page, once a minute at most: allowed here, but only once, and the page
  // asked for must open all the same. The error says what came before.
  const said: string[] = [];
  const t0 = Date.now();
  const note = (x: string) => void said.push(`${Date.now() - t0} ${x}`);
  page.on('console', (m) => { if (m.text().startsWith('[evsiu]')) note(m.text()); });
  page.on('requestfailed', (r) => { if (/\.(js|css)(\?|$)/.test(r.url())) note(`failed ${new URL(r.url()).pathname} ${r.failure()?.errorText ?? ''}`); });
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) note(`at ${new URL(f.url()).pathname}`); });
  await signIn(page);
  // full loads with the files already in the cache: this is where Samsung's browser crashed (web/src/app/cssProps.ts)
  for (const url of ['/', '/title/movie/m-meridian', '/live', '/search', '/title/show/s-lowtide', '/sports', '/mylist', '/']) {
    note(`open ${url}`);
    await page.goto(url);
    const words = () => page.evaluate(() => (document.querySelector('main, .page') as HTMLElement | null)?.innerText.trim().length ?? 0)
      .catch((e: Error) => { if (/context was destroyed/.test(e.message)) return 0; throw e; });
    await expect.poll(words, { message: url }).toBeGreaterThan(20).catch((e: Error) => { throw new Error(`${e.message}\n${said.slice(-25).join('\n')}`); });
    expect(new URL(page.url()).pathname).toBe(url);
  }
  expect(said.filter((x) => x.includes('a script did not load')).length, said.join('\n')).toBeLessThanOrEqual(1);
});

test('Home scrolls to its end and back, rows fill in on the way', async ({ page }) => {
  await signIn(page);
  const rows = page.locator('[data-row-id]');
  await expect(rows.first()).toBeVisible();
  let last = -1;
  for (let i = 0; i < 40; i++) {
    await page.evaluate(() => window.scrollBy(0, innerHeight * 0.8));
    await page.waitForTimeout(150);
    const y = await page.evaluate(() => scrollY);
    if (y === last) break;
    last = y;
  }
  expect(last).toBeGreaterThan(500);
  // at the bottom there are titles, not a blank screen (rows are built in small slices, so a busy machine needs a moment)
  await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('[data-testid^="card-"], [data-row-id] a, [data-row-id] button')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; }).length), { timeout: 5000 }).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});

test('search, open a result, add it to My List, find it there, remove it', async ({ page }) => {
  await signIn(page);
  await go(page, '/search');
  await expect(page.getByTestId('search-page')).toBeVisible();
  const box = page.locator('input[type="search"], .search-page input, [data-testid="search-input"]').first();
  await box.click();
  await box.pressSequentially('tangram');
  await expect(box).toHaveValue('tangram');
  await page.locator('[data-testid^="card-"]').filter({ hasText: /Tangram/i }).first().click();
  await expect(page.getByTestId('title-page')).toBeVisible();
  const star = page.getByTestId('title-mylist');
  await expect(star).toBeVisible();
  const label = await star.getAttribute('aria-label');
  await star.click();
  await expect(star).not.toHaveAttribute('aria-label', label!);
  await go(page, '/mylist');
  const tile = page.locator('[data-testid^="card-"]').filter({ hasText: /Tangram/i });
  if (label === 'Add to My List') await expect(tile.first()).toBeVisible();
  else await expect(tile).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('title-mylist')).toBeVisible();
  await page.getByTestId('title-mylist').click();
  await expect(page.getByTestId('title-mylist')).toHaveAttribute('aria-label', label!);
});

test('Live: the guide is there, a channel search narrows it, recordings open', async ({ page }) => {
  await signIn(page);
  await go(page, '/live');
  await expect(page.getByTestId('live-page')).toBeVisible();
  await expect(page.locator('.gp').first()).toBeVisible({ timeout: 20_000 });
  await go(page, '/live/channels');
  await expect(page.locator('.channel-tile').first()).toBeVisible();
  const all = await page.locator('.channel-tile').count();
  const name = (await page.locator('.channel-tile').first().innerText()).trim().split('\n').find((t) => /[a-z]{3}/i.test(t))!;
  const find = page.getByTestId('live-find');
  if ((await find.evaluate((e) => e.tagName)) !== 'INPUT') await find.click();
  const input = page.locator('.live-page input').first();
  await input.fill(name);
  await expect.poll(() => page.locator('.channel-tile').count()).toBeLessThan(all);
  await expect(page.locator('.channel-tile').first()).toBeVisible();
  await go(page, '/live/recordings');
  await expect(page.getByTestId('live-page')).toBeVisible();
});

test('a setting changed stays changed after a reload', async ({ page }) => {
  await signIn(page);
  await go(page, '/settings/playback');
  const row = page.getByTestId('setting-autoplayNext');
  const value = row.locator('.setting-val');
  await expect(value).toBeVisible();
  const was = (await value.innerText()).trim();
  await row.click();
  await expect(value).not.toHaveText(was);
  const now = (await value.innerText()).trim();
  await page.waitForTimeout(500);
  await reload(page);
  await expect(value).toHaveText(now);
});

test('leaving a page that is still loading goes where you asked, not back to it', async ({ page }) => {
  await signIn(page);
  // the page's own scripts are slow, so they are still on their way when the person leaves (Safari and Firefox then cancel them)
  await page.route(/\/assets\/(?!index-)[^/]*\.js/, async (r) => {
    await new Promise((res) => setTimeout(res, 1500));
    await r.continue().catch(() => undefined);
  });
  await page.goto('/title/movie/m-meridian', { waitUntil: 'commit' });
  await page.waitForTimeout(800);
  await page.evaluate(() => void setTimeout(() => (location.href = '/live'), 0));
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 15_000 }).toBe('/live');
  await page.waitForTimeout(2500);
  expect(new URL(page.url()).pathname).toBe('/live');
});
