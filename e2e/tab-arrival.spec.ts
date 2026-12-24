// What a tab or sub-tab shows the moment it is pressed (24 Dec 2026, "moving on top tab theres still lag in its own animation and switching between
// tabs and subtabs"): the bar moves first, and a page opened from the bar builds the rows below the screen only after it shows.
import { expect, test, type Page } from '@playwright/test';
import { focusedId, press } from './support/dpad';

const LAYOUTS = [
  { name: 'Zidoo', w: 1920, h: 1080, q: 'layout=tv&glass=lite&' },
  { name: 'Fire TV', w: 960, h: 540, q: 'layout=tv&' },
  { name: 'computer', w: 1440, h: 900, q: '' },
] as const;

async function open(page: Page, l: { w: number; h: number; q: string }): Promise<void> {
  await page.setViewportSize({ width: l.w, height: l.h });
  await page.goto(`/profiles?${l.q}mockSpeed=6`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.waitForTimeout(1500);
}
const toBar = async (page: Page): Promise<void> => {
  for (let i = 0; i < 6 && !(await focusedId(page))?.startsWith('tab-'); i++) await press(page, 'ArrowUp');
};

for (const l of LAYOUTS)
  test(`${l.name}: the underline has arrived before the page changes`, async ({ page }) => {
    await open(page, l);
    const r = await page.evaluate(async () => {
      const line = document.querySelector<HTMLElement>('.tab-underline')!;
      const from = line.getBoundingClientRect().left;
      const real = Document.prototype.startViewTransition as (cb: () => unknown) => unknown;
      let atBuild = NaN;
      Document.prototype.startViewTransition = function (this: Document, cb: () => unknown) {
        return real.call(this, () => ((atBuild = line.getBoundingClientRect().left), cb()));
      } as never;
      document.querySelector<HTMLElement>('[data-testid="tab-mylist"]')!.click();
      await new Promise((r) => setTimeout(r, 1800));
      return { from, atBuild, end: line.getBoundingClientRect().left, path: location.pathname };
    });
    expect(r.path).toBe('/mylist');
    expect(Math.abs(r.end - r.from)).toBeGreaterThan(100);
    // (the slide eases out: on a loaded machine its last frame can be a few pixels short, which is not the jump this guards against)
    expect(Math.abs(r.atBuild - r.end) / Math.abs(r.end - r.from), JSON.stringify(r)).toBeLessThan(0.05);
  });

for (const l of LAYOUTS.slice(0, 2))
  test(`${l.name}: Down right after a tab opens walks the rows in order, also into one that is not built yet`, async ({ page }) => {
    await open(page, l);
    await toBar(page);
    for (let i = 0; i < 4 && (await focusedId(page)) !== 'tab-movies'; i++) await press(page, 'ArrowRight');
    expect(await focusedId(page)).toBe('tab-movies');
    // Down is pressed in the very frame the new page is there: its second row is still a placeholder then
    await page.evaluate(() => {
      const w = window as unknown as { __built: number };
      new MutationObserver((_, mo) => {
        const p = document.querySelector('[data-testid="page-movie"]');
        if (!p) return;
        mo.disconnect();
        w.__built = [...p.querySelectorAll('[data-row-id]')].filter((r) => !r.querySelector('[data-ph]')).length;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="page-movie"]');
    const row = () => page.evaluate(() => {
      const at = document.querySelector('[data-focused="true"]')?.closest('[data-row-id]');
      return at ? [...document.querySelectorAll('.page [data-row-id]')].indexOf(at) : -1;
    });
    const seen: number[] = [];
    for (let i = 0; i < 10 && Math.max(-1, ...seen) < 3; i++) {
      await press(page, 'ArrowDown');
      seen.push(await row());
    }
    expect(await page.evaluate(() => (window as unknown as { __built: number }).__built)).toBe(1);
    expect(seen.filter((r) => r >= 0), seen.join(' ')).toEqual([0, 1, 2, 3]);
  });

// (the narrow TV: the first row's title wraps beside its note there, which makes that row taller than the ones below it)
for (const l of [...LAYOUTS, { name: 'narrow TV', w: 900, h: 540, q: 'layout=tv&' }])
  test(`${l.name}: nothing moves when the rows below the screen are filled in`, async ({ page }) => {
    await open(page, l);
    // slowed down: the rows are then filled in over several frames, as on a TV
    await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const tops = await page.evaluate(async () => {
      const out: number[][] = [];
      const read = () => [...document.querySelectorAll('[data-testid="page-show"] [data-row-id]')].slice(0, 4).map((r) => Math.round(r.getBoundingClientRect().top + scrollY));
      document.querySelector<HTMLElement>('[data-testid="tab-shows"]')!.click();
      for (const end = performance.now() + 2500; performance.now() < end; ) {
        await new Promise((r) => requestAnimationFrame(r)); // every frame: a wrong height can last for a few only
        const x = read();
        if (x.length) out.push(x);
      }
      return out;
    });
    const last = tops.at(-1)!;
    // the row in view never moves, and those below stay where they will be
    for (const t of tops) t.forEach((y, i) => expect(Math.abs(y - last[i]!), `row ${i}: ${JSON.stringify([...new Set(tops.map(String))])}`).toBeLessThanOrEqual(2));
  });

for (const l of LAYOUTS)
  test(`${l.name}: a pressed sub-tab is lit before its page is built`, async ({ page }) => {
    await open(page, l);
    await page.getByTestId('tab-live').click();
    await expect(page.getByTestId('live-tab-channels')).toBeVisible();
    await page.waitForTimeout(1200);
    const r = await page.evaluate(async () => {
      const guide = document.querySelector<HTMLElement>('[data-testid="live-tab-guide"]')!;
      const channels = document.querySelector<HTMLElement>('[data-testid="live-tab-channels"]')!;
      const frames: string[] = [];
      channels.click();
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        frames.push(`${guide.classList.contains('on') ? 'guide' : ''}${channels.classList.contains('on') ? 'channels' : ''}`);
      }
      return frames;
    });
    expect([...new Set(r.slice(1))], r.join(' ')).toEqual(['channels']);
  });
