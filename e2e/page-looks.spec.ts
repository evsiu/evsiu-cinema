// What a person sees at once and no other test did (24 Dec 2026, found on photographs of every page): a heading under the Back button,
// a long name cut in the middle of a word, the banner's dots off the edge of the screen,
// a player standing on the team's name, a QR code hanging out of its card, and a settings row whose text went black after a tap.
import { expect, test, type Page } from '@playwright/test';
import { PAGES } from '../e2e-engines/pages';

const SIZES = [
  { name: 'phone', ctx: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, q: '' },
  { name: 'small phone', ctx: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true }, q: '' },
  { name: 'tablet', ctx: { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true }, q: '' },
  { name: 'computer', ctx: { viewport: { width: 1440, height: 900 } }, q: '' },
  { name: 'TV', ctx: { viewport: { width: 1920, height: 1080 } }, q: 'layout=tv' },
];

const enter = async (page: Page, q: string) => {
  await page.goto(`/profiles${q ? `?${q}` : ''}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
};
const go = (page: Page, path: string) =>
  page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0); }, path);

/** runs in the page: what looks wrong right now */
const faults = () => {
  const out: string[] = [];
  const seen = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  const words = (root: Element) => {
    const list: { word: string; rects: DOMRect[] }[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      for (const m of (n.textContent ?? '').matchAll(/[^\s\-–—/]+/g)) {
        const range = document.createRange();
        range.setStart(n, m.index!); range.setEnd(n, m.index! + m[0].length);
        list.push({ word: m[0], rects: Array.from(range.getClientRects()).filter((r) => r.width > 0.5) });
      }
    }
    return list;
  };
  const back = Array.from(document.querySelectorAll('.route-back')).find(seen)?.getBoundingClientRect();
  // (a line's box starts a quarter of its height above its capitals)
  for (const h of Array.from(document.querySelectorAll('main h1, main h2')).filter(seen)) {
    for (const { word, rects } of words(h)) {
      if (new Set(rects.map((r) => Math.round(r.top))).size > 1) out.push(`"${word}" is cut in two`);
      if (back && rects.some((r) => r.left < back.right - 1 && r.right > back.left + 1 && r.top + r.height * 0.25 < back.bottom && r.bottom > back.top)) out.push(`"${word}" is under the Back button`);
    }
  }
  for (const d of Array.from(document.querySelectorAll('.hero-dots button')).filter(seen)) {
    const r = d.getBoundingClientRect();
    if (r.left < 0 || r.right > innerWidth) { out.push('the banner dots run off the screen'); break; }
  }
  // the player standing in a team's header (sports) and what is in a watch party card
  const face = Array.from(document.querySelectorAll('.pe-team-face')).find(seen)?.getBoundingClientRect();
  for (const { word, rects } of Array.from(document.querySelectorAll('.tm-who h1')).flatMap(words)) if (face && rects.some((r) => r.right > face.left && r.left < face.right)) out.push(`the player stands on "${word}"`);
  for (const card of Array.from(document.querySelectorAll('.party-card')).filter(seen)) {
    const c = card.getBoundingClientRect();
    if (Array.from(card.querySelectorAll('img, p, h1, h2, button')).filter(seen).some((e) => { const r = e.getBoundingClientRect(); return r.left < c.left - 1 || r.right > c.right + 1; })) out.push('something hangs out of the party card');
  }
  return out;
};

for (const s of SIZES) {
  test.describe(s.name, () => {
    test.use(s.ctx);
    test('no heading is cut or covered, and the banner dots fit, on every page', async ({ page }) => {
      test.setTimeout(5 * 60_000);
      await enter(page, s.q);
      const bad: string[] = [];
      for (const p of PAGES) {
        await go(page, p + (s.q ? `${p.includes('?') ? '&' : '?'}${s.q}` : ''));
        await page.waitForTimeout(700); // the page's own fade
        await expect.poll(() => page.evaluate(faults), { timeout: 4000 }).toEqual([]).catch(async () => {
          for (const f of await page.evaluate(faults)) bad.push(`${p}: ${f}`);
        });
      }
      expect(bad).toEqual([]);
    });
  });
}

for (const s of SIZES.filter((x) => 'hasTouch' in x.ctx)) {
  test.describe(`${s.name}, a finger`, () => {
    test.use(s.ctx);
    test('a settings row stays readable after a tap', async ({ page }) => {
      await enter(page, s.q);
      for (const p of ['/settings/playback', '/settings/stats']) {
        await go(page, p);
        const row = page.locator('.settings-calm .settings-list > .setting').nth(1);
        await row.hover(); // a phone keeps the row it tapped "hovered"
        await page.waitForTimeout(400);
        const light = await row.evaluate((e) => Math.max(...(getComputedStyle(e).color.match(/\d+/g) ?? ['0']).slice(0, 3).map(Number)));
        expect(light, p).toBeGreaterThan(150);
      }
    });
  });
}

for (const s of SIZES) {
  test.describe(`${s.name}, the widest TV code`, () => {
    test.use(s.ctx);
    test('stays inside the card', async ({ page }) => {
      await enter(page, s.q);
      await go(page, `/together/tv${s.q ? `?${s.q}` : ''}`);
      const code = page.getByTestId('party-tv-code');
      await expect(code).toHaveText(/^[A-Z]{6}$/);
      await page.waitForTimeout(700);
      // the letters are drawn at random: wide ones ran out of the card on a phone, seen only now and then (25 Dec 2026)
      await code.evaluate((e) => { e.textContent = 'WWWWWW'; });
      expect(await page.evaluate(faults)).toEqual([]);
    });
  });
}
