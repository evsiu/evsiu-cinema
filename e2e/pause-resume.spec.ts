// Pause → Play is one clean step (9 Dec "when you pause then play again it does a weird play pause thing several times"):
//   - a short pause: one 'play', no 'pause' after it, the button goes Play → Pause once and stays;
//   - back after a long pause (the transcode is gone): the old picture is NOT played first (it used to run, pause itself and jump),
//     the button stays on Pause through the reconnect, and the new session plays from the paused spot;
//   - the section marks stay visible over the played (blue) part of the bar.
import { expect, test, type Page } from '@playwright/test';
import { mobile } from './support/phone';
import { loadFresh } from './support/reload';

type W = Record<string, unknown>;
const t = (page: Page) => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video?: HTMLVideoElement } | undefined)?.video?.currentTime ?? 0);
const sessionOf = (page: Page) => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { session: { playSessionId: string; startSec: number } }).session);

async function signIn(page: Page, opts?: Record<string, number>) {
  if (opts) await page.addInitScript((o) => ((window as unknown as W).__evsiuRecoveryOpts = o), opts);
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** record the element's play/pause events and every change of the Play/Pause button for `ms` */
async function watch(page: Page, ms: number, press: () => Promise<void>) {
  await page.evaluate(() => {
    const w = window as unknown as W;
    const v = (w.__evsiuPlayer as { video: HTMLVideoElement }).video;
    const out: string[] = [];
    w.__pr = out;
    for (const n of ['play', 'pause']) v.addEventListener(n, () => out.push(`ev:${n}`));
    let last = document.querySelector('[data-testid=vp-playpause]')?.getAttribute('aria-label') ?? '';
    out.push(`icon:${last}`);
    w.__prTimer = setInterval(() => {
      const l = document.querySelector('[data-testid=vp-playpause]')?.getAttribute('aria-label') ?? '';
      if (l && l !== last) out.push(`icon:${(last = l)}`);
    }, 10);
  });
  await press();
  await page.waitForTimeout(ms);
  return page.evaluate(() => {
    const w = window as unknown as W;
    clearInterval(w.__prTimer as number);
    return w.__pr as string[];
  });
}

async function pressPlayButton(page: Page) {
  await page.mouse.move(900, 600);
  await page.mouse.move(960, 620);
  await page.getByTestId('vp-playpause').click();
}

test.describe.configure({ mode: 'serial' });

test('a short pause: Play resumes in one step, no pause after it, the button flips once', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2);
  await pressPlayButton(page);
  await expect.poll(() => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.paused)).toBe(true);
  await page.waitForTimeout(2500);
  const at = await t(page);
  const log = await watch(page, 3000, () => pressPlayButton(page));
  expect(log.filter((x) => x === 'ev:pause'), log.join(' ')).toHaveLength(0);
  expect(log.filter((x) => x === 'ev:play'), log.join(' ')).toHaveLength(1);
  expect(log.filter((x) => x.startsWith('icon:')), log.join(' ')).toEqual(['icon:Play', 'icon:Pause']);
  expect(await t(page)).toBeGreaterThan(at + 1);
});

test('back after a long pause: no play of the old picture, the button stays on Pause, the new session plays from the spot', async ({ page }) => {
  await signIn(page, { longPauseHlsMs: 1500, longPauseDirectMs: 1500 });
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2);
  const first = (await sessionOf(page)).playSessionId;
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.paused)).toBe(true);
  const at = await t(page);
  await page.waitForTimeout(2000);
  const log = await watch(page, 2500, () => page.keyboard.press('Space'));
  // the old element: not played again (that was the play → pause → jump), and never paused by an auto-resume fight
  expect(log.filter((x) => x.startsWith('ev:')), log.join(' ')).toEqual([]);
  // the button: Play → Pause once, no Play flash while the new session arrives
  expect(log.filter((x) => x.startsWith('icon:')), log.join(' ')).toEqual(['icon:Play', 'icon:Pause']);
  await expect.poll(async () => (await sessionOf(page)).playSessionId, { timeout: 15_000 }).not.toBe(first);
  expect(Math.abs((await sessionOf(page)).startSec - at)).toBeLessThan(0.5);
  await expect.poll(() => t(page), { timeout: 20_000 }).toBeGreaterThan(at + 0.3);
});

// Safari on CI, 24 Dec 2026: the fresh session's first play() met the stream's own load and was dropped, and the button went back to Play
test('back after a long pause, the first play() is dropped: asked again, and the button stays on Pause', async ({ page }) => {
  await signIn(page, { longPauseHlsMs: 1500, longPauseDirectMs: 1500 });
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2);
  await page.keyboard.press('Space');
  const at = await t(page);
  await page.waitForTimeout(2000);
  await page.evaluate(() => {
    const real = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = real;
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
  });
  const log = await watch(page, 2500, () => page.keyboard.press('Space'));
  expect(log.filter((x) => x.startsWith('icon:')), log.join(' ')).toEqual(['icon:Play', 'icon:Pause']);
  await expect.poll(() => t(page), { timeout: 20_000 }).toBeGreaterThan(at + 0.3);
});

test('section marks stay visible over the played part of the bar', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  // well past the "Act one" mark (16 s) so the blue fill covers it
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(1);
  await page.evaluate(() => { ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.currentTime = 30; });
  await expect.poll(() => t(page), { timeout: 15_000 }).toBeGreaterThan(30);
  await page.mouse.move(900, 600);
  await page.mouse.move(960, 620);
  const hit = await page.evaluate(() => {
    const marks = Array.from(document.querySelectorAll<HTMLElement>('.vp-chapter'));
    const fill = document.querySelector<HTMLElement>('.vp-fill')!.getBoundingClientRect();
    return marks.map((m) => {
      const r = m.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y) as HTMLElement | null;
      return { title: m.title, underFill: x < fill.right, onTop: top === m };
    });
  });
  const played = hit.filter((h) => h.underFill);
  expect(played.length, JSON.stringify(hit)).toBeGreaterThanOrEqual(2);
  for (const h of hit) expect(h.onTop, JSON.stringify(h)).toBe(true);
});

test('desktop: a click anywhere on the picture plays / pauses (like YouTube); a click on the controls does not also toggle', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2);
  const paused = () => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.paused);
  await page.mouse.click(960, 380);
  await expect.poll(paused).toBe(true);
  await expect(page.getByTestId('vp-playpause')).toHaveAttribute('aria-label', 'Play');
  await page.mouse.click(700, 300);
  await expect.poll(paused).toBe(false);
  // the Play/Pause button itself: exactly one toggle per click
  await pressPlayButton(page);
  await expect.poll(paused).toBe(true);
  await page.waitForTimeout(600);
  expect(await paused()).toBe(true);
  await pressPlayButton(page);
  await expect.poll(paused).toBe(false);
});

test('phone: a tap on the picture shows the controls and keeps playing', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...mobile(browser.browserType().name()) });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2);
  await page.waitForTimeout(4500); // the controls fade while it plays
  await page.touchscreen.tap(195, 300);
  await expect(page.getByTestId('vp-playpause')).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.paused)).toBe(false);
  await ctx.close();
});
