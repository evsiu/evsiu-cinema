// Hold-Select "Spotlight Stack" (web/src/components/SubtileLayer.tsx, nav/hold.ts, nav/holdKeys.ts) on the real tiles, with real key / mouse / touch
// input. TV layout at 1080p for the D-pad flow; desktop for mouse + the libraries.dev pieces; a phone for touch. Set B15_SHOTS=/dir to write pictures.
import { devices, expect, test, type Page } from '@playwright/test';

const SHOTS = process.env.B15_SHOTS;

async function signIn(page: Page, q = '&layout=tv') {
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const focus = (page: Page, k: string) => page.evaluate((x) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(x), k);
const layer = (page: Page) => page.getByTestId('subtile-layer');

/** focus a tile by its D-pad key and wait until it is the focused one (and the page has settled) */
async function focusTile(page: Page, k: string) {
  await expect(page.locator(`[data-fk="${k}"]`)).toBeAttached();
  await page.locator(`[data-fk="${k}"]`).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  // the page's own initial focus can land after the first try: set it until it sticks
  // (sticking is seen on the screen, not in the engine alone: asked for apart, the page took the focus back in between and the tile was
  // waited for in vain, CI 27 Dec 2026)
  const lit = () => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-fk') ?? null);
  await expect.poll(async () => {
    if ((await key(page)) !== k) await focus(page, k);
    await page.waitForTimeout(100);
    return [await key(page), await lit()];
  }, { timeout: 15_000 }).toEqual([k, k]);
  await page.waitForTimeout(450);
}

/** OK held for `ms` (real keydown, auto-repeat like a remote, then keyup) */
async function holdOk(page: Page, ms: number) {
  await page.keyboard.down('Enter');
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await page.waitForTimeout(40);
    await page.keyboard.down('Enter'); // the OS auto-repeat: keydown with repeat=true
  }
  await page.keyboard.up('Enter');
}

const box = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; });

async function geometry(page: Page) {
  const vp = page.viewportSize()!;
  const panel = await box(page, '[data-testid="subtile-panel"]');
  // the spotlight hole is the tile as drawn (its box plus whatever its focus look scales or draws outside it)
  const hole = await page.getByTestId('subtile-spot').count() ? (await page.getByTestId('subtile-spot').getAttribute('data-hole'))!.split(',').map(Number) : null;
  const lift = hole ? { l: hole[0]!, t: hole[1]!, w: hole[2]!, h: hole[3]!, r: hole[0]! + hole[2]!, b: hole[1]! + hole[3]! } : null;
  // nothing cut off: every label fits, the panel is inside the screen, and the lifted tile does not overlap the panel
  const labels = await page.locator('.subtile-item .si-label').evaluateAll((els) => els.map((e) => ({ t: e.textContent, over: e.scrollWidth - e.clientWidth })));
  expect(panel.l, 'panel left inside the screen').toBeGreaterThanOrEqual(0);
  expect(panel.r, 'panel right inside the screen').toBeLessThanOrEqual(vp.width);
  expect(panel.t, 'panel top inside the screen').toBeGreaterThanOrEqual(0);
  expect(panel.b, 'panel bottom inside the screen').toBeLessThanOrEqual(vp.height);
  for (const l of labels) expect(l.over, `label "${l.t}" is not cut off`).toBeLessThanOrEqual(1);
  const items = await page.locator('.subtile-item').evaluateAll((els, p) => els.map((e) => { const r = e.getBoundingClientRect(); return r.left >= p.l - 1 && r.right <= p.r + 1 && r.top >= p.t - 1 && r.bottom <= p.b + 1; }), panel);
  expect(items.every(Boolean), 'every item sits inside the panel').toBe(true);
  if (lift) {
    const overlap = Math.min(panel.r, lift.r) > Math.max(panel.l, lift.l) && Math.min(panel.b, lift.b) > Math.max(panel.t, lift.t);
    expect(overlap, 'panel and lifted tile do not overlap').toBe(false);
  }
  return { panel, lift };
}

test.describe('Hold-Select layer (TV layout, D-pad)', () => {
  test('hold OK on a poster: the layer opens after the hold time, the key release does not run anything, D-pad walks it, OK runs, Back closes and refocuses the tile', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await focusTile(page, 'ROW-trending-1');
    const url0 = page.url();
    await page.keyboard.down('Enter');
    await page.waitForTimeout(250);
    await expect(layer(page)).toHaveCount(0); // not yet
    await page.waitForTimeout(350);
    await expect(layer(page)).toBeVisible();
    await page.keyboard.up('Enter');
    await page.waitForTimeout(200);
    expect(page.url(), 'the release did not select the tile').toBe(url0);
    await expect(page.getByTestId('subtile-spot')).toHaveAttribute('data-hole', /\d/);
    await expect(layer(page)).toHaveAttribute('data-variant', 'stack');
    expect((await key(page)) ?? '').toMatch(/^SUBTILE-/);
    const first = await key(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => key(page)).not.toBe(first);
    const second = await key(page);
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => key(page)).toBe(first);
    if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/tv-poster.png` }));
    await geometry(page);
    // Back closes the layer and gives the focus back to the tile
    await page.keyboard.press('Escape');
    await expect(layer(page)).toHaveCount(0);
    await expect.poll(() => key(page)).toBe('ROW-trending-1');
    expect(page.url()).toBe(url0);
    // second walk: OK on "Go to movie" opens the title page
    // an OK within 250 ms of an arrow is a plain select, never a hold (holdKeys.ts ARROW_GUARD_MS): the last ArrowUp can be that recent
    await page.waitForTimeout(300);
    await holdOk(page, 900); // well past the hold time: CI runners fire timers late
    await expect(layer(page)).toBeVisible();
    await page.waitForTimeout(200);
    await page.getByTestId('subtile-details').evaluate((e) => (e as HTMLElement).click());
    await expect(page).toHaveURL(/\/title\/movie\//);
    expect(second).toMatch(/^SUBTILE-/);
  });

  test('released before the hold time it is an ordinary press (the tile opens its page); key auto-repeat does not open anything early', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await focusTile(page, 'ROW-trending-2');
    await page.keyboard.down('Enter');
    await page.waitForTimeout(120);
    await page.keyboard.up('Enter');
    await expect(page).toHaveURL(/\/title\/movie\//);
    await expect(layer(page)).toHaveCount(0);
  });

  test('Menu / ContextMenu opens at once; the arrow toward the lifted tile steps out; the other arrows stay; Up / Down stop at the ends', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await focusTile(page, 'ROW-trending-1');
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toBeVisible();
    const side = await layer(page).getAttribute('data-side');
    expect(side).toBe('right');
    await page.waitForTimeout(250);
    const first = await key(page);
    await page.keyboard.press('ArrowUp'); // already at the top
    await page.waitForTimeout(150);
    expect(await key(page)).toBe(first);
    await page.keyboard.press('ArrowRight'); // away from the tile: stays
    await page.waitForTimeout(150);
    expect(await key(page)).toBe(first);
    await expect(layer(page)).toBeVisible();
    await page.keyboard.press('ArrowLeft'); // toward the tile: edge exit
    await expect(layer(page)).toHaveCount(0);
    await expect.poll(() => key(page)).toBe('ROW-trending-1');
  });

  test('the layer closes just as the page looks for a lost ring (1.8 s after it opened): the ring still goes back to the tile', async ({ page }) => {
    // the page's safety net (App.tsx) is a 1.8 s timer: held here, and run right after the layer has gone
    await page.addInitScript(() => {
      const w = window as unknown as { __nets: (() => void)[] };
      w.__nets = [];
      const real = window.setTimeout;
      window.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => (ms === 1800 ? (w.__nets.push(f), 0) : real(f, ms, ...a))) as typeof window.setTimeout;
    });
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await focusTile(page, 'ROW-trending-1');
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toBeVisible();
    await page.waitForTimeout(250);
    const ran = await page.evaluate(() => new Promise<number>((done) => {
      const { __nets } = window as unknown as { __nets: (() => void)[] };
      new MutationObserver((_, mo) => {
        if (document.querySelector('[data-testid="subtile-layer"]')) return;
        mo.disconnect();
        __nets.forEach((f) => f());
        done(__nets.length);
      }).observe(document.body, { childList: true });
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, bubbles: true, cancelable: true }));
    }));
    expect(ran).toBeGreaterThan(0);
    await page.waitForTimeout(600);
    expect(await key(page)).toBe('ROW-trending-1');
  });

  test('a tile with no options shakes sideways and says "No options"; nothing opens', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    await focusTile(page, 'ROW-trending-1');
    await page.locator('[data-fk="ROW-trending-1"]').evaluate((e) => e.setAttribute('data-hold', 'gone'));
    await holdOk(page, 600);
    await expect(page.locator('[data-fk="ROW-trending-1"]')).toHaveClass(/subtile-shake/);
    await expect(page.locator('.subtile-nocap')).toHaveText('No options');
    await expect(layer(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/movies/);
  });

  test('Home: Continue Watching card offers Resume / Go to show / Remove; Remove runs and the card goes', async ({ page }) => {
    await signIn(page);
    const cont = page.locator('[data-testid^="continue-"]').first();
    await expect(cont).toBeVisible();
    const k = (await cont.getAttribute('data-fk'))!;
    await focusTile(page, k);
    await holdOk(page, 600);
    await expect(layer(page)).toBeVisible();
    await expect(page.getByTestId('remove-continue')).toBeVisible();
    await expect(page.getByTestId('subtile-play')).toBeVisible();
    await page.waitForTimeout(300);
    if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/tv-continue.png` }));
    await geometry(page);
    await page.getByTestId('remove-continue').evaluate((e) => (e as HTMLElement).click());
    await expect(layer(page)).toHaveCount(0);
    await expect(page.locator('.toast').filter({ hasText: 'Removed' }).first()).toBeVisible();
  });

  test('Menu on a tile that is still being wired: the layer opens beside the tile, not on top of it', async ({ page }) => {
    await signIn(page);
    await focusTile(page, 'ROW-trending-1');
    // a slow box: the key comes before the tile has its hold handler, the browser's own menu event right after it
    await page.evaluate(() => {
      const el = document.querySelector('[data-fk="ROW-trending-1"]')!;
      const was = el.getAttribute('data-hold')!;
      el.removeAttribute('data-hold');
      window.addEventListener('contextmenu', () => el.setAttribute('data-hold', was), { capture: true, once: true });
      window.addEventListener('keydown', () => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: el.getBoundingClientRect().left + 40, clientY: el.getBoundingClientRect().top + 40 })), { once: true });
    });
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toBeVisible();
    await page.waitForTimeout(400);
    await geometry(page);
  });

  test('every wired tile type opens a layer that fits the TV screen (brand, season, genre, collection group, collection)', async ({ page }) => {
    await signIn(page);
    const opened: string[] = [];
    const tryTile = async (name: string, path: string, sel: string) => {
      if (!page.url().includes(path.split('?')[0]) || path === '/') await page.goto(`${path}${path.includes('?') ? '&' : '?'}mockSpeed=6&layout=tv`);
      const el = page.locator(sel).first();
      await expect(el, `${name} tile on ${path}`).toBeAttached({ timeout: 15_000 });
      const k = (await el.getAttribute('data-fk'))!;
      await focusTile(page, k);
      await page.keyboard.press('ContextMenu');
      // a slow runner: a tile drawn a moment ago may not have its hold handler yet (useSubtiles registers it in an effect). Press again
      // once, and say so in the report, rather than fail on the first press
      if (!(await expect(layer(page)).toBeVisible({ timeout: 4000 }).then(() => true, () => false))) {
        const st = await page.evaluate((x) => { const e = document.querySelector(`[data-fk="${x}"]`); return { hold: e?.getAttribute('data-hold'), focused: e?.getAttribute('data-focused'), active: (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey() }; }, k);
        test.info().annotations.push({ type: 'menu-pressed-twice', description: `${name}: ${JSON.stringify(st)}` });
        await focusTile(page, k);
        await page.keyboard.press('ContextMenu');
      }
      await expect(layer(page), name).toBeVisible();
      await page.waitForTimeout(400);
      await geometry(page);
      opened.push(name);
      if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/tv-${name}.png` }));
      await page.keyboard.press('Escape');
      await expect(layer(page)).toHaveCount(0);
    };
    // the Seasons & holidays shelf names its tiles by season (brand-tile-christmas, …): the class marks them, not the test id
    await tryTile('brand', '/', '[data-testid^="brand-tile-"]:not(.brand-tile-season)');
    await tryTile('season', '/', '.brand-tile-season[data-testid^="brand-tile-"]');
    await tryTile('genre', '/browse', '[data-testid^="genre-"]');
    await tryTile('group', '/browse', '[data-testid^="collections-group-"]');
    await tryTile('collection', '/collections', '[data-testid^="collection-tile-"]');
    expect(opened).toEqual(['brand', 'season', 'genre', 'group', 'collection']);
  });

  test('a lone season tile in the middle of the screen: the list opens along the bottom and the lit row stays on the screen', async ({ page }) => {
    // 2 to 9 January has one season tile (Winter), with no room for the list on either side
    await page.clock.setSystemTime(new Date('2027-01-02T18:00:00Z'));
    await signIn(page);
    const seasons = page.locator('.brand-tile-season[data-testid^="brand-tile-"]');
    await expect(seasons.first()).toBeAttached({ timeout: 15_000 });
    await expect(seasons).toHaveCount(1);
    await focusTile(page, (await seasons.first().getAttribute('data-fk'))!);
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toHaveAttribute('data-variant', 'sheet');
    await page.waitForTimeout(400);
    await geometry(page);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    await geometry(page);
  });

  test('menu pressed while the tile is still gliding into place: the hole and the list follow it and never cover it', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies?mockSpeed=6&layout=tv');
    const k = 'ROW-trending-1';
    await focusTile(page, k);
    const tile = page.locator(`[data-fk="${k}"]`);
    // the row's glide, made slow enough to be caught halfway on any machine
    await tile.evaluate((e) => { (e as HTMLElement).animate([{ translate: '-420px 0' }, { translate: '0 0' }], { duration: 500, easing: 'linear' }); });
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toBeVisible();
    await page.waitForTimeout(900);
    const { lift } = await geometry(page);
    const at = (await tile.boundingBox())!;
    expect(lift!.l, 'the hole is where the tile came to rest').toBeLessThanOrEqual(at.x);
    expect(lift!.r).toBeGreaterThanOrEqual(at.x + at.width);
  });

  test('TV: none of the libraries.dev pieces exist, even with ?fx=full (the Stick pays nothing)', async ({ page }) => {
    await signIn(page, '&layout=tv&fx=full');
    await focusTile(page, 'ROW-trending-1').catch(() => undefined);
    await page.keyboard.press('ContextMenu');
    await page.waitForTimeout(1200);
    const found = await page.evaluate(() => ({
      tabGoo: document.querySelectorAll('.tab-goo').length,
      fanGoo: document.querySelectorAll('.subtile-goo').length,
      beam: document.querySelectorAll('.focus-beam, [data-beam]').length,
      metal: document.querySelectorAll('canvas').length,
      fx: document.documentElement.dataset.fx,
      backdrop: [...document.querySelectorAll('.subtile-panel')].map((e) => getComputedStyle(e).backdropFilter),
    }));
    expect(found.tabGoo + found.fanGoo + found.beam).toBe(0);
    expect(found.fx).toBe('full');
    for (const b of found.backdrop) expect(['none', '']).toContain(b);
  });
});

test.describe('Hold-Select layer (desktop, mouse)', () => {
  test('mouse held 500 ms on a poster opens the layer (and the release is not a click); a short click opens the title; right-click opens', async ({ page }) => {
    await signIn(page, '&fx=full&glass=full');
    await page.goto('/movies?mockSpeed=6&fx=full&glass=full');
    const card = page.locator('[data-fk="ROW-trending-1"]');
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    const b = (await card.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await expect(layer(page)).toBeVisible();
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(layer(page)).toBeVisible();
    await expect(page).toHaveURL(/\/movies/);
    await page.keyboard.press('Escape');
    await expect(layer(page)).toHaveCount(0);
    await page.mouse.click(x, y, { button: 'right' });
    await expect(layer(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(layer(page)).toHaveCount(0);
    await page.mouse.click(x, y);
    await expect(page).toHaveURL(/\/title\/movie\//);
  });

  test('?fx=full: the layer fans out as liquid, the focused tile has the beam, Play has the metal ring; ?fx=lite has none of it', async ({ page }) => {
    await signIn(page, '&fx=full&glass=full');
    await page.goto('/movies?mockSpeed=6&fx=full&glass=full');
    // the top bar's liquid indicator behind the page's tab was retired (8 Dec 2026): the pill is for hover / focus only, the page's tab is a dot
    await expect(page.getByTestId('tab-movies')).toBeVisible();
    expect(await page.locator('.tab-goo').count()).toBe(0);
    await focusTile(page, 'ROW-trending-1');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(500);
    await expect(page.getByTestId('focus-beam')).toBeAttached({ timeout: 8000 });
    if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/desktop-fx-beam.png` }));
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toBeVisible();
    await expect(page.locator('.subtile-goo')).toBeAttached({ timeout: 8000 });
    await page.waitForTimeout(1200);
    await geometry(page);
    if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/desktop-fx-layer.png` }));
    await page.keyboard.press('Escape');
    // the title page's Play pill
    await page.goto('/movies?mockSpeed=6&fx=full&glass=full');
    await page.locator('[data-testid^="card-"]').first().click();
    await expect(page.getByTestId('title-play')).toBeVisible();
    await page.waitForTimeout(2500);
    // the metal ring is pure CSS now (fx/Libs.tsx MetalPill: the same wrapper on every render, no canvas)
    expect(await page.getByTestId('title-play').evaluate((e) => !!e.closest('.metal-pill'))).toBe(true);
    if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/desktop-fx-play.png` }));
    // Lite: nothing
    await page.goto('/movies?mockSpeed=6&fx=lite');
    await page.waitForTimeout(1500);
    await focusTile(page, 'ROW-trending-1');
    await page.keyboard.press('ContextMenu');
    await expect(layer(page)).toBeVisible();
    await page.waitForTimeout(800);
    const n = await page.evaluate(() => document.querySelectorAll('.tab-goo, .subtile-goo, .focus-beam, [data-beam]').length);
    expect(n).toBe(0);
  });
});
