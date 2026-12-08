// OK opens the title the ring is on, also after a row's titles changed order under it (fresh data replacing the cached page,
// 8 Dec 2026: "sometimes when I select one thing it opens a page for a different show or movie").
// Cards are keyed by title (React) but their D-pad keys are positions (ROW-<id>-<i>). The engine keeps the press handler and node a
// card registered under its CURRENT key but the ring callback of the card that MOUNTED with that key, so after a reorder the ring sat
// on one title and OK opened another.
import { expect, test, type Page } from '@playwright/test';

const focusedCard = (page: Page) => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? null);

async function tvSignIn(page: Page) {
  await page.goto('/profiles?layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?layout=tv');
  await expect.poll(() => focusedCard(page)).toBe('profile-edison');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('pin-password')).toBeFocused();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('home')).toBeVisible();
}

test('TV: after a row reorders under the ring, OK opens the title the ring is on', async ({ page }) => {
  // every in-app navigation, in order (the player may replace its own URL, so the address bar alone can't tell)
  await page.addInitScript(() => {
    const w = window as unknown as { __navs: string[] };
    w.__navs = [];
    const push = history.pushState.bind(history);
    history.pushState = (s: unknown, t: string, u?: string | URL | null) => { if (u) w.__navs.push(String(u)); return push(s, t, u); };
  });
  let reverse = false;
  await page.route('**/api/home*', async (route) => {
    // a full answer (no 304 reuse of the cached page) once the order is meant to change
    const headers = { ...route.request().headers() };
    if (reverse) delete headers['if-none-match'];
    const res = await route.fetch({ headers });
    const text = await res.text();
    let body: { rows?: { items?: unknown[] }[] };
    try {
      body = JSON.parse(text);
    } catch {
      return route.fulfill({ response: res, body: text }); // not a page answer (empty / 304)
    }
    if (reverse) for (const r of body.rows ?? []) if (Array.isArray(r.items) && r.items.length >= 2) r.items.reverse();
    await route.fulfill({ response: res, json: body });
  });
  await tvSignIn(page);
  // Continue Watching (was Up Next): the row a stopped play reorders (Edison's case: back on Home after watching, OK on the next title)
  await expect(page.locator('[data-fk^="ROW-continue-"], [data-fk^="ROW-upnext-"]').first()).toBeAttached({ timeout: 15_000 });
  const rowId = await page.evaluate(() => (document.querySelector('[data-fk^="ROW-continue-"]') ? 'continue' : 'upnext'));
  const ids = () => page.evaluate((id) => [...document.querySelectorAll(`[data-fk^="ROW-${id}-"]`)].filter((e) => !/-all$/.test(e.getAttribute('data-fk')!)).map((e) => e.getAttribute('data-testid')), rowId);
  await expect.poll(async () => (await ids()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  const before = await ids();
  const nav = (k: string) => page.evaluate((key) => (window as unknown as { __evsiuNav: { setFocus(k: string): void } }).__evsiuNav.setFocus(key), k);
  await nav(`ROW-${rowId}-0`);
  await expect.poll(() => focusedCard(page)).toBe(before[0]);
  // a play stopped (the app refetches every page) and the fresh answer reorders the row in place, under the ring
  reverse = true;
  await page.evaluate(() => window.dispatchEvent(new Event('evsiu:playback-stopped')));
  await expect.poll(ids, { timeout: 10_000 }).toEqual([...before].reverse());
  // the ring stays on one card, and the engine still has focus (the reorder must not drop it to nowhere)
  const rings = () => page.evaluate(() => [...document.querySelectorAll('[data-focused="true"]')].map((e) => e.getAttribute('data-fk')).join(','));
  const engineKey = () => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey(): string } }).__evsiuNav.getCurrentFocusKey());
  await expect.poll(rings).toBe(`ROW-${rowId}-0`);
  expect(await engineKey()).toBe(`ROW-${rowId}-0`);
  await nav(`ROW-${rowId}-0`);
  await page.waitForTimeout(300);
  // exactly one card shows the ring, and it is the card at the engine's key
  await expect.poll(rings).toBe(`ROW-${rowId}-0`);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(100);
  const ring = (await focusedCard(page))!;
  expect(ring).toBe(before[before.length - 1]);
  const want = ring.replace(/^continue-/, '');
  await page.evaluate(() => { (window as unknown as { __navs: string[] }).__navs.length = 0; });
  await page.keyboard.press('Enter'); // within the Hold-Select arrow guard (250 ms): the engine's own Enter path
  await expect.poll(() => page.evaluate(() => (window as unknown as { __navs: string[] }).__navs[0] ?? ''), { timeout: 10_000 }).toMatch(/\/(play|title)\//);
  const went = await page.evaluate(() => (window as unknown as { __navs: string[] }).__navs[0]!);
  expect(decodeURIComponent(went), `the ring was on ${want}`).toContain(`/${want}`);
});
