// No page waits for one slow part (24 Dec 2026: the Crunchyroll page stood grey for 25 s because one extra list of twelve was slow; the tests
// had never made a single list slow). Every page is opened once to see what it asks the server for; then again and again, each time with ONE
// of those requests never answered. The page must still show itself, and say nothing went wrong. The request a page is made of (the title of
// a title page) may of course hold it: those are listed in CORE, and only those.
import { expect, test, type Page } from '@playwright/test';

/** page → what it is made of: without this answer there is nothing to show */
const PAGES: Record<string, RegExp | null> = {
  '/': /\/api\/home$/,
  '/movies': /\/api\/(movies|browse|kind|home)/,
  '/shows': /\/api\/(shows|browse|kind|home)/,
  '/sports': /\/api\/sports$/,
  '/live': /\/api\/live$/,
  '/mylist': /\/api\/mylist$/,
  '/search': null,
  '/browse': null,
  '/collections': null,
  '/brand/disney': null,
  '/genre/drama': /\/api\/genre\//,
  '/title/movie/tmdb-movie-900001': /\/api\/title\/movie\/[^/]+$/,
  '/downloads': null,
  '/settings/playback': null,
};
/** never a part of a page: pictures, sound and picture, and what the app does in the background */
const NOT_A_PART = /\/api\/(img|avatar-art|stream|livehls|preview|client-log|feel|config|profiles|login|events|voice|version|index|probe|remote|together)/;

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  const pin = page.getByTestId('pin-password');
  await pin.waitFor({ timeout: 4000 }).then(async () => { await pin.fill('1234'); await page.keyboard.press('Enter'); }, () => undefined);
  await expect(page.getByTestId('home')).toBeVisible();
}
/** up = the page is no longer a loading shape and has something to read */
const up = (page: Page) => page.evaluate(() => {
  const p = document.querySelector('.page');
  return !!p && p.getAttribute('aria-busy') !== 'true' && (p as HTMLElement).innerText.trim().length > 20;
}).catch(() => false);
const said = (page: Page) => page.evaluate(() => /something went wrong|couldn.t (load|open)|can.t reach/i.exec((document.querySelector('.page') as HTMLElement | null)?.innerText ?? '')?.[0] ?? null);

/** the full pass found these on the live server on a phone (24 Dec 2026): the made-up titles are all short, out and complete */
test('odd titles fit a phone: not out yet, a very long name, a very long studio list', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 360, height: 740 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page);
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft';
  const ODD: Array<[string, Record<string, unknown>]> = [
    ['not out yet', { availability: { state: 'none' }, source: undefined, unreleased: { label: 'Not released yet — Sep 28, 2031', until: '2031-09-28' } }],
    ['a long name', { title: `The Extraordinarily Long and Winding Story of ${long}`, logo: undefined }],
    ['many studios', { facts: { status: 'Post Production', countries: ['United Kingdom', 'United States of America'], networks: [], companies: [long, 'Legendary Pictures Entertainment', 'Villeneuve Films'].map((name) => ({ name })), originalTitle: long, originalLanguage: 'English', keywords: ['based on young adult dystopian novel', 'post-apocalyptic future'], links: [], score: 7.1, votes: 12345 } }],
  ];
  for (const [name, odd] of ODD) {
    await page.route('**/api/title/movie/*', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: { ...(await res.json()), ...odd } }); });
    await page.goto('/title/movie/tmdb-movie-900001');
    await expect(page.getByTestId('title-page')).toBeVisible();
    await expect.poll(() => up(page)).toBe(true);
    await page.waitForTimeout(500);
    const wide = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      return document.documentElement.scrollWidth <= w ? [] : Array.from(document.querySelectorAll('.page *')).filter((e) => e.getBoundingClientRect().right > w + 1 && !e.children.length).slice(0, 5).map((e) => `${e.tagName}.${e.className} "${e.textContent?.slice(0, 40)}"`);
    });
    expect(wide, `${name}: wider than the phone`).toEqual([]);
    await page.unroute('**/api/title/movie/*');
  }
  await context.close();
});

test('a server that says "slow down" is waited for, not shown as an error', async ({ page }) => {
  await signIn(page);
  let refused = 0;
  await page.route('**/api/title/movie/*', (r) => (refused++ < 2 ? r.fulfill({ status: 429, headers: { 'retry-after': '1' }, json: { error: 'Too many requests', code: 'rate_limited' } }) : r.continue()));
  await page.goto('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect.poll(() => up(page)).toBe(true);
  expect(refused).toBe(3);
  expect(await said(page)).toBeNull();
});

const only = process.env.SLOW_PAGE;
for (const [path, core] of Object.entries(PAGES)) {
  if (only && path !== only) continue;
  test(`${path} never waits for one slow part`, async ({ page }) => {
    test.setTimeout(6 * 60_000);
    await signIn(page);
    let held = '';
    let asked: string[] = [];
    await page.route('**/api/**', async (r) => {
      const u = new URL(r.request().url());
      if (r.request().method() === 'GET' && !NOT_A_PART.test(u.pathname)) asked.push(u.pathname);
      if (held && u.pathname === held) return; // never answered
      return r.continue().catch(() => undefined);
    });
    // a page opened from scratch: nothing kept from before can stand in for the answer
    await page.goto(path);
    await expect.poll(() => up(page), { timeout: 20_000 }).toBe(true);
    await page.waitForTimeout(1500);
    const parts = [...new Set(asked)];
    const bad: string[] = [];
    const blank = path; // (the address of the page under test)
    for (const part of parts) {
      if (core?.test(part)) continue;
      held = '';
      await page.goto('about:blank');
      held = part;
      asked = [];
      const t0 = Date.now();
      await page.goto(blank);
      const ok = await expect.poll(() => up(page), { timeout: 6000 }).toBe(true).then(() => true, () => false);
      if (!asked.includes(part)) continue; // not asked for this time
      if (!ok) bad.push(`${part} holds the whole page`);
      else {
        const s = await said(page);
        if (s) bad.push(`${part}: the page says "${s}"`);
        console.log(`slow part ${path}: without ${part} up in ${Date.now() - t0} ms`);
      }
    }
    console.log(`slow part ${path}: ${parts.length} parts`);
    expect(bad).toEqual([]);
  });
}
