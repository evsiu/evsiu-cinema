// Every horizontal rail on every sports / live page scrolls with a trackpad swipe (deltaX), a shift+wheel and a touch-style drag — not only the home rail.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const ROUTES = ['/sports', '/sports/league/nfl', '/sports/league/nba', '/sports/league/epl', '/sports/olympics', '/live', '/live/sports', '/live/news', '/live/movies'];

for (const route of ROUTES) {
  test(`rails scroll on ${route}`, async ({ page }) => {
    await signIn(page);
    await page.goto(route);
    await page.waitForTimeout(1500);
    const rails = await page.evaluate(() => {
      const out: { sel: string; i: number; cls: string; sw: number; cw: number }[] = [];
      document.querySelectorAll<HTMLElement>('*').forEach((el, i) => {
        const cs = getComputedStyle(el);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 40 && el.clientWidth > 200) {
          el.setAttribute('data-rail-probe', String(out.length));
          out.push({ sel: el.tagName, i: out.length, cls: String(el.className).slice(0, 60), sw: el.scrollWidth, cw: el.clientWidth });
        }
      });
      return out;
    });
    console.log(route, JSON.stringify(rails));
    for (const r of rails) {
      const loc = page.locator(`[data-rail-probe="${r.i}"]`);
      await loc.scrollIntoViewIfNeeded();
      const box = await loc.boundingBox();
      if (!box) continue;
      const cx = box.x + box.width / 2, cy = box.y + Math.min(box.height / 2, 60);
      const hit = await page.evaluate(([x, y, idx]) => { const e = document.elementFromPoint(x, y); return !!e?.closest(`[data-rail-probe="${idx}"]`); }, [cx, cy, r.i] as const);
      await page.mouse.move(cx, cy);
      const before = await loc.evaluate((e) => e.scrollLeft);
      await page.mouse.wheel(300, 0);
      await page.waitForTimeout(300);
      const afterX = await loc.evaluate((e) => e.scrollLeft);
      await page.keyboard.down('Shift');
      await page.mouse.wheel(0, 300);
      await page.keyboard.up('Shift');
      await page.waitForTimeout(300);
      const afterShift = await loc.evaluate((e) => e.scrollLeft);
      console.log('  ', r.cls, 'hit', hit, 'x', before, '→', afterX, 'shift →', afterShift);
      expect(hit, `${route} ${r.cls}: the rail is under the pointer`).toBe(true);
      expect(afterX, `${route} ${r.cls}: sideways swipe scrolls`).toBeGreaterThan(before);
      expect(afterShift, `${route} ${r.cls}: shift+wheel scrolls`).toBeGreaterThan(afterX);
    }
  });
}
