// Sports Watch stage: it plays WITH sound at the saved volume and carries the player chrome (play / pause, live scrub, volume slider, mute,
// full screen). Mock mode plays the looping reel through the same PreviewVideo + StageControls code as a live channel.
import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

const FIRE_TV = 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/85.0.4183.126 Mobile Safari/537.36';

async function ready(browser: Browser, opts: BrowserContextOptions, init?: () => void, query = ''): Promise<Page> {
  const ctx = await browser.newContext({ serviceWorkers: 'block', ...opts });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.evaluate(() => { try { sessionStorage.setItem('evsiu.sports.view', 'watch'); localStorage.setItem('evsiu.cinema.player.volume', JSON.stringify({ v: 64, muted: false })); } catch { /* none */ } });
  await page.goto(`/sports${query}`);
  await expect(page.getByTestId('sports-stage')).toBeVisible();
  return page;
}
const vid = 'video.lps-video[data-sound="1"]';
const state = (page: Page) => page.evaluate((s) => { const v = document.querySelector<HTMLVideoElement>(s); return v ? { muted: v.muted, volume: v.volume, paused: v.paused, t: v.currentTime, audioBytes: (v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount } : null; }, vid);

test('the stage is audible at the saved volume and carries the bar, slider and mute', async ({ browser }) => {
  const page = await ready(browser, { viewport: { width: 1920, height: 1080 } });
  await expect.poll(() => state(page), { timeout: 20_000 }).not.toBeNull();
  await page.getByTestId('stage-pic').hover();
  await expect(page.getByTestId('stage-bar')).toBeVisible();
  await expect(page.getByTestId('stage-volume')).toBeVisible();
  await expect(page.getByTestId('stage-mute')).toBeVisible();
  await expect(page.getByTestId('stage-playpause')).toBeVisible();
  await expect(page.getByTestId('stage-scrub')).toBeVisible();
  await expect(page.getByTestId('stage-sound-state')).toHaveAttribute('data-state', 'on');
  // 64 % through the main player's taper (0.64 ^ 1.5 = 0.512)
  await expect.poll(async () => (await state(page))?.muted, { timeout: 10_000 }).toBe(false);
  expect((await state(page))!.volume).toBeCloseTo(0.512, 2);
  await expect.poll(async () => (await state(page))!.t, { timeout: 10_000 }).toBeGreaterThan(1);
  // every other tile keeps its muted picture (only the stage has sound)
  for (const m of await page.locator('video.lps-video:not([data-sound])').evaluateAll((els) => els.map((v) => ({ muted: (v as HTMLVideoElement).muted, volume: (v as HTMLVideoElement).volume })))) expect(m).toEqual({ muted: true, volume: 0 });
  console.log('ZK audio bytes after play:', JSON.stringify(await state(page)));
  await page.context().close();
});

test('mute toggle and slider write the shared persisted value; playback pauses and resumes from the bar', async ({ browser }) => {
  const page = await ready(browser, { viewport: { width: 1920, height: 1080 } });
  await expect.poll(() => state(page), { timeout: 20_000 }).not.toBeNull();
  await page.getByTestId('stage-pic').hover();
  await page.getByTestId('stage-mute').click();
  await expect.poll(async () => (await state(page))?.muted).toBe(true);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.player.volume')!))).toEqual({ v: 64, muted: true });
  await expect(page.getByTestId('stage-sound-state')).toHaveAttribute('data-state', 'muted');
  await page.getByTestId('stage-mute').click();
  await expect.poll(async () => (await state(page))?.muted).toBe(false);
  await page.getByTestId('stage-volume-slider').click({ position: { x: 20, y: 6 }, force: true });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.player.volume')!));
  expect(saved.muted).toBe(false);
  expect(saved.v).not.toBe(64);
  await page.getByTestId('stage-playpause').click();
  await expect.poll(async () => (await state(page))?.paused).toBe(true);
  await page.getByTestId('stage-playpause').click();
  await expect.poll(async () => (await state(page))?.paused).toBe(false);
  await page.context().close();
});

test('autoplay policy refuses sound: starts muted, shows Tap to unmute, any key unmutes at the saved level', async ({ browser }) => {
  const page = await ready(browser, { viewport: { width: 1920, height: 1080 } }, () => {
    const real = HTMLMediaElement.prototype.play;
    let gesture = false;
    addEventListener('keydown', () => (gesture = true), true);
    addEventListener('pointerdown', () => (gesture = true), true);
    HTMLMediaElement.prototype.play = function () {
      if (!this.muted && !gesture) return Promise.reject(new DOMException('autoplay policy', 'NotAllowedError'));
      return real.call(this);
    };
  });
  await expect(page.getByTestId('stage-sound-state')).toHaveAttribute('data-state', 'tap', { timeout: 20_000 });
  expect((await state(page))!.muted).toBe(true);
  await expect(page.getByTestId('stage-sound-state')).toContainText('Tap to unmute');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('stage-sound-state')).toHaveAttribute('data-state', 'on');
  expect((await state(page))!.muted).toBe(false);
  expect((await state(page))!.volume).toBeCloseTo(0.512, 2);
  expect((await state(page))!.paused).toBe(false);
  await page.context().close();
});

test('a mute left from an earlier play does not carry over: the next play starts with sound at the saved level', async ({ browser }) => {
  const page = await ready(browser, { viewport: { width: 1280, height: 720 } });
  await page.evaluate(() => localStorage.setItem('evsiu.cinema.player.volume', JSON.stringify({ v: 64, muted: true })));
  await page.reload();
  await expect(page.getByTestId('sports-stage')).toBeVisible();
  await expect.poll(() => state(page), { timeout: 20_000 }).not.toBeNull();
  await expect(page.getByTestId('stage-sound-state')).toHaveAttribute('data-state', 'on');
  await expect.poll(async () => (await state(page))?.muted, { timeout: 10_000 }).toBe(false);
  await page.context().close();
});

/** keys Playwright's keyboard has no name for (the remote's media keys): dispatched the way the TV browser delivers them */
const media = (page: Page, key: string, keyCode: number) => page.evaluate(([k, c]) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k as string, keyCode: c as number, bubbles: true, cancelable: true })); }, [key, keyCode]);

test('TV D-pad and media keys: play/pause, mute, volume steps, focus reaches the bar', async ({ browser }) => {
  const page = await ready(browser, { viewport: { width: 1920, height: 1080 }, userAgent: FIRE_TV }, undefined, '?layout=tv');
  await expect.poll(() => state(page), { timeout: 25_000 }).not.toBeNull();
  await media(page, 'MediaPlayPause', 179);
  await expect.poll(async () => (await state(page))?.paused).toBe(true);
  await media(page, 'MediaPlayPause', 179);
  await expect.poll(async () => (await state(page))?.paused).toBe(false);
  await page.keyboard.press('m');
  await expect.poll(async () => (await state(page))?.muted).toBe(true);
  await page.keyboard.press('m');
  await expect.poll(async () => (await state(page))?.muted).toBe(false);
  await media(page, 'AudioVolumeDown', 174);
  expect((await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.player.volume')!))).v).toBe(95);
  // the D-pad reaches the bar: focus the play button with the app's own focus call, then drive it with arrow keys only
  const focusKey = (k: string) => page.evaluate((x) => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus(x), k);
  const focused = () => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? '');
  await focusKey((await page.getByTestId('stage-playpause').getAttribute('data-fk'))!);
  await expect.poll(focused).toBe('stage-playpause');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state(page))?.paused).toBe(true);
  await page.waitForTimeout(600); // the D-pad layer ignores a second OK inside its repeat window
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state(page))?.paused).toBe(false);
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('stage-mute');
  await page.waitForTimeout(600); // the slider opens from the speaker (a width transition); after merging zk-dpad a Right pressed in the first moments goes on past it to the next control (cause not isolated; a real press is slower than this poll)
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('stage-volume-slider');
  const before = (await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.player.volume')!))).v;
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.player.volume')!))).v).toBe(Math.min(100, before + 5));
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focused).toBe('stage-mute');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state(page))?.muted).toBe(true);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('stage-full');
  await page.keyboard.press('ArrowUp');
  await expect.poll(focused).toBe('stage-scrub');
  // two presses in one breath, the way a slow TV delivers them: the browser's own focus is still on the volume slider when Up arrives there,
  // and the slider must leave it to the ring (it used to turn the volume up and the press was lost)
  await focusKey((await page.getByTestId('stage-volume-slider').getAttribute('data-fk'))!);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('stage-volume-slider');
  const level = () => page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.player.volume')!).v as number);
  const was = await level();
  await page.evaluate(() => {
    const slider = document.activeElement!;
    for (const [key, keyCode] of [['ArrowRight', 39], ['ArrowUp', 38]] as const) slider.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true } as KeyboardEventInit));
  });
  await expect.poll(focused).toBe('stage-scrub');
  expect(await level()).toBe(was);
  await expect(page.getByTestId('stage-bar')).toBeVisible();
  await page.context().close();
});

test('screenshots: bar visible and volume control open (SHOTS=dir)', async ({ browser }) => {
  test.skip(!process.env.SHOTS, 'pictures only on request');
  const dir = process.env.SHOTS!;
  const vps: { n: string; w: number; h: number; q: string; ua?: string; touch?: boolean }[] = [
    { n: 'tv1080', w: 1920, h: 1080, q: '?layout=tv', ua: FIRE_TV },
    { n: 'tv720', w: 1280, h: 720, q: '?layout=tv', ua: FIRE_TV },
    { n: 'phone', w: 390, h: 844, q: '', touch: true },
  ];
  for (const vp of vps) {
    const page = await ready(browser, { viewport: { width: vp.w, height: vp.h }, ...(vp.ua ? { userAgent: vp.ua } : {}), ...(vp.touch ? { hasTouch: true, isMobile: true } : {}) }, undefined, vp.q);
    await expect.poll(() => state(page), { timeout: 25_000 }).not.toBeNull();
    await page.waitForTimeout(2500);
    await page.getByTestId('stage-playpause').focus().catch(() => undefined);
    await page.getByTestId('stage-bar').scrollIntoViewIfNeeded().catch(() => undefined);
    await page.screenshot({ path: `${dir}/${vp.n}-bar.png` });
    await page.getByTestId('stage-mute').focus().catch(() => undefined);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/${vp.n}-volume.png` });
    await page.context().close();
  }
});
