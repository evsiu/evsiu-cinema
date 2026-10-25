// Round 16: no two buttons in a row touch. For every screen with button rows, any two visible buttons that sit side by
// side or stacked (not overlapping) must be at least 6 px apart — at phone, desktop and TV sizes.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** pairs of visible buttons closer than `min` px (but not overlapping on both axes) */
async function tight(page: Page, min = 6) {
  return page.evaluate((m) => {
    const sel = 'button, a.btn, [role="button"], .btn, .chip';
    const els = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 8 && r.height > 8 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05 && !e.closest('[aria-hidden="true"], .tabbar, .tab-bar, .phonetab, .kb, [data-testid^="kb-"], .row-track, .episodes-track, .scrubber, .vp-seek');
    });
    const bad: string[] = [];
    const name = (e: HTMLElement) => e.dataset.testid || e.textContent?.trim().slice(0, 24) || e.className;
    for (let i = 0; i < els.length; i++)
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i].getBoundingClientRect();
        const b = els[j].getBoundingClientRect();
        if (els[i].contains(els[j]) || els[j].contains(els[i])) continue;
        const gx = Math.max(a.left - b.right, b.left - a.right); // <0 = overlap on x
        const gy = Math.max(a.top - b.bottom, b.top - a.bottom);
        // neighbours: overlapping on one axis, a small gap on the other
        const side = gy < -4 && gx >= -1 && gx < m;
        const stacked = gx < -4 && gy >= -1 && gy < m;
        if (side || stacked) bad.push(`${name(els[i])} | ${name(els[j])} (${Math.round(Math.max(gx, gy))}px)`);
      }
    return bad;
  }, min);
}

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'tv', width: 1920, height: 1080 },
];

for (const sz of SIZES) {
  test(`button spacing at ${sz.name}`, async ({ page }) => {
    await page.setViewportSize({ width: sz.width, height: sz.height });
    await signIn(page);
    const seen: Record<string, string[]> = {};
    const check = async (label: string) => {
      await page.waitForTimeout(400);
      const bad = await tight(page);
      if (bad.length) seen[label] = bad;
    };
    for (const path of ['/', '/settings', '/title/movie/m-meridian', '/title/show/s-ceiling', '/brand/disney', '/brand/marvel', '/mylist', '/search']) {
      await page.goto(path);
      await check(path);
    }
    // the Preparing screen (an On-demand title)
    await page.goto('/play/m-tangram?mockSpeed=2');
    await expect(page.getByTestId('prepare')).toBeVisible();
    await check('prepare');
    expect(seen).toEqual({});
  });
}
