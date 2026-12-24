// Live favourites + "what you press is what opens" (13 Dec 2026, Edison: "you can't favorite or unfavorite things in the live guide
// now", "sometimes clicking a live channel opens a different one", "the vpn tag ... should be in red", "overlapping elements").
// The list is in channel-number order (15 Dec 2026): starring a channel moves nothing, and the cursor stays on that channel.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, q: string) {
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const focus = (page: Page, k: string) => page.evaluate((x) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(x), k);
async function focusKey(page: Page, k: string) {
  await expect(page.locator(`[data-fk="${k}"]`)).toBeAttached({ timeout: 15_000 });
  await expect.poll(async () => { await focus(page, k); return key(page); }, { timeout: 15_000 }).toBe(k);
  await page.waitForTimeout(450);
}
async function holdOk(page: Page, ms = 650) {
  await page.keyboard.down('Enter');
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { await page.waitForTimeout(40); await page.keyboard.down('Enter'); }
  await page.keyboard.up('Enter');
}
const rowOnId = (page: Page) => page.locator('.guide2-ch.row-on').getAttribute('data-testid');

test.describe('Live favourites follow the channel (TV layout, D-pad)', () => {
  test('the guide: starring a channel with Hold keeps the cursor on it, and OK plays THAT channel', async ({ page }) => {
    await signIn(page, '&layout=tv');
    await page.goto('/live?mockSpeed=6&layout=tv');
    await expect(page.locator('.gp').first()).toBeVisible({ timeout: 15_000 });
    await focusKey(page, 'GUIDE');
    for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(120); }
    const was = await rowOnId(page);
    expect(was).toMatch(/^guide-ch-/);
    await page.waitForTimeout(700);
    await holdOk(page, 800);
    await expect(page.getByTestId('subtile-layer')).toBeVisible();
    await page.getByTestId('subtile-fav').evaluate((e) => (e as HTMLElement).click());
    await expect(page.getByTestId('subtile-layer')).toHaveCount(0);
    // the starred channel stays at its number and the cursor stays on it
    await expect(page.locator(`[data-testid="${was}"] .ch-fav`)).toBeVisible();
    await expect.poll(() => rowOnId(page)).toBe(was);
    await focusKey(page, 'GUIDE');
    await expect.poll(() => rowOnId(page)).toBe(was);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/play/${encodeURIComponent(was!.replace('guide-ch-', ''))}`));
  });

  test('Channels: starring a tile leaves it (and the ring) where it is', async ({ page }) => {
    await signIn(page, '&layout=tv');
    await page.goto('/live/channels?mockSpeed=6&layout=tv');
    await focusKey(page, 'CHT-5');
    const was = await page.locator('[data-fk="CHT-5"]').getAttribute('data-testid');
    await holdOk(page);
    await page.getByTestId('subtile-fav').evaluate((e) => (e as HTMLElement).click());
    await expect(page.getByTestId('subtile-layer')).toHaveCount(0);
    // (focus hand-over can mark two tiles for a frame: read the list, never a strict locator)
    await expect.poll(() => page.locator('[data-focused="true"].channel-tile').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')).join(','))).toBe(was);
    await expect.poll(() => key(page)).toBe('CHT-5');
  });
});

test.describe('Live on a desktop', () => {
  test('the guide has a star on each channel: a click favourites it and a second click takes it off', async ({ page }) => {
    await signIn(page, '&layout=web');
    await page.goto('/live?mockSpeed=6&layout=web');
    const row = page.locator('.guide2-ch').nth(3);
    await expect(row).toBeVisible({ timeout: 15_000 });
    const id = (await row.getAttribute('data-testid'))!.replace('guide-ch-', '');
    await row.hover();
    const star = page.getByTestId(`fav-${id}`);
    await expect(star).toBeVisible();
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await star.click();
    await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId(`guide-ch-${id}`).hover();
    await page.getByTestId(`fav-${id}`).click();
    await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'false');
  });

  test('VPN channels carry a red mark that sits on the logo, never over the programmes, at every size', async ({ page }) => {
    for (const [w, h, layout] of [[1920, 1080, 'web'], [1280, 720, 'web'], [960, 540, 'tv'], [390, 844, 'web']] as const) {
      await page.setViewportSize({ width: w, height: h });
      await signIn(page, `&layout=${layout}`);
      await page.goto(`/live?mockSpeed=6&layout=${layout}`);
      await page.getByTestId('live-groups').click();
      await page.getByTestId('live-group-Sports').click();
      const mark = page.locator('.guide2-ch [data-testid^="vpn-"]').first();
      await expect(mark).toBeVisible();
      expect(await mark.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(229, 51, 42)');
      const m = (await mark.boundingBox())!;
      // the channel column's own right edge (the programmes start there): the column that holds THIS mark. The first .guide2-ch of the page can
      // be a row the group switch is still taking out (no box: "Cannot read properties of null", 14 Dec 2026 CI)
      const cell = mark.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " guide2-ch ")][1]');
      await expect(cell).toBeVisible();
      const col = (await cell.boundingBox())!;
      const prog = { x: col.x + col.width };
      const num = await cell.locator('.ch-num').first().boundingBox();
      expect(m.x + m.width, `${w}x${h}: VPN mark runs into the programmes`).toBeLessThanOrEqual(prog.x);
      if (num && num.width > 0) expect(num.x + num.width, `${w}x${h}: number runs into the programmes`).toBeLessThanOrEqual(prog.x);
    }
  });

  // 14 Dec 2026, Edison: "i liked the star where it was before but it should be in a circle as a button", "the favorite system needs
  // to work every time", and the same button on the play bar of a live channel
  test('the star is a round button after the channel number, inside the channel column, and quick presses end on the last one', async ({ page }) => {
    for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await signIn(page, '&layout=web');
      await page.goto('/live?mockSpeed=6&layout=web');
      const row = page.locator('.guide2-ch').nth(2);
      await expect(row).toBeVisible({ timeout: 15_000 });
      const id = (await row.getAttribute('data-testid'))!.replace('guide-ch-', '');
      const star = page.getByTestId(`fav-${id}`);
      await expect(star).toBeVisible(); // always there, not only on hover
      const sb = (await star.boundingBox())!;
      const nb = (await row.locator('.ch-num').boundingBox())!;
      const cb = (await row.boundingBox())!;
      expect(sb.x, `${w}: the star follows the number`).toBeGreaterThanOrEqual(nb.x + nb.width - 1);
      expect(sb.x + sb.width, `${w}: the star stays in the channel column`).toBeLessThanOrEqual(cb.x + cb.width);
      expect(Math.abs(sb.width - sb.height), `${w}: round`).toBeLessThanOrEqual(1);
      expect(await star.evaluate((e) => getComputedStyle(e).borderRadius)).toBe('50%');
      // three quick clicks: on, off, on, and it stays on after the list refreshes
      await star.click(); await star.click(); await star.click();
      await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(1200);
      await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'true');
      await page.reload();
      await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
      // and off again, for good
      await page.getByTestId(`fav-${id}`).click();
      await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'false');
      await page.waitForTimeout(1200);
      await page.reload();
      await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
    }
  });

  test('the play bar of a live channel has the same star: it favourites the channel the guide then shows starred', async ({ page }) => {
    await signIn(page, '&layout=web');
    await page.goto('/live?mockSpeed=6&layout=web');
    const row = page.locator('.guide2-ch').nth(4);
    await expect(row).toBeVisible({ timeout: 15_000 });
    const id = (await row.getAttribute('data-testid'))!.replace('guide-ch-', '');
    await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'false');
    await page.goto(`/play/${encodeURIComponent(id)}?channel=1&mockSpeed=6&layout=web`);
    const fav = page.getByTestId('live-fav');
    await expect(fav).toBeAttached({ timeout: 15_000 });
    await expect(fav).toHaveAttribute('aria-label', /^Add .* to favorites$/);
    await fav.evaluate((e) => (e as HTMLElement).click());
    await expect(fav).toHaveAttribute('aria-label', /^Remove .* from favorites$/);
    await expect(fav).toHaveClass(/\bon\b/);
    await page.waitForTimeout(800);
    await page.goto('/live?mockSpeed=6&layout=web');
    await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
    // and from the bar again, off
    await page.goto(`/play/${encodeURIComponent(id)}?channel=1&mockSpeed=6&layout=web`);
    await expect(page.getByTestId('live-fav')).toHaveAttribute('aria-label', /^Remove .* from favorites$/, { timeout: 15_000 });
    await page.getByTestId('live-fav').evaluate((e) => (e as HTMLElement).click());
    await expect(page.getByTestId('live-fav')).toHaveAttribute('aria-label', /^Add .* to favorites$/);
    await page.waitForTimeout(800);
    await page.goto('/live?mockSpeed=6&layout=web');
    await expect(page.getByTestId(`fav-${id}`)).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
  });
});

test.describe('A starred channel that is off air (21 Dec 2026)', () => {
  for (const [name, q, size] of [['desktop', '', { width: 1440, height: 900 }], ['TV', '&layout=tv', { width: 1920, height: 1080 }], ['phone', '', { width: 390, height: 844 }]] as const) {
    test(`${name}: keeps its tile, says OFF AIR, streams nothing, and is LIVE again without a reload`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.clock.install();
      await signIn(page, '');
      await page.goto('/live/channels?mockSpeed=6');
      for (let i = 0; i < 3; i++) {
        const star = page.locator('.channel-tile .ch-star:not(.on)').first();
        await star.evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await star.click();
        await expect(page.locator('.channel-tile .ch-star.on')).toHaveCount(i + 1);
      }
      await page.goto(`/live?mockSpeed=6${q}`);
      const tiles = page.locator('.lps-tile');
      await expect(tiles.first()).toBeVisible({ timeout: 15_000 });
      const count = await tiles.count();
      const first = tiles.first();
      const id = (await first.getAttribute('data-cid'))!;
      await expect(first.locator('.lps-badge')).toHaveText('LIVE');
      await page.evaluate((x) => localStorage.setItem('evsiu.mockOffAir', x), id);
      await page.clock.runFor(61_000);
      await expect(first).toHaveClass(/dead/);
      await expect(first.locator('.lps-badge')).toHaveText('OFF AIR');
      await expect(first.locator('video')).toHaveCount(0);
      await expect(tiles).toHaveCount(count);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/offair-${name}.png` });
      // the badge fits its tile
      const fits = await first.evaluate((t) => { const b = t.querySelector('.lps-badge')!.getBoundingClientRect(); const p = t.querySelector('.lps-pic')!.getBoundingClientRect(); return b.left >= p.left && b.right <= p.right; });
      expect(fits).toBe(true);
      await page.evaluate(() => localStorage.removeItem('evsiu.mockOffAir'));
      await page.clock.runFor(61_000);
      await expect(first.locator('.lps-badge')).toHaveText('LIVE');
    });
  }
});

test.describe('LIVE and VPN on a Live now tile are one size (24 Dec 2026, Edison: "live indicator ... a little small compared to the vpn one")', () => {
  for (const [name, q, size] of [['desktop', '', { width: 1440, height: 900 }], ['4K desktop', '', { width: 3840, height: 2160 }], ['TV 1080p', '&layout=tv', { width: 1920, height: 1080 }], ['TV 720p', '&layout=tv', { width: 1280, height: 720 }], ['TV 960', '&layout=tv', { width: 960, height: 540 }], ['tablet', '', { width: 820, height: 1180 }], ['phone', '', { width: 390, height: 844 }], ['small phone', '', { width: 320, height: 640 }]] as const) {
    test(name, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signIn(page, '');
      await page.goto('/live/channels?mockSpeed=6');
      const tile = page.locator('.channel-tile', { has: page.locator('.ch-vpn') }).first();
      const star = tile.locator('.ch-star');
      await star.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await star.click();
      await expect(star).toHaveClass(/on/);
      await page.waitForTimeout(300); // the mock saves the star a moment after the press
      await page.setViewportSize(size);
      await page.goto(`/live?mockSpeed=6${q}`);
      const pic = page.locator('.lps-pic', { has: page.locator('.ch-vpn') }).first();
      await expect(pic).toBeVisible({ timeout: 15_000 });
      const m = await pic.evaluate((p) => {
        const of = (s: string) => { const e = p.querySelector(s)!; const r = e.getBoundingClientRect(); return { top: r.top, h: r.height, l: r.left, r: r.right, font: getComputedStyle(e).fontSize }; };
        const b = p.getBoundingClientRect();
        return { live: of('.lps-badge'), vpn: of('.ch-vpn'), pic: { l: b.left, r: b.right } };
      });
      if (process.env.SHOTS) await pic.screenshot({ path: `${process.env.SHOTS}/badge-${name.replace(/ /g, '-')}.png` });
      expect(m.live.font).toBe(m.vpn.font);
      expect(Math.abs(m.live.h - m.vpn.h)).toBeLessThanOrEqual(1);
      expect(Math.abs(m.live.top - m.vpn.top)).toBeLessThanOrEqual(1);
      // the longer OFF AIR has room beside VPN too
      const off = await pic.evaluate((p) => { const l = p.querySelector('.lps-badge')!; l.textContent = 'OFF AIR'; return p.querySelector('.ch-vpn')!.getBoundingClientRect().left - l.getBoundingClientRect().right; });
      expect(off).toBeGreaterThan(4);
    });
  }
});

test.describe('A Live now tile: room under the words, and LIVE reads on a white picture (24 Dec 2026)', () => {
  for (const [name, q, size] of [['desktop', '', { width: 1440, height: 900 }], ['4K desktop', '', { width: 3840, height: 2160 }], ['TV 1080p', '&layout=tv', { width: 1920, height: 1080 }], ['TV 720p', '&layout=tv', { width: 1280, height: 720 }], ['tablet', '', { width: 820, height: 1180 }], ['phone', '', { width: 390, height: 844 }], ['small phone', '', { width: 320, height: 640 }]] as const) {
    test(name, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signIn(page, '');
      await page.goto('/live/channels?mockSpeed=6');
      const star = page.locator('.channel-tile .ch-star:not(.on)').first();
      await star.evaluate((e) => (e as HTMLElement).click());
      await page.waitForTimeout(300); // the mock saves the star a moment after the press
      await page.setViewportSize(size);
      await page.goto(`/live?mockSpeed=6${q}`);
      const tile = page.locator('.lps-tile').first();
      await expect(tile.locator('.lps-now')).toBeVisible({ timeout: 15_000 });
      const m = await tile.evaluate((t) => {
        const b = t.getBoundingClientRect(), row = t.closest('.lps-row')!.getBoundingClientRect();
        const words = [...t.querySelectorAll('.lps-meta > span')].map((e) => e.getBoundingClientRect());
        // white words on the mark over a white picture: the mark's own dark, mixed with white behind it
        const [r, g, bl, a = 1] = getComputedStyle(t.querySelector('.lps-badge')!).backgroundColor.match(/[\d.]+/g)!.map(Number) as [number, number, number, number?];
        const lin = [r, g, bl].map((c) => (c * a + 255 * (1 - a)) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return { under: b.bottom - Math.max(...words.map((w) => w.bottom)), side: Math.min(...words.map((w) => w.left - b.left)), cut: b.bottom - row.bottom, contrast: 1.05 / (0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]! + 0.05) };
      });
      if (process.env.SHOTS) {
        await tile.evaluate((t) => { const i = document.createElement('div'); i.style.cssText = 'position:absolute;inset:0;background:#fff;z-index:1'; t.querySelector('.lps-pic')!.append(i); });
        await tile.screenshot({ path: `${process.env.SHOTS}/tile-${name.replace(/ /g, '-')}.png` });
      }
      expect(m.under).toBeGreaterThanOrEqual(7);
      expect(m.side).toBeGreaterThanOrEqual(8);
      expect(m.cut).toBeLessThanOrEqual(0);
      expect(m.contrast).toBeGreaterThanOrEqual(4.5);
    });
  }
});
