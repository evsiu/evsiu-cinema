// The whole player, on every browser family (playwright.xbrowser.config.ts): Safari (WebKit) on a Mac, an iPhone and an iPad, Firefox,
// Chrome, Edge and an Android phone. The same steps a person takes: play, pause, jump, switch language, quality, speed and subtitles,
// next episode, mini player, resume. Every switch must keep the spot, the pause and what was set, whatever engine draws the picture.
import { expect, test, type Page } from '@playwright/test';
import { waitForPlayback } from './support/player';

const FILM = '/play/m-meridian?restart=1';
const EPISODE = '/play/s-orbit?episode=s-orbit-s2e5&restart=1';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  // (WebKit's own note about a size change told one frame later, not an error of the app: see pages.xbrowser.spec.ts)
  page.on('pageerror', (e) => { if (!/^ResizeObserver loop/.test(e.message)) errors.push(e.message); });
});
test.afterEach(() => expect(errors).toEqual([]));

/** in-app navigation (one document), the way a tap on Play moves through the router */
const go = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);

async function open(page: Page, url: string) {
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await go(page, url);
  await start(page);
}
/** a browser that refuses sound without a tap plays muted and says so (that is right); one that refuses to start gets the tap here */
async function start(page: Page) {
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await waitForPlayback(page, 0.3, 30_000);
}
type State = { t: number; paused: boolean; rate: number; dur: number; w: number; subs: number; err: string | null };
const state = async (page: Page): Promise<State> => {
  // between two episodes or channels the player is drawn anew: wait for its video, then read it
  await page.locator('.vp video').waitFor({ state: 'attached' });
  const s = await page.evaluate(() => {
    const v = document.querySelector('.vp video') as HTMLVideoElement | null;
    return v && { t: v.currentTime, paused: v.paused, rate: v.playbackRate, dur: v.duration, w: v.videoWidth, subs: Array.from(v.textTracks).filter((x) => x.mode === 'showing').length, err: v.error?.message ?? null };
  });
  return s ?? state(page);
};
/** the picture is really moving: time goes on by itself, no loading ring over it */
async function moving(page: Page, live = false) {
  const from = (await state(page)).t;
  await expect.poll(async () => { const s = await state(page); return !s.paused && s.t !== from; }, { timeout: 20_000 }).toBe(true);
  const a = (await state(page)).t;
  // (the demo channel is a one-minute clip that starts over: from its last second the time goes on from 0)
  await expect.poll(async () => { const { t } = await state(page); return t > a + 0.4 || (live && t < a && t > 0.4); }, { timeout: 20_000, message: `the time goes on from ${a}` }).toBe(true);
  await expect(page.getByTestId('vp-loading')).toHaveCount(0);
}
/** the bar hides itself while playing: any touch of the player brings it back */
async function bar(page: Page) {
  if (await page.locator('.vp.show').count()) return;
  await page.evaluate(() => document.querySelector('.vp')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 200, clientY: 200 })));
  if (!(await page.locator('.vp.show').count())) await page.keyboard.press('ArrowDown');
  await expect(page.locator('.vp.show')).toHaveCount(1);
}
async function control(page: Page, id: string) {
  await bar(page);
  await page.getByTestId(id).click();
}
async function more(page: Page, id: string) {
  await bar(page);
  if (!(await page.getByTestId('vp-more-row').count())) await page.getByTestId('vp-more').click();
  await page.getByTestId(id).click();
}
const closePanel = async (page: Page, id: string) => {
  if (await page.getByTestId(id).count()) await page.keyboard.press('Escape');
  await expect(page.getByTestId(id)).toHaveCount(0);
};
const jumpTo = (page: Page, sec: number) => page.evaluate((s) => void ((document.querySelector('.vp video') as HTMLVideoElement).currentTime = s), sec);

test('play, pause, skip, drag the bar, chapters: the picture lands where it was sent and goes on', async ({ page }) => {
  await open(page, FILM);
  await moving(page);
  expect((await state(page)).w).toBeGreaterThan(0);

  await control(page, 'vp-playpause');
  await expect.poll(async () => (await state(page)).paused).toBe(true);
  const held = (await state(page)).t;
  await page.waitForTimeout(700);
  expect((await state(page)).t).toBeCloseTo(held, 1);
  await control(page, 'vp-playpause');
  await moving(page);

  // Skip Intro (4 to 16 s) lands at its end
  await page.getByTestId('skip-segment').click({ timeout: 20_000 });
  await expect.poll(async () => (await state(page)).t).toBeGreaterThanOrEqual(15.5);
  await moving(page);

  // a press on the scrub bar, then a drag along it
  await bar(page);
  const box = (await page.getByTestId('scrubber').boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.click(box.x + box.width * 0.5, y);
  await expect.poll(async () => Math.abs((await state(page)).t - 30)).toBeLessThan(4);
  await moving(page);
  await bar(page);
  if (await page.locator('html.layout-tv').count()) {
    // the remote: Right jumps ahead, held it runs on
    const from = (await state(page)).t;
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await state(page)).t, { timeout: 20_000 }).toBeGreaterThan(from + 9);
    await moving(page);
    return;
  }
  await page.mouse.move(box.x + box.width * 0.5, y);
  await page.mouse.down();
  for (const f of [0.55, 0.6, 0.65, 0.7]) await page.mouse.move(box.x + box.width * f, y);
  await expect(page.getByTestId('trickplay')).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await state(page)).t - 42)).toBeLessThan(4);
  await moving(page);

  // back to a chapter
  await more(page, 'vp-chapters');
  await page.getByTestId('chapter-3').click(); // "Act two" at 34 s
  await expect.poll(async () => Math.abs((await state(page)).t - 34)).toBeLessThan(3);
  await moving(page);
});

test('language, subtitles, quality and speed: the film goes on from the same spot with everything still set', async ({ page }) => {
  await open(page, FILM);
  await jumpTo(page, 20);
  await moving(page);
  await more(page, 'vp-speed');
  await page.getByTestId('speed-1.25').click();
  await expect.poll(async () => (await state(page)).rate).toBe(1.25);
  await closePanel(page, 'speed-panel');
  await more(page, 'vp-sleep');
  await page.getByTestId('sleep-60').click();
  await expect(page.getByTestId('sleep-status')).toContainText('Sleep in');

  // subtitles on
  await control(page, 'vp-tracks');
  await page.getByTestId('sub-en').click();
  await expect.poll(async () => (await state(page)).subs).toBe(1);
  // another language
  const opts = page.getByTestId('tracks-panel').locator('.vp-opt:not([data-testid^="sub-"]):not([data-testid^="audio-"]):not(.on)');
  const before = (await state(page)).t;
  await opts.first().click();
  await closePanel(page, 'tracks-panel');
  await moving(page);
  const afterAudio = await state(page);
  expect(afterAudio.t).toBeGreaterThan(before - 3);
  expect(afterAudio.t).toBeLessThan(before + 15);
  expect(afterAudio.rate).toBe(1.25);
  await expect.poll(async () => (await state(page)).subs).toBe(1);

  // quality, playing
  const q0 = (await state(page)).t;
  await more(page, 'vp-quality');
  await page.getByTestId('quality-720p').click();
  await moving(page);
  const q1 = await state(page);
  expect(q1.t).toBeGreaterThan(q0 - 3);
  expect(q1.t).toBeLessThan(q0 + 15);
  expect(q1.rate).toBe(1.25);
  await expect(page.getByTestId('sleep-status')).toContainText('Sleep in');
  await expect.poll(async () => (await state(page)).subs).toBe(1);

  // quality, paused: it stays paused on the same picture
  await control(page, 'vp-playpause');
  await expect.poll(async () => (await state(page)).paused).toBe(true);
  const p0 = (await state(page)).t;
  await more(page, 'vp-quality');
  await page.getByTestId('quality-original').click();
  await page.waitForTimeout(2500);
  const p1 = await state(page);
  expect(p1.paused).toBe(true);
  expect(Math.abs(p1.t - p0)).toBeLessThan(1.5);
  await control(page, 'vp-playpause');
  await moving(page);
});

test('the next episode starts by itself, keeps the speed, and the mini player keeps playing while you browse', async ({ page }) => {
  await open(page, EPISODE);
  await more(page, 'vp-speed');
  await page.getByTestId('speed-1.25').click();
  await closePanel(page, 'speed-panel');
  const first = new URL(page.url()).search;
  await bar(page);
  await page.locator('.vp [aria-label="Next episode"]').click();
  await expect.poll(() => new URL(page.url()).search, { timeout: 20_000 }).not.toBe(first);
  await start(page);
  await moving(page);
  expect((await state(page)).rate).toBe(1.25);

  await page.goBack();
  // a TV has no mini player: Back ends the film there
  if (await page.locator('html.layout-tv').count()) return void (await expect(page.locator('.vp video')).toHaveCount(0));
  const mini = page.getByTestId('mini-player');
  await expect(mini).toBeVisible();
  const t0 = await page.evaluate(() => document.querySelector('video')!.currentTime);
  await expect.poll(() => page.evaluate(() => document.querySelector('video')!.currentTime)).toBeGreaterThan(t0 + 0.8);
  await page.getByTestId('mini-expand').click({ force: true });
  await expect(page.getByTestId('mini-player')).toHaveCount(0);
  await moving(page);
  await page.goBack();
  await page.getByTestId('mini-close').click({ force: true });
  await expect(page.locator('[data-testid="mini-player"]')).toHaveCount(0);
});

test('Back while the picture stalls for a moment still keeps the film in the corner', async ({ page }) => {
  await open(page, FILM);
  await moving(page);
  const tv = await page.locator('html.layout-tv').count(); // (no mini player on a TV: Back ends the film there)
  await page.evaluate(() => {
    document.querySelector('.vp video')!.dispatchEvent(new Event('waiting'));
    setTimeout(() => history.back(), 0);
  });
  if (tv) return void (await expect(page.locator('.vp video')).toHaveCount(0));
  await expect(page.getByTestId('mini-player')).toBeVisible();
  await page.getByTestId('mini-close').click({ force: true });
  await expect(page.locator('.vp video')).toHaveCount(0);
});

test('leave a film halfway, come back: it offers the same spot and plays from there', async ({ page }) => {
  await open(page, FILM);
  await jumpTo(page, 33);
  await moving(page);
  await page.goto('/title/movie/m-meridian');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await go(page, '/play/m-meridian');
  // the question is asked once the film is open; answering it is part of coming back
  await expect(page.getByTestId('resume-yes').or(page.getByTestId('video-player')).first()).toBeVisible({ timeout: 20_000 });
  if (await page.getByTestId('resume-yes').isVisible()) await page.getByTestId('resume-yes').click();
  await start(page);
  await expect.poll(async () => (await state(page)).t).toBeGreaterThan(29);
  await moving(page);
});

test('live TV: a channel opens, another one takes over, back leaves', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await go(page, '/live/channels');
  const tiles = page.locator('.channel-tile');
  await expect(tiles.first()).toBeVisible({ timeout: 20_000 });
  await tiles.first().click();
  await expect(page).toHaveURL(/\/play\//);
  await start(page);
  await moving(page, true);
  const first = page.url();
  await page.goBack();
  await expect(tiles.nth(1)).toBeVisible();
  await tiles.nth(1).click({ position: { x: 20, y: 20 } });
  await expect.poll(() => page.url()).not.toBe(first);
  await start(page);
  await moving(page, true);
});
