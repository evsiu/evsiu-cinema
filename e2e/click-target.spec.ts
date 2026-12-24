// What you click is what happens (9 Dec 2026). Each test locks in one way a press used to land on something else:
//  - the player was one instance re-pointed at each new /play target: a channel opened from the Live strip while a film sat in the
//    corner player showed the film's backdrop and kept its session, and a slow start for the old target could still begin after the switch;
//  - a pointer press left the D-pad ring where the page put it (Home: the hero's Play), so the next Enter / OK started the hero title;
//  - every visible control must be the element the pointer hits at its centre: no overlay, scrim or hidden layer may sit on top of one.
import { expect, test, type Page } from '@playwright/test';
import { mobile } from './support/phone';
import { waitForPlayback } from './support/player';
import { loadFresh } from './support/reload';

async function signIn(page: Page, q = '') {
  await loadFresh(page, `/profiles${q}`);
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, `/profiles${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** an in-app navigation (one document), the way the router moves on a press */
const push = (page: Page, url: string, replace = false) =>
  page.evaluate(([u, r]) => { history[r ? 'replaceState' : 'pushState']({}, '', u as string); window.dispatchEvent(new PopStateEvent('popstate')); }, [url, replace] as const);

test('a channel opened while a film is in the corner player plays the channel, with nothing of the film on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await signIn(page, '?mockSpeed=6');
  await page.goto('/search');
  await expect(page.getByTestId('search-page')).toBeVisible();
  await push(page, '/play/s-orbit?episode=s-orbit-s2e6&restart=1');
  await waitForPlayback(page, 0.5);
  await page.goBack();
  await expect(page.getByTestId('mini-player')).toBeVisible();
  // the channel takes a moment to start (a slow NAS): the loading screen is on long enough to see what it shows
  await page.evaluate(() => void ((window as unknown as { __evsiuMockPlayDelay?: Record<string, number> }).__evsiuMockPlayDelay = { 'ch-3-1': 1500 }));
  await push(page, '/play/ch-3-1?channel=1');
  await expect(page.getByTestId('mini-player')).toHaveCount(0);
  // never the film's backdrop under the loader, never the film's session
  for (let i = 0; i < 40; i++) {
    expect(await page.locator('.player-loading-bg').count()).toBe(0);
    if (await page.locator('.vp.is-live').count()) break;
    await page.waitForTimeout(100);
  }
  await expect(page.locator('.vp.is-live')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.locator('.vp.is-live')).toBeVisible();
});

test('a slow start for the previous target never starts after you picked another one', async ({ page }) => {
  await signIn(page, '?mockSpeed=6');
  await page.goto('/search');
  await expect(page.getByTestId('search-page')).toBeVisible();
  // the film's start answers late (a slow NAS): by then a channel has been picked
  await page.evaluate(() => void ((window as unknown as { __evsiuMockPlayDelay?: Record<string, number> }).__evsiuMockPlayDelay = { 's-orbit': 2500 }));
  await push(page, '/play/s-orbit?episode=s-orbit-s2e6&restart=1');
  await expect(page.getByTestId('player')).toBeVisible();
  await page.waitForTimeout(300);
  await push(page, '/play/ch-3-1?channel=1', true);
  await expect(page.locator('.vp.is-live')).toBeVisible({ timeout: 15_000 });
  // past the film's late answer: still the channel
  await page.waitForTimeout(3500);
  await expect(page.locator('.vp.is-live')).toBeVisible();
  await expect(page).toHaveURL(/\/play\/ch-3-1/);
});

test('a click moves the D-pad ring to what was clicked, so Enter afterwards presses the same thing (not the hero)', async ({ page }) => {
  await signIn(page);
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'))).toBe('hero-play');
  const list = page.getByTestId('hero-list');
  await list.click();
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'))).toBe('hero-list');
  // the page did not scroll for it
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  await expect(page).not.toHaveURL(/\/play\//);
});

// ---- the hit test: every control on every main page, at each device size, is what a click at its centre lands on ----
const SIZES = {
  desktop: { width: 1920, height: 1080 },
  laptop: { width: 1366, height: 768 },
  tablet: { width: 1024, height: 1366 },
  phone: { width: 390, height: 844 },
  tv: { width: 1920, height: 1080 },
} as const;
const PAGES = ['/', '/movies', '/shows', '/live', '/sports', '/mylist', '/search', '/settings', '/browse'];

async function covered(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const desc = (e: Element | null) => (e ? `${e.tagName.toLowerCase()}${e.getAttribute('data-testid') ? `[${e.getAttribute('data-testid')}]` : ''}.${String((e as HTMLElement).className || '').split(/\s+/).slice(0, 2).join('.')}` : 'nothing');
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('[data-fk], button, a[href]')) {
      if (el.closest('[data-nofocus]') && !el.matches('button, a')) continue;
      if ((el as HTMLButtonElement).disabled) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.pointerEvents === 'none' || Number(cs.opacity) < 0.05) continue;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      // a control scrolled out of its rail / sheet is not on screen
      let clipped = false;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (/(hidden|auto|scroll|clip)/.test(s.overflowX + s.overflowY)) {
          const ar = a.getBoundingClientRect();
          if (x < ar.left || x > ar.right || y < ar.top || y > ar.bottom) { clipped = true; break; }
        }
      }
      if (clipped) continue;
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === el || el.contains(hit)) continue; // (no hit: the point is outside the layout viewport, e.g. under a phone's browser bar)
      // scrolled under the app's own fixed / sticky chrome (top bar, phone tab bar, a sticky jump rail) that is drawn on screen: the person
      // sees the bar there and clicks the bar. Anything else on top (an invisible layer, a scrim, a hidden sheet, a stray box) is a bug.
      let chrome: Element | null = null;
      for (let a: Element | null = hit; a && a !== document.body; a = a.parentElement) {
        const p = getComputedStyle(a).position;
        if (p === 'fixed' || p === 'sticky') { chrome = a; break; }
      }
      let seen = !!chrome;
      for (let a: Element | null = hit; seen && a && a !== document.body; a = a.parentElement) if (Number(getComputedStyle(a).opacity) < 0.05) seen = false;
      if (chrome && seen && !chrome.contains(el)) continue;
      out.push(`${desc(el)} is under ${desc(hit)}`);
    }
    return out;
  });
}

for (const [name, size] of Object.entries(SIZES)) {
  test(`hit test, ${name}: every visible control is what a click at its centre lands on`, async ({ browser }) => {
    test.setTimeout(240_000);
    const touch = name === 'phone' || name === 'tablet';
    const ctx = await browser.newContext({ viewport: size, hasTouch: touch, ...(name === 'phone' ? mobile(browser.browserType().name()) : {}) });
    const page = await ctx.newPage();
    const q = name === 'tv' ? '?layout=tv' : '';
    await signIn(page, q);
    const bad: string[] = [];
    for (const p of PAGES) {
      await page.goto(`${p}${q}`);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(1200);
      for (const y of [0, 700, 1400]) {
        await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' as ScrollBehavior }), y);
        await page.waitForTimeout(450);
        for (const c of await covered(page)) bad.push(`${p} @${y}: ${c}`);
      }
    }
    await ctx.close();
    expect([...new Set(bad)]).toEqual([]);
  });
}

// 9 Dec 2026, Fire TV: the ring sat on Severance (Ready to play) and OK opened The Greatest, a tile in a row above. OK on a tile went to
// "the first lit tile in the page", so any tile above that still showed a stale highlight took the press. OK now presses the tile the
// D-pad engine is on, whatever else on the page looks lit.
test('OK opens the tile the ring is on, even when a tile in a row above still looks lit', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signIn(page, '?layout=tv');
  // down the page until the ring is on a poster card with another poster card above it in the page
  let ring: string | null = null;
  for (let i = 0; i < 14 && !ring; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(350);
    ring = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-focused="true"]');
      const id = el?.getAttribute('data-testid') ?? '';
      if (!el || !el.hasAttribute('data-hold') || !id.startsWith('card-')) return null;
      const all = Array.from(document.querySelectorAll<HTMLElement>('[data-hold][data-testid^="card-"]'));
      return all.findIndex((c) => c.getAttribute('data-testid') !== id) < all.indexOf(el) ? id : null;
    });
  }
  expect(ring, 'reached a poster row below another poster row').toBeTruthy();
  // a stale highlight on a different tile earlier in the page (what the Fire TV showed)
  const stale = await page.evaluate((r) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>('[data-hold][data-testid^="card-"]')).find((c) => c.getAttribute('data-testid') !== r)!;
    el.setAttribute('data-focused', 'true');
    el.classList.add('is-focused');
    return el.getAttribute('data-testid');
  }, ring);
  expect(stale).not.toBe(ring);
  await page.keyboard.press('Enter');
  const id = ring!.replace(/^card-/, '');
  await expect(page).toHaveURL(new RegExp(`/title/(movie|show)/${id}$`));
});
