// The player's remote on the TV layout (layout=tv, Fire TV): keyboard events with the Android / Fire TV key codes drive the VOD and Live
// player and the test asserts WHERE THE CURSOR IS after each sequence (docs/notes/player-browser-bar-and-dpad-2026-11-06.md has the state machine).
// The Fire TV bug: with the bar hidden, Down opened the TOP tab strip instead of the bottom bar.
import { expect, test, type Page } from '@playwright/test';

const KEYS = {
  Up: { key: 'ArrowUp', code: 38 }, Down: { key: 'ArrowDown', code: 40 }, Left: { key: 'ArrowLeft', code: 37 }, Right: { key: 'ArrowRight', code: 39 },
  OK: { key: 'Enter', code: 13 }, Back: { key: 'Escape', code: 27 },
  PlayPause: { key: 'MediaPlayPause', code: 179 }, Play: { key: 'MediaPlay', code: 415 }, Pause: { key: 'MediaPause', code: 19 },
  FF: { key: 'MediaFastForward', code: 417 }, Rew: { key: 'MediaRewind', code: 412 }, Menu: { key: 'ContextMenu', code: 93 },
  ChUp: { key: 'ChannelUp', code: 427 }, ChDown: { key: 'ChannelDown', code: 428 },
  // raw Android KeyEvent codes (a shell that forwards them without a key name)
  aUp: { key: '', code: 19 }, aDown: { key: '', code: 20 }, aLeft: { key: '', code: 21 }, aRight: { key: '', code: 22 }, aOK: { key: '', code: 23 },
  aBack: { key: '', code: 4 }, aPlayPause: { key: '', code: 85 }, aPlay: { key: '', code: 126 }, aPause: { key: '', code: 127 }, aFF: { key: '', code: 90 }, aRew: { key: '', code: 89 }, aMenu: { key: '', code: 82 },
} as const;
type K = keyof typeof KEYS;

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function open(page: Page, url: string) {
  await signIn(page);
  await page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);
  await expect.poll(() => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(0.5);
  // park between the mock's intro (4-16 s) and credits (51 s+): a Skip button takes the cursor when it appears, and that is not what these tests are about
  await page.evaluate(() => { (document.querySelector('video') as HTMLVideoElement).currentTime = 30; });
  await page.waitForTimeout(700);
}
/** a keydown (and keyup) the way a remote sends it: the key, the keyCode, optionally as an auto-repeat */
async function press(page: Page, k: K, o: { repeat?: boolean; wait?: number } = {}) {
  const { key, code } = KEYS[k];
  await page.evaluate(([key, code, repeat]) => {
    const mk = (type: string) => {
      const e = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, repeat });
      Object.defineProperty(e, 'keyCode', { get: () => code });
      Object.defineProperty(e, 'which', { get: () => code });
      return e;
    };
    // (on the body, like a real key: the capture-phase listeners run before the bubble ones; dispatching on window itself runs them in registration order)
    document.body.dispatchEvent(mk('keydown'));
    document.body.dispatchEvent(mk('keyup'));
  }, [key, code, !!o.repeat] as const);
  await page.waitForTimeout(o.wait ?? 160);
}
const focused = (page: Page) => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? null);
const focusedInPlayer = (page: Page) => page.evaluate(() => { const e = document.querySelector('[data-focused="true"]'); return !!e && !!e.closest('.vp'); });
const barShown = (page: Page) => page.evaluate(() => !!document.querySelector('.vp.show'));
const paused = (page: Page) => page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).paused);
const onPlay = (page: Page) => page.evaluate(() => location.pathname.startsWith('/play'));
const stripOpen = (page: Page) => page.getByTestId('player-strip').isVisible().catch(() => false);
/** the D-pad only: a snake over the rows (Right along a row, Down at its end, then Left back) until the control has the cursor */
async function walkTo(page: Page, tid: string) {
  let dir: K = 'Right';
  for (let i = 0; i < 60 && (await focused(page)) !== tid; i++) {
    const before = await page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-fk'));
    await press(page, dir, { wait: 110 });
    const after = await page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-fk'));
    if (after === before) {
      await press(page, 'Down', { wait: 110 });
      dir = dir === 'Right' ? 'Left' : 'Right';
    }
  }
  await expect.poll(() => focused(page)).toBe(tid);
}
/** hide the bar the quick way (Back hides a visible bar) */
async function hideBar(page: Page) {
  await press(page, 'Back', { wait: 500 });
  await expect.poll(() => barShown(page)).toBe(false);
}

test.describe.configure({ timeout: 180_000 });
const VOD = '/play/s-orbit?episode=s-orbit-s2e6&restart=1';

test.describe('VOD player on layout=tv', () => {
  test('Down with the bar hidden reveals the BOTTOM bar on the scrub bar, not the top strip; Up goes to the top strip, Back returns', async ({ page }) => {
    await open(page, VOD);
    await hideBar(page);
    await press(page, 'Down', { wait: 450 });
    await expect.poll(() => barShown(page)).toBe(true);
    await expect.poll(() => stripOpen(page)).toBe(false);
    await expect.poll(() => focused(page)).toBe('scrubber');
    await press(page, 'Up', { wait: 500 });
    await expect.poll(() => stripOpen(page)).toBe(true);
    await expect.poll(() => focused(page)).toBe('strip-info');
    await press(page, 'Back', { wait: 400 });
    await expect.poll(() => stripOpen(page)).toBe(false);
    await expect.poll(() => focused(page)).toBe('scrubber');
    await expect.poll(() => onPlay(page)).toBe(true);
  });

  test('Up and Left / Right with the bar hidden also reveal the bar first (they never jump to the top strip or a hidden control)', async ({ page }) => {
    await open(page, VOD);
    await hideBar(page);
    await press(page, 'Up', { wait: 450 });
    await expect.poll(() => barShown(page)).toBe(true);
    await expect.poll(() => stripOpen(page)).toBe(false);
    await expect.poll(() => focused(page)).toBe('scrubber');
    await hideBar(page);
    await press(page, 'Right', { wait: 450 });
    await expect.poll(() => barShown(page)).toBe(true);
    await expect.poll(() => focused(page)).toBe('scrubber');
  });

  test('bar visible: rows go scrub -> controls -> More row and back, one row per press, never to the strip from below, never out of the player', async ({ page }) => {
    await open(page, VOD);
    await press(page, 'Right', { wait: 300 }); // wake the bar, cursor on the scrub bar
    await press(page, 'Left', { wait: 300 });
    await expect.poll(() => focused(page)).toBe('scrubber');
    await press(page, 'Down');
    await expect.poll(() => focused(page)).toBe('vp-playpause');
    await press(page, 'Down'); // the bottom edge: nothing (it used to open the top strip)
    await expect.poll(() => focused(page)).toBe('vp-playpause');
    await expect.poll(() => stripOpen(page)).toBe(false);
    // open More
    await walkTo(page, 'vp-more');
    await expect.poll(() => focused(page)).toBe('vp-more');
    await press(page, 'OK', { wait: 300 });
    await expect(page.getByTestId('vp-more-row')).toBeVisible();
    const inMore = () => page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('.vp-more-row'));
    await press(page, 'Down', { wait: 250 });
    await expect.poll(inMore).toBe(true);
    for (let i = 0; i < 3; i++) await press(page, 'Down', { wait: 150 }); // the bottom edge: stays in the row (no strip, no escape)
    await expect.poll(inMore).toBe(true);
    await expect.poll(() => stripOpen(page)).toBe(false);
    for (let i = 0; i < 4 && (await inMore()); i++) await press(page, 'Up', { wait: 150 });
    await expect.poll(inMore).toBe(false);
    await expect.poll(() => focusedInPlayer(page)).toBe(true);
    await press(page, 'Up');
    await expect.poll(() => focused(page)).toBe('scrubber');
    // Back closes the More row (it is still open), then hides the bar, then leaves
    await press(page, 'Back', { wait: 400 });
    await expect(page.getByTestId('vp-more-row')).toHaveCount(0);
    await expect.poll(() => onPlay(page)).toBe(true);
    await expect.poll(() => barShown(page)).toBe(true);
    await press(page, 'Back', { wait: 500 });
    await expect.poll(() => barShown(page)).toBe(false);
    await expect.poll(() => onPlay(page)).toBe(true);
    await press(page, 'Back', { wait: 800 });
    await expect.poll(() => onPlay(page)).toBe(false);
  });

  test('Left / Right on the scrub bar seek in steps that grow while held; one seek lands when the presses stop', async ({ page }) => {
    await open(page, VOD);
    await hideBar(page);
    await press(page, 'Down', { wait: 300 });
    await expect.poll(() => focused(page)).toBe('scrubber');
    await page.evaluate(() => { (document.querySelector('video') as HTMLVideoElement).currentTime = 20; });
    await page.waitForTimeout(300);
    await press(page, 'Right', { wait: 120 });
    await expect(page.getByTestId('trickplay')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime), { timeout: 5000 }).toBeGreaterThan(25);
    await press(page, 'Left', { wait: 300 });
    await expect.poll(() => page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime), { timeout: 6000 }).toBeLessThan(25);
    await expect.poll(() => focused(page)).toBe('scrubber');
  });

  test('OK with the bar hidden toggles play / pause; a held OK (Select long press) toggles once', async ({ page }) => {
    await open(page, VOD);
    await hideBar(page);
    await press(page, 'OK', { wait: 400 });
    await expect.poll(() => paused(page)).toBe(true);
    await expect.poll(() => barShown(page)).toBe(true);
    await press(page, 'OK', { wait: 400 }); // bar visible, cursor on the scrub bar: its own OK toggles
    await expect.poll(() => paused(page)).toBe(false);
    await hideBar(page);
    await press(page, 'OK', { wait: 100 });
    for (let i = 0; i < 6; i++) await press(page, 'OK', { repeat: true, wait: 60 });
    await expect.poll(() => paused(page)).toBe(true);
  });

  test('Back with the bar up only hides the bar, even when paused; the next Back leaves the player', async ({ page }) => {
    await open(page, VOD);
    await hideBar(page);
    await press(page, 'OK', { wait: 400 });
    await expect.poll(() => paused(page)).toBe(true);
    await expect.poll(() => barShown(page)).toBe(true);
    await press(page, 'Back', { wait: 500 });
    await expect.poll(() => barShown(page)).toBe(false);
    expect(await page.evaluate(() => location.pathname)).toContain('/play/');
    expect(await paused(page)).toBe(true);
    await press(page, 'Back', { wait: 800 });
    await expect.poll(() => page.evaluate(() => location.pathname)).not.toContain('/play/');
  });

  test('media keys: Play / Pause / PlayPause (DOM names and raw Android codes), FF / Rew are 30 s', async ({ page }) => {
    await open(page, VOD);
    for (const [k, want] of [['PlayPause', true], ['PlayPause', false], ['Pause', true], ['Play', false], ['aPlayPause', true], ['aPlay', false], ['aPause', true], ['aPlay', false]] as const) {
      await press(page, k, { wait: 450 });
      await expect.poll(() => paused(page), { message: k }).toBe(want);
    }
    await page.evaluate(() => { (document.querySelector('video') as HTMLVideoElement).currentTime = 15; });
    await page.waitForTimeout(300);
    await press(page, 'FF', { wait: 400 });
    expect(await page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime)).toBeGreaterThan(41);
    await press(page, 'Rew', { wait: 400 });
    expect(await page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime)).toBeLessThan(25);
    // Space on a focused button is play / pause only (the browser's click on the button must not also fire)
    await press(page, 'Down', { wait: 300 });
    await press(page, 'Down', { wait: 200 });
    await walkTo(page, 'vp-more');
    const before = await paused(page);
    await page.keyboard.press(' ');
    await page.waitForTimeout(300);
    await expect.poll(() => paused(page)).toBe(!before);
    await expect(page.getByTestId('vp-more-row')).toHaveCount(0);
  });

  test('raw Android DPAD codes (19..23, no key name) behave like the arrows and OK', async ({ page }) => {
    await open(page, VOD);
    await hideBar(page);
    await press(page, 'aDown', { wait: 450 });
    await expect.poll(() => focused(page)).toBe('scrubber');
    await expect.poll(() => stripOpen(page)).toBe(false);
    await press(page, 'aDown');
    await expect.poll(() => focused(page)).toBe('vp-playpause');
    await press(page, 'aRight');
    expect((await focused(page)) ?? '').not.toBe('vp-playpause');
    await press(page, 'aLeft');
    await expect.poll(() => focused(page)).toBe('vp-playpause');
    await press(page, 'aOK', { wait: 250 });
    await expect.poll(() => paused(page)).toBe(true);
    await press(page, 'aOK', { wait: 250 });
    await expect.poll(() => paused(page)).toBe(false);
    await press(page, 'aUp');
    await press(page, 'aUp', { wait: 450 });
    await expect.poll(() => stripOpen(page)).toBe(true);
    await press(page, 'aBack', { wait: 400 });
    await expect.poll(() => stripOpen(page)).toBe(false);
  });

  test('Menu opens the audio / subtitles strip and closes it; a keypress every second keeps the bar up; idle hides it and the next arrow brings the cursor back', async ({ page }) => {
    await open(page, VOD);
    await press(page, 'Menu', { wait: 500 });
    await expect.poll(() => stripOpen(page)).toBe(true);
    await press(page, 'Menu', { wait: 500 });
    await expect.poll(() => stripOpen(page)).toBe(false);
    await expect.poll(() => focused(page)).toBe('scrubber');
    for (let i = 0; i < 6; i++) { await press(page, i % 2 ? 'Left' : 'Right', { wait: 900 }); await expect.poll(() => barShown(page)).toBe(true); }
    await expect.poll(() => barShown(page), { timeout: 9000 }).toBe(false);
    await press(page, 'Down', { wait: 450 });
    await expect.poll(() => barShown(page)).toBe(true);
    await expect.poll(() => focused(page)).toBe('scrubber');
  });

  test('menus: Language and speed panels take the cursor and Back puts it back on the control that opened them', async ({ page }) => {
    await open(page, VOD);
    await press(page, 'Down', { wait: 300 });
    await press(page, 'Down', { wait: 200 });
    await walkTo(page, 'vp-tracks');
    await expect.poll(() => focused(page)).toBe('vp-tracks');
    await press(page, 'OK', { wait: 500 });
    await expect(page.getByTestId('tracks-panel')).toBeVisible();
    expect(await page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('.vp-panel'))).toBe(true);
    await press(page, 'Down', { wait: 150 });
    await expect.poll(() => focusedInPlayer(page)).toBe(true);
    await press(page, 'Back', { wait: 500 });
    await expect(page.getByTestId('tracks-panel')).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe('vp-tracks');
    // the speed panel from More
    await walkTo(page, 'vp-more');
    await press(page, 'OK', { wait: 300 });
    await page.getByTestId('vp-speed').scrollIntoViewIfNeeded().catch(() => undefined);
    await walkTo(page, 'vp-speed');
    await expect.poll(() => focused(page)).toBe('vp-speed');
    await press(page, 'OK', { wait: 500 });
    expect(await page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('.vp-panel'))).toBe(true);
    await press(page, 'Down', { wait: 150 });
    await press(page, 'OK', { wait: 300 }); // pick a speed
    await press(page, 'Back', { wait: 500 });
    await expect.poll(() => focusedInPlayer(page)).toBe(true);
    await expect.poll(() => onPlay(page)).toBe(true);
  });

  test('the Up Next card owns its arrows; Down from it goes to the bar; the focus never leaves the player', async ({ page }) => {
    await open(page, VOD);
    await page.evaluate(() => { const v = document.querySelector('video') as HTMLVideoElement; v.currentTime = Math.max(0, v.duration - 14); });
    await expect(page.getByTestId('next-card')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => focused(page)).toBe('next-play');
    await press(page, 'Right', { wait: 200 });
    await expect.poll(() => focusedInPlayer(page)).toBe(true);
    expect(await focused(page)).not.toBe('next-play');
    await press(page, 'Left', { wait: 200 });
    await expect.poll(() => focused(page)).toBe('next-play');
    await press(page, 'Up', { wait: 200 });
    await expect.poll(() => focusedInPlayer(page)).toBe(true);
    await expect.poll(() => onPlay(page)).toBe(true);
  });
});

test.describe('Live player on layout=tv', () => {
  // live channels have the movie bar (15 Dec 2026, PR 319): Down opens it on the scrub bar, the controls row below, the Watch live /
  // Start from beginning row above, then the channel strip
  test('Down with the bar hidden reveals the bar on the scrub bar; Up goes through the live row, then to the strip; channel keys zap', async ({ page }) => {
    await open(page, '/play/ch-3-1?channel=1');
    await hideBar(page);
    await press(page, 'Down', { wait: 450 });
    await expect.poll(() => barShown(page)).toBe(true);
    await expect.poll(() => stripOpen(page)).toBe(false);
    await expect.poll(() => focused(page)).toBe('scrubber');
    await press(page, 'Down');
    await expect.poll(() => focused(page)).toBe('vp-playpause');
    await expect.poll(() => stripOpen(page)).toBe(false);
    await press(page, 'Up');
    await expect.poll(() => focused(page)).toBe('scrubber');
    await press(page, 'Up');
    expect(await page.evaluate(() => !!document.querySelector('[data-focused="true"]')?.closest('.live-bar'))).toBe(true);
    await press(page, 'Up', { wait: 500 });
    await expect.poll(() => stripOpen(page)).toBe(true);
    await press(page, 'Back', { wait: 400 });
    await expect.poll(() => stripOpen(page)).toBe(false);
    await expect.poll(() => focusedInPlayer(page)).toBe(true);
    const u0 = await page.evaluate(() => location.pathname);
    await press(page, 'ChDown', { wait: 800 });
    await expect.poll(() => page.evaluate(() => location.pathname)).not.toBe(u0);
    const u1 = await page.evaluate(() => location.pathname);
    await press(page, 'aPause', { wait: 200 });
    await press(page, 'ChUp', { wait: 800 });
    await expect.poll(() => page.evaluate(() => location.pathname)).not.toBe(u1);
  });

  test('Left / Right with the bar hidden reveal it and take one step, as on a film; with the bar up, Left on the scrub bar goes back in the channel', async ({ page }) => {
    await open(page, '/play/ch-3-1?channel=1');
    await hideBar(page);
    const t = () => page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime);
    const t0 = await t();
    await press(page, 'Right', { wait: 450 });
    await expect.poll(() => barShown(page)).toBe(true);
    await expect.poll(() => focused(page)).toBe('scrubber');
    // one step of 10 s, at once where the picture is loaded (it used to land 0.6 s after the press)
    await expect.poll(async () => (await t()) - t0, { timeout: 3000 }).toBeGreaterThan(8);
    expect((await t()) - t0).toBeLessThan(16);
    await page.waitForTimeout(600); // as on a film: the press that revealed the bar has settled
    const t2 = await t();
    await press(page, 'Left', { wait: 300 });
    await expect.poll(async () => (await t()) < t2 - 3, { timeout: 8000 }).toBe(true);
    await expect.poll(() => focused(page)).toBe('scrubber');
  });
});
