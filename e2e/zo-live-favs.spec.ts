// Live favourites + "what you press is what opens" (13 Dec 2026, Edison: "you can't favorite or unfavorite things in the live guide
// now", "sometimes clicking a live channel opens a different one", "the vpn tag ... should be in red", "overlapping elements").
// Favourites are listed first, so starring a channel reorders the list under the cursor: the cursor must stay on that channel.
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
    // the starred channel moves to the top (favourites first) and the cursor goes with it
    await expect(page.locator(`[data-testid="${was}"] .ch-fav`)).toBeVisible();
    await expect.poll(() => rowOnId(page)).toBe(was);
    await focusKey(page, 'GUIDE');
    await expect.poll(() => rowOnId(page)).toBe(was);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/play/${encodeURIComponent(was!.replace('guide-ch-', ''))}`));
  });

  test('Channels: starring a tile keeps the ring on that tile after the list reorders', async ({ page }) => {
    await signIn(page, '&layout=tv');
    await page.goto('/live/channels?mockSpeed=6&layout=tv');
    await focusKey(page, 'CHT-5');
    const was = await page.locator('[data-fk="CHT-5"]').getAttribute('data-testid');
    await holdOk(page);
    await page.getByTestId('subtile-fav').evaluate((e) => (e as HTMLElement).click());
    await expect(page.getByTestId('subtile-layer')).toHaveCount(0);
    await expect.poll(() => page.locator('[data-focused="true"].channel-tile').getAttribute('data-testid')).toBe(was);
    await expect.poll(() => key(page)).toBe('CHT-0');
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
      // the channel column's own right edge (the programmes start there)
      const col = (await page.locator('.guide2-ch').first().boundingBox())!;
      const prog = { x: col.x + col.width };
      const num = await page.locator('.guide2-ch .ch-num').first().boundingBox();
      expect(m.x + m.width, `${w}x${h}: VPN mark runs into the programmes`).toBeLessThanOrEqual(prog.x);
      if (num && num.width > 0) expect(num.x + num.width, `${w}x${h}: number runs into the programmes`).toBeLessThanOrEqual(prog.x);
    }
  });
});
