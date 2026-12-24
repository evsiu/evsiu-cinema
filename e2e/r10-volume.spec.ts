// Round 10: the player's volume slider (web / desktop): hover-expands from the speaker, a click / ↑ ↓ / the mouse wheel
// change the media element's volume (ramped, no clicks), the level is a fill, and it persists across a reload
// (this device's localStorage only). Phones keep Mute only and always play at full (iOS has no page-controlled volume).
import { expect, test, type Page } from '@playwright/test';
import { loadFresh, reload } from './support/reload';
import { mobile } from './support/phone';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const media = (page: Page) => page.evaluate(() => {
  const v = (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video;
  return v ? { t: v.currentTime, vol: Math.round(v.volume * 100), muted: v.muted } : null;
});
// the element plays at the player's taper (playerGain: level^1.5), so a 30 % slider is 0.16 on the element
const gain = (v: number) => Math.round(Math.pow(v / 100, 1.5) * 100);
const play = async (page: Page) => {
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(async () => (await media(page))?.t ?? 0, { timeout: 20_000 }).toBeGreaterThan(0.3);
};

test('player volume: hover expands the slider; click, ↑/↓ and the wheel set the volume; it persists after a reload', async ({ page }) => {
  await signIn(page);
  await play(page);
  // past the mock intro (4-16 s): its Skip Intro button takes the focus once the keys go quiet (Apple-TV rule, nav/okPress.ts), and on a
  // slow runner it came up mid-test and took the arrows away from the slider (↑ landed on Skip: 20 stayed 20). 20 s leaves ~30 s before the credits.
  await page.evaluate(() => { (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.currentTime = 20; });
  await expect.poll(async () => (await media(page))?.t ?? 0, { timeout: 5000 }).toBeGreaterThan(19);
  const vol = page.getByTestId('vp-volume');
  await page.mouse.move(500, 500);
  await expect(vol).toBeVisible();
  const slider = page.getByTestId('vp-volume-slider');
  expect(await slider.evaluate((e) => e.getBoundingClientRect().width)).toBeLessThan(4); // collapsed
  await vol.hover();
  await expect.poll(() => slider.evaluate((e) => e.getBoundingClientRect().width), { timeout: 2000 }).toBeGreaterThan(100);
  await page.waitForTimeout(350); // the expand transition (220 ms) has settled
  // a click at 30 % of the track
  const track = slider.locator('.vol-track');
  const box = (await track.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  await expect(slider).toHaveAttribute('aria-valuenow', '30');
  await expect.poll(async () => (await media(page))!.vol, { timeout: 2000 }).toBe(gain(30));
  // the fill shows it
  // (the fill slides there over 150 ms; on a busy runner the slide can start late, so wait for it)
  await expect.poll(() => page.getByTestId('vp-volume-fill').evaluate((e) => getComputedStyle(e).transform), { timeout: 2000 }).toMatch(/matrix\(0\.3, 0, 0, 1/);
  // ↑ / ↓ while the slider has focus (5 % steps)
  await slider.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(slider).toHaveAttribute('aria-valuenow', '20');
  await expect.poll(async () => (await media(page))!.vol, { timeout: 2000 }).toBe(gain(20));
  await expect(page.getByTestId('player-strip')).toHaveCount(0); // Down didn't open the tab strip
  await page.keyboard.press('ArrowUp');
  await expect(slider).toHaveAttribute('aria-valuenow', '25');
  // the wheel over it
  await vol.hover();
  await page.mouse.wheel(0, -100);
  await expect(slider).toHaveAttribute('aria-valuenow', '30');
  await expect.poll(async () => (await media(page))!.vol, { timeout: 2000 }).toBe(gain(30));
  // smooth: a big jump passes through intermediate levels (no click)
  const steps = await page.evaluate(async () => {
    const v = (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video;
    // every level the fade sets (volumechange). The fade is time-based over animation frames (Volume.tsx rampVolume, 160 ms): on a
    // starved CI runner the first frame came after the whole 160 ms and the fade went 30 -> 0 in one step, which says nothing about
    // the app. So the frames are driven here, one every ~25 ms of real time: the same ramp a device runs at 40 fps.
    const seen: number[] = [];
    const rec = () => seen.push(Math.round(v.volume * 100));
    v.addEventListener('volumechange', rec);
    const raf = window.requestAnimationFrame;
    const q: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => q.push(cb);
    try {
      (document.querySelector('[data-testid="vp-mute"]') as HTMLElement).click();
      for (let i = 0; i < 200 && !q.length; i++) await new Promise((r) => setTimeout(r, 5)); // React applies the mute, the ramp asks for a frame
      for (let f = 0; f < 40 && q.length; f++) {
        const t = performance.now();
        while (performance.now() - t < 25) { /* one frame's worth of real time */ }
        for (const cb of q.splice(0)) cb(performance.now());
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      window.requestAnimationFrame = raf;
      v.removeEventListener('volumechange', rec);
    }
    return seen;
  });
  expect(steps.some((x) => x > 0 && x < gain(30))).toBe(true);
  expect((await media(page))!.muted).toBe(true);
  await expect(page.getByTestId('vp-mute')).toHaveAttribute('aria-label', 'Unmute');
  await page.getByTestId('vp-mute').click();
  await expect.poll(async () => (await media(page))!, { timeout: 2000 }).toMatchObject({ vol: gain(30), muted: false });
  // persists on this device (localStorage); the level is per device, so nothing goes to the profile
  await page.waitForTimeout(600);
  await reload(page);
  await expect.poll(async () => (await media(page))?.t ?? 0, { timeout: 20_000 }).toBeGreaterThan(0.3);
  expect((await media(page))!).toMatchObject({ vol: gain(30), muted: false });
  await expect(page.getByTestId('vp-volume-slider')).toHaveAttribute('aria-valuenow', '30');
});

test('player volume on a phone: Mute only, no slider', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...mobile(browser.browserType().name()), userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  const page = await ctx.newPage();
  await signIn(page);
  await play(page);
  await page.getByTestId('video-player').click();
  await expect(page.getByTestId('vp-mute')).toBeVisible();
  await expect(page.getByTestId('vp-volume-slider')).toHaveCount(0);
  await ctx.close();
});

test('a phone always plays at full level: a level saved earlier (or on a computer) never turns it down', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...mobile(browser.browserType().name()), userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  const page = await ctx.newPage();
  await signIn(page);
  await page.evaluate(() => localStorage.setItem('evsiu.cinema.player.volume', JSON.stringify({ v: 30, muted: true })));
  await play(page);
  await expect.poll(async () => (await media(page))!, { timeout: 5000 }).toMatchObject({ vol: 100, muted: false });
  await ctx.close();
});

test('every play starts with sound: a mute from the last play does not carry over', async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => localStorage.setItem('evsiu.cinema.player.volume', JSON.stringify({ v: 30, muted: true })));
  await play(page);
  await expect.poll(async () => (await media(page))!, { timeout: 5000 }).toMatchObject({ vol: gain(30), muted: false });
});

test('the browser refuses sound (autoplay policy): picture starts silent with a "Sound on" pill; the first key gives the sound back', async ({ page }) => {
  await page.addInitScript(() => {
    const real = HTMLMediaElement.prototype.play;
    let gesture = false;
    addEventListener('keydown', () => (gesture = true), true);
    addEventListener('pointerdown', () => (gesture = true), true);
    HTMLMediaElement.prototype.play = function () {
      if (!this.muted && !gesture && location.pathname.startsWith('/play/')) return Promise.reject(new DOMException('autoplay policy', 'NotAllowedError'));
      return real.call(this);
    };
  });
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await expect(page.getByTestId('sound-on')).toBeVisible({ timeout: 20_000 });
  expect((await media(page))!.muted).toBe(true);
  await page.keyboard.press('Shift');
  await expect(page.getByTestId('sound-on')).toHaveCount(0);
  expect((await media(page))!.muted).toBe(false);
});
