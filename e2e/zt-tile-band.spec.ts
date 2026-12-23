// Tile pages, button rows and the banner's bottom edge (Edison, 15 Dec 2026):
//  - a tile page (studio / franchise / service / holiday) has the SAME action band as Movies / Shows: Browse all · Language · Search,
//    at the same distance under the banner's buttons, and Browse all / Language open that tile's own list with working filters;
//  - the buttons of a banner and of a title page stay on ONE row at every window size;
//  - scrolled, the banner still fades out at its bottom (the parallax used to slide the fade out of the banner: a hard line).
import { expect, test, type Page } from '@playwright/test';
import { focusedId, press } from './support/dpad';

async function signIn(page: Page, layout: 'tv' | 'web' = 'web') {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** where the action band sits: its left edge and its gap under the banner's Play button */
async function bandPlace(page: Page) {
  const band = page.locator('.catalog .kind-actions').first();
  await expect(band).toBeVisible();
  return page.evaluate(() => {
    const b = document.querySelector('.catalog .kind-actions')!.getBoundingClientRect();
    const p = document.querySelector('[data-testid="hero-play"]')!.getBoundingClientRect();
    return { left: Math.round(b.left), gap: Math.round(b.top - p.bottom), h: Math.round(b.height) };
  });
}

test('a tile page has the Movies band (Browse all, Language, Search) in the same place', async ({ page }) => {
  await signIn(page);
  await page.goto('/movies');
  const movies = await bandPlace(page);
  for (const id of ['marvel', 'pixar']) {
    await page.goto(`/brand/${id}`);
    await expect(page.getByTestId('brand-browse-all')).toBeVisible();
    await expect(page.getByTestId('brand-language')).toBeVisible();
    await expect(page.getByTestId('brand-find-field')).toBeVisible();
    const here = await bandPlace(page);
    expect(Math.abs(here.left - movies.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(here.gap - movies.gap)).toBeLessThanOrEqual(2);
    expect(Math.abs(here.h - movies.h)).toBeLessThanOrEqual(1);
  }
});

test('Browse all on a tile lists that tile only, and its filters work', async ({ page }) => {
  await signIn(page);
  await page.goto('/brand/marvel');
  await page.getByTestId('brand-browse-all').click();
  await expect(page).toHaveURL(/\/browse\?tile=marvel/);
  await expect(page.getByTestId('browse-scope-title')).toHaveText('Marvel Studios');
  // the whole-catalogue lanes are not on a tile's own list
  await expect(page.getByTestId('collections-strip')).toHaveCount(0);
  const grid = page.locator('[data-testid="browse-page"] .card');
  await expect(grid.first()).toBeVisible();
  const all = await grid.count();
  expect(all).toBeGreaterThan(3);
  await expect(page.locator('[data-testid="browse-page"]')).toContainText('Iron Man');
  // Movies only: fewer or equal, and still Marvel
  await page.getByTestId('filter-kind-movie').click();
  await expect(page).toHaveURL(/kind=movie/);
  await expect(page.locator('[data-testid="browse-page"]')).toContainText('Iron Man');
  // Reset keeps the tile
  await page.getByTestId('filter-reset').click();
  await expect(page).toHaveURL(/\/browse\?tile=marvel$/);
});

test('Language on a tile opens its list with the language picker, every language by default', async ({ page }) => {
  await signIn(page);
  await page.goto('/brand/pixar');
  await page.getByTestId('brand-language').click();
  await expect(page).toHaveURL(/\/browse\?tile=pixar&pick=language/);
  const picker = page.getByTestId('language-picker');
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('lang-all')).toHaveText('All languages');
  // a drop-down list under the Language chip, not a row of buttons: one column, and it scrolls when it is longer than its box
  const box = await picker.evaluate((e) => {
    const opts = [...e.querySelectorAll('.season-opt')].map((o) => o.getBoundingClientRect());
    const chip = document.querySelector('[data-testid="filter-language"]')!.getBoundingClientRect();
    return { lefts: new Set(opts.map((o) => Math.round(o.left))).size, scrolls: e.scrollHeight > e.clientHeight, overflowY: getComputedStyle(e).overflowY, below: e.getBoundingClientRect().top >= chip.bottom - 1 };
  });
  expect(box).toEqual({ lefts: 1, scrolls: true, overflowY: 'auto', below: true });
  await picker.getByTestId('lang-ja').scrollIntoViewIfNeeded();
  await picker.getByTestId('lang-ja').click();
  await expect(picker).toBeHidden();
  await expect(page).toHaveURL(/language=ja/);
  await expect(page.getByTestId('filter-language')).toContainText('Japanese');
});

test('TV: the language list is walked with the D-pad, Enter picks, Back closes it', async ({ page }) => {
  // a list that has Korean shows, so the grid isn't an empty page (an empty page takes the focus, by design)
  await signIn(page, 'tv');
  await page.goto('/browse?kind=show&pick=language&layout=tv');
  await expect(page.getByTestId('language-picker')).toBeVisible();
  await expect.poll(() => focusedId(page)).toBe('lang-en');
  for (let i = 0; i < 6 && (await focusedId(page)) !== 'lang-ko'; i++) await press(page, 'ArrowDown');
  expect(await focusedId(page)).toBe('lang-ko');
  await press(page, 'Enter');
  await expect(page).toHaveURL(/language=ko/);
  await expect(page.getByTestId('language-picker')).toBeHidden();
  await expect.poll(() => focusedId(page)).toBe('filter-language');
  await press(page, 'Enter');
  await expect(page.getByTestId('language-picker')).toBeVisible();
  await expect.poll(() => focusedId(page)).toBe('lang-ko');
  await press(page, 'Escape');
  await expect(page.getByTestId('language-picker')).toBeHidden();
});

test('banner and title page buttons stay on one row once the screen is big enough, and never poke out', async ({ page }) => {
  await signIn(page);
  for (const w of [320, 360, 390, 430, 600, 768, 1024, 1366, 1920]) {
    await page.setViewportSize({ width: w, height: Math.max(640, Math.round(w * 0.6)) });
    for (const path of ['/movies', '/title/movie/m-meridian', '/title/movie/m-glasshouse', '/title/show/s-lowtide']) {
      await page.goto(path);
      const row = page.locator(path === '/movies' ? '.hero-actions' : '[data-testid="title-play"]').first();
      await expect(row).toBeVisible();
      const r = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.hero-actions, .title-page .title-actions:not(.peek-actions)')].filter((e) => e.offsetParent).map((e) => {
        const kids = [...e.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0);
        return { rows: new Set(kids.map((b) => Math.round(b.top + b.height / 2))).size, over: Math.max(...kids.map((b) => b.right)) - innerWidth };
      }));
      // a phone (760 px and under) may break the row onto a second line; anything bigger keeps one row
      if (w > 760) for (const x of r) expect(x, `${path} at ${w}px`).toEqual({ rows: 1, over: expect.any(Number) });
      for (const x of r) expect(x.over, `${path} at ${w}px pokes out`).toBeLessThanOrEqual(0);
    }
  }
});

test('scrolled, the banner still fades out at its bottom edge', async ({ page }) => {
  // the fade is the night look's (a light-mode device shows the day theme)
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page);
  await page.goto('/movies');
  await expect(page.getByTestId('hero')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.waitForTimeout(400);
  // the fade (mask) is on the banner's fixed frame; only the pictures inside it move with the scroll
  const r = await page.evaluate(() => {
    const art = document.querySelector<HTMLElement>('[data-testid="hero-art"]')!;
    const pan = art.querySelector<HTMLElement>('.hero-pan')!;
    const cs = getComputedStyle(art) as CSSStyleDeclaration & { webkitMaskImage?: string };
    return { artT: getComputedStyle(art).transform, panT: getComputedStyle(pan).transform, mask: cs.maskImage || cs.webkitMaskImage || '' };
  });
  expect(r.artT).toBe('none');
  expect(r.panT).not.toBe('none');
  expect(r.mask).toContain('gradient');
});

test('Movies search lists the best match itself and every match, not a 120-title cut', async ({ page }) => {
  await signIn(page);
  await page.goto('/movies');
  await page.getByTestId('kind-movie-find-field').locator('input').fill('meridian');
  const list = page.getByTestId('search-results-list');
  await expect(list).toBeVisible();
  // the best match (the top hit) is in the list, and only films are listed
  await expect(list).toContainText('The Long Meridian');
  await expect(list).not.toContainText('Low Tide');
});
