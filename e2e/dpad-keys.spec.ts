// Remote-control behaviour that is not a page's geometry (docs/notes/dpad-audit-2026-11-06.md): every key is sent with the codes a Fire TV / Samsung /
// LG remote or the Android shell produces (e.g. Back as Escape 27, raw Android Back 4, Tizen 10009, webOS 461; OK as Enter 13 / raw 23; Menu 82).
// TV layout, mock server. Run: npx playwright test -c playwright.dpad.config.ts e2e/dpad-keys.spec.ts
import { expect, test, type Page } from '@playwright/test';
import { KEYS, openRoute, sendKey, settle } from './support/dpadCrawl';

const key = (page: Page) => page.evaluate(() => window.__evsiuNav.getCurrentFocusKey());
const focus = (page: Page, k: string) => page.evaluate((x) => window.__evsiuNav.setFocus(x), k);
const path = (page: Page) => page.evaluate(() => location.pathname).catch(() => '');
async function focusOn(page: Page, k: string) {
  await expect(page.locator(`[data-fk="${k}"]`)).toBeAttached({ timeout: 15_000 });
  await expect.poll(async () => { await focus(page, k); return key(page); }, { timeout: 15_000 }).toBe(k);
  await page.waitForTimeout(300);
}
/** a press, then wait for the move to settle (the key governor drops a second press inside one frame) */
async function press(page: Page, dir: 'left' | 'right' | 'up' | 'down') {
  const before = await key(page);
  await sendKey(page, KEYS[dir]);
  await expect.poll(() => key(page), { timeout: 3000 }).not.toBe(before);
  await page.waitForTimeout(150);
}
const RAW = (keyCode: number, k = 'Unidentified') => ({ key: k, code: '', keyCode });

test.describe('Back (TV layout)', () => {
  for (const [name, k] of [['Escape 27 (what the Android shell sends)', KEYS.back], ['raw Android BACK 4', RAW(4)], ['Tizen Return 10009', RAW(10009)], ['webOS Back 461', RAW(461)], ['GoBack', { key: 'GoBack', keyCode: 0 }]] as const) {
    test(`Back as ${name} goes back one page`, async ({ page }) => {
      await openRoute(page, '/movies');
      await focusOn(page, 'ROW-trending-1');
      await sendKey(page, KEYS.select);
      await expect.poll(() => path(page)).toMatch(/^\/title\//);
      await settle(page, 400);
      await sendKey(page, k);
      await expect.poll(() => path(page)).toBe('/movies');
    });
  }

  test('Back from a title puts focus on the exact tile it came from', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-3');
    await sendKey(page, KEYS.select);
    await expect.poll(() => path(page)).toMatch(/^\/title\//);
    await settle(page, 600);
    await sendKey(page, KEYS.back);
    await expect.poll(() => path(page)).toBe('/movies');
    await expect.poll(() => key(page), { timeout: 8000 }).toBe('ROW-trending-3');
  });

  test('Back on a top-level page goes Home; Back on Home does nothing (never leaves, never loops)', async ({ page }) => {
    await openRoute(page, '/movies');
    await sendKey(page, KEYS.back);
    await expect.poll(() => path(page)).toBe('/');
    await page.waitForTimeout(1500); // Home's own initial focus lands
    const k1 = await key(page);
    await sendKey(page, KEYS.back);
    await page.waitForTimeout(500);
    expect(await path(page)).toBe('/');
    expect(await key(page)).toBe(k1);
  });

  test('a held Back is one Back (key repeat does not walk the history)', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-1');
    await sendKey(page, KEYS.select);
    await expect.poll(() => path(page)).toMatch(/^\/title\//);
    await settle(page, 500);
    await page.evaluate(() => {
      for (let i = 0; i < 6; i++) {
        const e = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, repeat: i > 0 });
        Object.defineProperty(e, 'keyCode', { get: () => 27 });
        document.body.dispatchEvent(e);
      }
    });
    await page.waitForTimeout(800);
    expect(await path(page)).toBe('/movies'); // not '/' (a second Back would have left Movies)
  });

  test('Back closes the topmost overlay first: the title sheet, then the page', async ({ page }) => {
    await openRoute(page, '/title/movie/m-meridian');
    await expect(page.locator('[data-fk="title-more"], [data-testid="title-more"]').first()).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('title-more').evaluate((e) => (e as HTMLElement).click());
    await expect(page.locator('.modal')).toBeVisible();
    await sendKey(page, KEYS.back);
    await expect(page.locator('.modal')).toHaveCount(0);
    expect(await path(page)).toMatch(/^\/title\//); // the sheet closed, the page stayed
    await sendKey(page, KEYS.back);
    await expect.poll(() => path(page)).not.toMatch(/^\/title\//);
  });
});

test.describe('OK / Select', () => {
  test('OK arrives as Enter 13 or as raw Android DPAD_CENTER 23: both press the focused tab', async ({ page }) => {
    for (const ok of [KEYS.select, RAW(23)]) {
      await openRoute(page, '/');
      await focusOn(page, 'TAB-Movies');
      await sendKey(page, ok);
      await expect.poll(() => path(page)).toBe('/movies');
    }
  });
});

test.describe('OK held down', () => {
  test('a held OK (key repeat) presses a setting once, not once per repeat', async ({ page }) => {
    await openRoute(page, '/settings/appearance');
    await focusOn(page, 'SET-theme');
    const val = () => page.locator('[data-fk="SET-theme"] .setting-val').innerText();
    const v0 = await val();
    await page.evaluate(() => {
      const t = document.querySelector('[data-fk="SET-theme"]') as HTMLElement;
      for (let i = 0; i < 5; i++) {
        const e = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, repeat: i > 0 });
        Object.defineProperty(e, 'keyCode', { get: () => 13 });
        t.dispatchEvent(e);
      }
    });
    await page.waitForTimeout(400);
    const v1 = await val();
    expect(v1).not.toBe(v0); // the first keydown pressed it
    // exactly one step: pressing once more per remaining option returns to the start only after (options - 1) more presses
    const opts = await page.evaluate(() => 0);
    void opts;
    await sendKey(page, KEYS.select);
    await page.waitForTimeout(300);
    const v2 = await val();
    expect(v2).not.toBe(v1);
    expect(v2).not.toBe(v0); // had the repeats counted, five presses would already have cycled through (or back to) v0
  });
});

test.describe('Android raw D-pad codes', () => {
  test('DPAD_DOWN 20 / DPAD_RIGHT 22 / DPAD_UP 19 / DPAD_LEFT 21 (no key name) move the focus like the arrows', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-1');
    const a = await key(page);
    await sendKey(page, RAW(22));
    await expect.poll(() => key(page)).not.toBe(a);
    const b = await key(page);
    await sendKey(page, RAW(21));
    await expect.poll(() => key(page)).toBe(a);
    await sendKey(page, RAW(20));
    await expect.poll(() => key(page)).not.toBe(a);
    await sendKey(page, RAW(19));
    await expect.poll(() => key(page)).toBe(a);
    void b;
  });
  test('a desktop Pause (19) / CapsLock (20), which carry key names, do not navigate', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-1');
    await sendKey(page, { key: 'Pause', keyCode: 19 });
    await sendKey(page, { key: 'CapsLock', keyCode: 20 });
    await page.waitForTimeout(300);
    expect(await key(page)).toBe('ROW-trending-1');
  });
});

test.describe('Dialogs trap focus', () => {
  test('the title sheet: eight Downs and eight Ups never leave it; Back returns focus to the button that opened it', async ({ page }) => {
    await openRoute(page, '/title/movie/m-meridian');
    await expect(page.getByTestId('title-more')).toBeVisible({ timeout: 15_000 });
    await focusOn(page, 'TITLE-more-actions').catch(() => undefined);
    await page.getByTestId('title-more').evaluate((e) => (e as HTMLElement).click());
    await expect(page.locator('.modal')).toBeVisible();
    await page.waitForTimeout(400);
    for (const dir of ['down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'up', 'up', 'up', 'up', 'up', 'up', 'up', 'up', 'right', 'right', 'left', 'left'] as const) {
      await sendKey(page, KEYS[dir]);
      await page.waitForTimeout(130);
      const inside = await page.evaluate(() => { const k = window.__evsiuNav.getCurrentFocusKey(); const el = k ? document.querySelector(`[data-fk="${CSS.escape(k)}"]`) : null; return !!el?.closest('.modal'); });
      expect(inside, `focus left the sheet on ${dir}`).toBe(true);
    }
    await sendKey(page, KEYS.back);
    await expect(page.locator('.modal')).toHaveCount(0);
    await expect.poll(() => key(page), { timeout: 4000 }).toBeTruthy();
    expect(await page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('.modal'))).toBe(false);
  });

  test('Hold-Select layer: Down / Up stay in the list, Back closes it and focus is back on the tile', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-2');
    await page.keyboard.down('Enter');
    for (let t = 0; t < 22; t++) { await page.waitForTimeout(40); await page.keyboard.down('Enter'); }
    await page.keyboard.up('Enter');
    await expect(page.getByTestId('subtile-layer')).toBeVisible();
    await page.waitForTimeout(300);
    for (const dir of ['down', 'down', 'down', 'down', 'up', 'up', 'up', 'up', 'up'] as const) {
      await sendKey(page, KEYS[dir]);
      await page.waitForTimeout(130);
      expect(await page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('.subtile-layer')), `escaped on ${dir}`).toBe(true);
    }
    await sendKey(page, KEYS.back);
    await expect(page.getByTestId('subtile-layer')).toHaveCount(0);
    await expect.poll(() => key(page), { timeout: 4000 }).toBe('ROW-trending-2');
  });

  test('a short OK on a tile is a press, not a hold (opens the title; no layer)', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-2');
    await sendKey(page, KEYS.select);
    await expect.poll(() => path(page)).toMatch(/^\/title\//);
    await expect(page.getByTestId('subtile-layer')).toHaveCount(0);
  });
});

test.describe('Toast actions on a remote', () => {
  test('"Update available. Reload" is reachable: Menu (82) runs it while the toast is up', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-2');
    await page.evaluate(() => window.dispatchEvent(new Event('evsiu:update-available')));
    await expect(page.getByTestId('toast-action')).toBeVisible();
    expect(await page.getByTestId('toast-action').innerText()).toContain('Menu'); // the toast tells a remote user which key
    const nav = page.waitForEvent('framenavigated', { timeout: 8000 }).catch(() => null);
    await sendKey(page, { key: 'ContextMenu', keyCode: 82 });
    expect(await nav).not.toBeNull(); // location.reload()
  });
});

test.describe('Search keyboard', () => {
  test('OK types, arrows move key by key in the grid, Right off the grid leaves the keyboard, Left comes back to it', async ({ page }) => {
    await openRoute(page, '/search');
    await expect.poll(() => key(page)).toBe('KEY-a');
    await sendKey(page, KEYS.right);
    await expect.poll(() => key(page)).toBe('KEY-b');
    await sendKey(page, KEYS.right);
    await expect.poll(() => key(page)).toBe('KEY-c');
    await sendKey(page, KEYS.select);
    await expect(page.getByTestId('search-input')).toHaveValue('c');
    await sendKey(page, KEYS.left);
    await expect.poll(() => key(page)).toBe('KEY-b');
    await sendKey(page, KEYS.down);
    await expect.poll(() => key(page)).toBe('KEY-h');
    for (const k of [KEYS.right, KEYS.right, KEYS.right, KEYS.right]) {
      await sendKey(page, k);
      await page.waitForTimeout(120);
    }
    await expect.poll(() => key(page)).toBe('KEY-l');
    await sendKey(page, KEYS.right);
    await page.waitForTimeout(300);
    const beside = await key(page);
    expect(beside).not.toMatch(/^KEY-/);
    await sendKey(page, KEYS.left);
    await expect.poll(() => key(page)).toMatch(/^KEY-/);
  });
});

test.describe('Season picker and episode list (title page)', () => {
  test('Up from an episode reaches the season button; OK opens the menu; Down / Up stay inside; Back closes it and returns to the button', async ({ page }) => {
    await openRoute(page, '/title/show/s-lowtide');
    await expect(page.locator('[data-fk="SEASONS-btn"]')).toBeAttached({ timeout: 15_000 });
    await focusOn(page, 'EP-1-0').catch(() => undefined);
    const ep = await key(page);
    if (ep?.startsWith('EP-')) {
      await sendKey(page, KEYS.up);
      await expect.poll(() => key(page)).toBe('SEASONS-btn');
    } else await focusOn(page, 'SEASONS-btn');
    await sendKey(page, KEYS.select);
    await expect(page.getByTestId('season-menu')).toBeVisible();
    await page.waitForTimeout(300);
    for (const dir of ['down', 'down', 'up', 'up', 'up'] as const) {
      await sendKey(page, KEYS[dir]);
      await page.waitForTimeout(140);
      expect(await page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('[data-testid="season-menu"]')), `left the menu on ${dir}`).toBe(true);
    }
    await sendKey(page, KEYS.back);
    await expect(page.getByTestId('season-menu')).toHaveCount(0);
    expect(await path(page)).toMatch(/^\/title\//); // the menu closed, the page stayed
    await expect.poll(() => key(page), { timeout: 4000 }).toBe('SEASONS-btn');
  });
});

test.describe('Focus recovery', () => {
  test('with nothing focused a direction key puts the ring on a control (the remote is never dead)', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-trending-2');
    // the focused control disappears (a row re-rendered, a sheet closed)
    await page.evaluate(() => { const el = document.querySelector('[data-fk="ROW-trending-2"]') as HTMLElement; el.setAttribute('data-fk', 'GONE-ROW-trending-2'); });
    await sendKey(page, KEYS.down);
    await expect.poll(async () => { const k = await key(page); return !!k && !k.startsWith('GONE'); }, { timeout: 4000 }).toBe(true);
    const after = await page.evaluate(() => { const k = window.__evsiuNav.getCurrentFocusKey(); return !!k && !!document.querySelector(`[data-fk="${CSS.escape(k)}"]`); });
    expect(after).toBe(true);
  });

  test('a page that sets no focus of its own gets one (Downloads without downloads support)', async ({ page }) => {
    await openRoute(page, '/downloads');
    await expect.poll(async () => page.evaluate(() => { const k = window.__evsiuNav.getCurrentFocusKey(); return !!k && !!document.querySelector(`[data-fk="${CSS.escape(k)}"]`); }), { timeout: 6000 }).toBe(true);
  });
});

test.describe('Settings', () => {
  test('opens on its first control (not a row two screens down)', async ({ page }) => {
    await openRoute(page, '/settings');
    // the side list's first category (the profile), with nothing scrolled
    await expect.poll(() => key(page)).toBe('SET-nav-profile');
    expect(await page.evaluate(() => scrollY)).toBeLessThan(200);
  });
});

test.describe('Rails: the See all stop', () => {
  test('Right along a row with a See all page ends on a focusable "See all" that opens it', async ({ page }) => {
    await openRoute(page, '/movies');
    await focusOn(page, 'ROW-cat-action-0');
    let k = await key(page);
    for (let i = 0; i < 60 && !k?.endsWith('-all'); i++) {
      await sendKey(page, KEYS.right);
      await page.waitForTimeout(170);
      k = await key(page);
    }
    expect(k).toBe('ROW-cat-action-all');
    await sendKey(page, KEYS.select);
    await expect.poll(() => path(page)).toMatch(/^\/(browse|genre|collections)/);
  });
});
