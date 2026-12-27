// Batch 7: D-pad Up / Down walks every row of every page in order, single presses and held-key repeats alike: no row is skipped, the top bar is
// entered only from the first row, the way back lands on the tiles it came through (column memory), and the ring is on screen.
import { expect, test, type Page } from '@playwright/test';

type Layout = 'tv' | 'web';
async function signIn(page: Page, layout: Layout) {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function open(page: Page, path: string, layout: Layout, pre?: string) {
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}mockSpeed=6&layout=${layout}`);
  await page.waitForTimeout(2200);
  if (pre) {
    await page.evaluate((id) => (document.querySelector(`[data-testid="${id}"]`) as HTMLElement).click(), pre);
    await page.waitForTimeout(1200);
  }
  await page.evaluate(() => {
    const w = window as any;
    w.__rec = [];
    let last = '';
    const note = () => {
      const k = w.__evsiuNav.getCurrentFocusKey();
      if (k !== last) {
        last = k;
        const el = document.querySelector(`[data-fk="${String(k).replace(/"/g, '\\"')}"]`) as HTMLElement | null;
        w.__rec.push({ k, t: performance.now(), chrome: !!el?.closest('.tabbar-wrap'), y: el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : -1 });
      }
    };
    const tick = () => { note(); requestAnimationFrame(tick); };
    tick();
    // a busy machine can move the focus twice between two frames (spatial.tsx lets go of a move after 220 ms without one): looking once a frame
    // called the row in between "skipped" though it was visited, so every change of focus is written down as it happens too
    new MutationObserver(note).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-focused'] });
  });
  // start from the first content focusable (not the top bar / sidebar)
  const first = await page.evaluate(() => {
    let best: { k: string; y: number; x: number } | null = null;
    document.querySelectorAll<HTMLElement>('[data-fk]').forEach((el) => {
      if (el.closest('.tabbar-wrap,[data-nofocus],.sidebar,[data-boundary]')) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const y = r.top + window.scrollY;
      if (!best || y < best.y - 4 || (Math.abs(y - best.y) <= 4 && r.left < best.x)) best = { k: el.getAttribute('data-fk')!, y, x: r.left };
    });
    return best?.k ?? null;
  });
  expect(first, 'a content focusable').toBeTruthy();
  await page.evaluate((k) => (window as any).__evsiuNav.setFocus(k), first);
  await page.waitForTimeout(500);
  await page.evaluate(() => { (window as any).__rec.length = 0; });
  return first!;
}
const rec = (page: Page) => page.evaluate(() => ((window as any).__rec as { k: string; t: number; chrome: boolean; y: number }[]).slice());
const cur = (page: Page) => page.evaluate(() => (window as any).__evsiuNav.getCurrentFocusKey() as string);

/** slow, settled single presses until the focus stops moving */
async function walk(page: Page, key: 'ArrowDown' | 'ArrowUp', max = 90) {
  const seq: string[] = [await cur(page)];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(140);
    const k = await cur(page);
    // it stands still: the last row, or a busy machine that has not moved the focus yet (22 Dec 2026: a walk that ended early made the held key look wrong)
    if (k === seq[seq.length - 1] && !(await page.waitForFunction((x) => (window as any).__evsiuNav.getCurrentFocusKey() !== x, k, { timeout: 2000 }).catch(() => null))) break;
    seq.push(await cur(page));
  }
  return seq.filter((k, i) => k !== seq[i - 1]);
}
/** a held key: autorepeat every `gap` ms for `ms` */
async function hold(page: Page, key: 'ArrowDown' | 'ArrowUp', ms: number, gap = 33) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await page.keyboard.down(key);
    await page.waitForTimeout(gap);
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(700);
}
/** quick distinct presses (no auto-repeat flag), faster than the page can follow */
async function mash(page: Page, key: 'ArrowDown' | 'ArrowUp', n: number, gap = 40) {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(gap);
  }
  await page.waitForTimeout(900);
}
const dedupe = (a: string[]) => a.filter((k, i) => k !== a[i - 1]);
const contiguous = (sub: string[], full: string[], from = 0) => {
  const at = full.indexOf(sub[0], from);
  if (at < 0) return false;
  return sub.every((k, i) => full[at + i] === k);
};

const PAGES: { name: string; path: string; pre?: string; layout: Layout; minRows: number; loose?: boolean }[] = [
  { name: 'home-tv', path: '/', layout: 'tv', minRows: 8 },
  { name: 'home-web', path: '/', layout: 'web', minRows: 8 },
  { name: 'movies', path: '/movies', layout: 'tv', minRows: 4 },
  { name: 'shows', path: '/shows', layout: 'tv', minRows: 4 },
  { name: 'title', path: '/title/movie/m-glasshouse', layout: 'tv', minRows: 2 },
  { name: 'live', path: '/live', layout: 'tv', minRows: 2 },
  { name: 'browse', path: '/browse', layout: 'tv', minRows: 3 },
  { name: 'search', path: '/search', layout: 'tv', minRows: 2 },
  { name: 'settings', path: '/settings', layout: 'tv', minRows: 4, loose: true }, // auto keys (sn:) differ from pass to pass
  { name: 'profiles', path: '/profiles', layout: 'tv', minRows: 1 },
  { name: 'sports-home', path: '/sports', layout: 'tv', minRows: 2 },
  { name: 'sports-watch', path: '/sports', pre: 'sports-view-watch', layout: 'tv', minRows: 1 },
  { name: 'sports-leagues', path: '/sports', pre: 'sports-view-scores', layout: 'tv', minRows: 2 },
];

test.describe('D-pad Up / Down visits every row in order', () => {
  test.describe.configure({ timeout: 300_000 });
  for (const p of PAGES) {
    test(p.name, async ({ page }) => {
      await signIn(page, p.layout);
      const start = await open(page, p.path, p.layout, p.pre);
      // 1. the reference: settled single presses
      const slow = await walk(page, 'ArrowDown');
      expect(slow.length, `${p.name}: reference walk`).toBeGreaterThanOrEqual(p.minRows);
      const slowRec = await rec(page);
      // the top bar is never entered on the way down
      expect(slowRec.filter((r) => r.chrome).map((r) => r.k), 'chrome entered going down').toEqual([]);
      // 2. the way back up (single presses) retraces the same tiles
      const up = await walk(page, 'ArrowUp');
      const back = [...slow].reverse();
      const n = Math.min(up.length, back.length);
      expect(up.slice(0, n), `Up retraces Down tile by tile; down: ${slow.join(' > ')}; up: ${up.join(' > ')}`).toEqual(back.slice(0, n));
      // 3. held key, down: the focus follows the reference, contiguous from the start, never skipping a row
      await page.evaluate((k) => (window as any).__evsiuNav.setFocus(k), start);
      await page.waitForTimeout(500);
      await page.evaluate(() => { (window as any).__rec.length = 0; });
      await hold(page, "ArrowDown", 2500);
      const heldRec = await rec(page);
      const held = dedupe(heldRec.map((r) => r.k));
      expect(heldRec.filter((r) => r.chrome).map((r) => r.k), 'chrome entered by a held Down').toEqual([]);
      if (!p.loose) expect(contiguous(held, slow), `held Down skipped a row: ${held.join(' > ')}`).toBeTruthy();
      expect(held.length, 'held Down made progress').toBeGreaterThanOrEqual(Math.min(slow.length - 1, 3));
      // 4. held Up from where it ended: reverse order, no top bar until the first row has been passed
      const downEnd = held[held.length - 1];
      await hold(page, "ArrowUp", 2500);
      const upRec = await rec(page);
      const heldUp = dedupe([downEnd, ...upRec.slice(heldRec.length).map((r) => r.k)]);
      const endIdx = slow.indexOf(downEnd);
      const rev = slow.slice(0, endIdx + 1).reverse();
      const chromeAt = upRec.slice(heldRec.length).findIndex((r) => r.chrome);
      const upBody = chromeAt >= 0 ? heldUp.slice(0, heldUp.length - 1) : heldUp;
      if (!p.loose) expect(upBody, `held Up retrace: ${heldUp.join(' > ')}`).toEqual(rev.slice(0, upBody.length));
      if (chromeAt >= 0) {
        const last = upBody[upBody.length - 1]!;
        // loose pages (Settings): the first row is a chip rail, and which chip a held Up lands on follows the section spy, so the
        // check is the row (the chip's section), not the chip
        const rowOf = (k: string) => page.evaluate((x) => document.querySelector(`[data-fk="${x}"]`)?.closest('[data-sk]')?.getAttribute('data-sk') ?? x, k);
        if (p.loose) expect(await rowOf(last), `top bar only from the first row (left from ${last})`).toBe(await rowOf(slow[0]!));
        else expect(last, 'top bar only from the first row').toBe(slow[0]);
      }
      // 5. quick distinct presses (mash)
      await page.evaluate((k) => (window as any).__evsiuNav.setFocus(k), start);
      await page.waitForTimeout(500);
      await page.evaluate(() => { (window as any).__rec.length = 0; });
      await mash(page, 'ArrowDown', 14, 40);
      const mashedRec = await rec(page);
      const mashed = dedupe(mashedRec.map((r) => r.k));
      const diag = await page.evaluate(() => `ph=${document.querySelectorAll('[data-ph]').length} rows=${document.querySelectorAll('[data-row-id]').length}`);
      console.log(`MASH ${p.name}: ${mashed.join(' > ')} | ${diag} | t=${mashedRec.map((r) => Math.round(r.t % 100000)).join(',')}`);
      if (!p.loose) expect(contiguous(mashed, slow), `mashed Down skipped a row: ${mashed.join(" > ")} || slow: ${slow.join(" > ")}`).toBeTruthy();
    });
  }
});

test('the ring is on screen and rails do not overshoot (Home, TV)', async ({ page }) => {
  await signIn(page, 'tv');
  await open(page, '/movies', 'tv');
  await page.evaluate(() => (window as any).__evsiuNav.setFocus('ROW-trending-0'));
  await page.waitForTimeout(500);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(230);
    const m = await page.evaluate(() => {
      const k = (window as any).__evsiuNav.getCurrentFocusKey();
      const el = document.querySelector(`[data-fk="${k}"]`) as HTMLElement;
      const tr = el.closest('.row-track') as HTMLElement;
      const r = el.getBoundingClientRect();
      const t = tr.getBoundingClientRect();
      return { k, left: r.left - t.left, right: t.right - r.right, top: r.top, bottom: innerHeight - r.bottom, sl: tr.scrollLeft, max: tr.scrollWidth - tr.clientWidth };
    });
    expect(m.left, `${m.k} clipped left`).toBeGreaterThanOrEqual(0);
    expect(m.right, `${m.k} clipped right`).toBeGreaterThanOrEqual(0);
    expect(m.top).toBeGreaterThanOrEqual(0);
    expect(m.bottom).toBeGreaterThanOrEqual(0);
    expect(m.sl).toBeLessThanOrEqual(m.max + 1);
  }
});
