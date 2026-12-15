// Round 10 (updated in round 11): trailer previews against the real BFF (MODE=live, fake Jellyfin + Seerr) with a stubbed
// YouTube IFrame API — the YOUTUBE FALLBACK path: every test here answers GET /api/preview/…/status with "not ready", so
// the client uses the IFrame (the server-direct clips are e2e/r11-preview.live.spec.ts).
//  1. reveal timing (round 11): YouTube starts 8 s in (start=8, past the studio logos) and is shown only after ≥ 1.5 s of
//     continuous PLAYING; BUFFERING / PAUSED hide it at once, and it comes back only after 1.5 s of continuous playing
//     again; the player box is cropped (scale 1.25: the title bar and logo fall outside);
//  2. sound (Settings → Preview sound, on by default): after a user activation, unMute + a setVolume ramp 0 → 60 over
//     ~400 ms after the reveal; the toggle ramps it out and is saved as the setting; without an activation (or when
//     YouTube stays muted) the preview stays muted and the toggle is there — one click enables sound;
//  3. expanded-tile previews: sound only after 2 s of focus on the card; muted (ramped out) when focus moves on.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

/** sign in through the API (no click or key on the page: the document has no user activation) */
async function signInQuiet(page: Page) {
  const r = await page.request.post('/api/login', { data: { profileId: (await (await page.request.get('/api/profiles')).json()).find((p: { name: string }) => p.name === 'Edison').id, pin: '1234' } });
  const j = await r.json();
  await page.addInitScript((x) => {
    localStorage.setItem('evsiu.cinema.live.session', JSON.stringify(x.session));
    localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify(x.profile));
  }, j);
  // headless Chromium reports navigator.userActivation.hasBeenActive = true on every page: the app's e2e hook says
  // "no activation yet" until the first real click / key
  await page.addInitScript(() => {
    const w = window as unknown as { __evsiuNoActivation?: boolean };
    w.__evsiuNoActivation = true;
    const clear = () => (w.__evsiuNoActivation = false);
    addEventListener('pointerdown', clear, true);
    addEventListener('keydown', clear, true);
  });
}

// a scriptable YouTube player: state changes are fired by the test, the clock (`t`) advances only while "playing"
const YT_STUB = `
window.__ytLog = [];
window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 }, Player: function (el, o) {
  var f = document.createElement('iframe'); f.src = 'about:blank'; f.setAttribute('data-stub', 'yt');
  el.parentNode.replaceChild(f, el);
  var self = { t: o.playerVars.start, d: 120, muted: true, stickyMute: !!window.__ytStickyMute, vol: 100, playing: false,
    getIframe: function () { return f; },
    mute: function () { self.muted = true; window.__ytLog.push('mute'); },
    unMute: function () { if (!self.stickyMute) self.muted = false; window.__ytLog.push('unMute'); },
    isMuted: function () { return self.muted; },
    setVolume: function (v) { self.vol = v; window.__ytLog.push('vol:' + v); },
    playVideo: function () {}, getCurrentTime: function () { return self.t; }, getDuration: function () { return self.d; }, destroy: function () { f.remove(); } };
  var tick = setInterval(function () { if (self.playing) self.t += 0.1; }, 100);
  window.__yt = { p: self, o: o, fire: function (s) { self.playing = s === 1; o.events.onStateChange({ data: s }); } };
  setTimeout(function () { o.events.onReady({ target: self }); }, 30);
  return self;
} };
if (window.onYouTubeIframeAPIReady) window.onYouTubeIframeAPIReady();`;

// Preview volume follows the player's by default ('match'; the player starts at 100 %); a custom level plays at the preview taper (level^1.5)
const MATCH = 100;
const gain = (v: number) => Math.round(Math.pow(v / 100, 1.5) * 100);

type W = { __yt?: { p: { t: number; muted: boolean; vol: number }; o: { playerVars: { start: number } }; fire: (s: number) => void }; __ytLog: string[] };

/** round 11: the server says its direct clip isn't ready → the YouTube fallback */
const notReady = (page: Page) => page.route(/\/api\/preview\/[^/]+\/[^/]+\/status/, (r) => r.fulfill({ json: { ready: false, kind: 'youtube', state: 'pending' } }));

async function stubYouTube(page: Page, opts: { stickyMute?: boolean } = {}) {
  await notReady(page);
  if (opts.stickyMute) await page.addInitScript(() => ((window as unknown as { __ytStickyMute: boolean }).__ytStickyMute = true));
  await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: YT_STUB }));
  await page.route(/\/api\/(title|trailer)\//, async (route) => {
    const res = await route.fetch();
    const j = await res.json();
    const yt = { kind: 'youtube', key: 'stubKey123' };
    if ('trailer' in j && !('id' in j)) return route.fulfill({ json: { trailer: yt } });
    return route.fulfill({ json: { ...j, trailer: yt, preview: undefined } });
  });
}
const yt = (page: Page) => page.evaluate(() => {
  const w = window as unknown as W;
  return w.__yt ? { t: w.__yt.p.t, muted: w.__yt.p.muted, vol: w.__yt.p.vol, start: w.__yt.o.playerVars.start, log: w.__ytLog } : null;
});
const fire = (page: Page, s: number) => page.evaluate((x) => (window as unknown as W).__yt!.fire(x), s);
const openTitle = async (page: Page) => {
  await page.goto('/title/movie/tmdb-movie-900001?glass=full');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect.poll(() => yt(page).then((x) => !!x), { timeout: 15_000 }).toBe(true); // ~6.6 s of server "pending" before the YouTube fallback
};

test('YouTube fallback: starts 8 s in, shows only after 1.5 s of PLAYING, hides at once on BUFFERING / PAUSED', async ({ page }) => {
  await stubYouTube(page);
  await signInQuiet(page);
  await openTitle(page);
  const pv = page.getByTestId('title-preview');
  expect((await yt(page))!.start).toBe(8);
  expect(await pv.locator('.tp-player').evaluate((e) => getComputedStyle(e).transform)).toBe('matrix(1.25, 0, 0, 1.25, 0, 0)');
  await fire(page, 1); // PLAYING at t = 8
  // right after PLAYING it is still hidden (YouTube's chrome would still be up); checked at once, not after a
  // wall-clock wait, so a loaded machine can't push the check past the 1.5 s reveal
  expect(await pv.getAttribute('data-phase')).toBe('loading');
  expect(await pv.evaluate((e) => getComputedStyle(e).opacity)).toBe('0');
  // ≥ 9.5 s: shown (polled every 250 ms), crossfade 350 ms
  await expect(pv).toHaveAttribute('data-phase', 'on', { timeout: 3000 });
  expect((await yt(page))!.t).toBeGreaterThanOrEqual(9.5);
  expect(await pv.evaluate((e) => getComputedStyle(e).transitionDuration)).toBe('0.35s');
  // BUFFERING → hidden at once
  await fire(page, 3);
  await expect(pv).toHaveAttribute('data-phase', 'hidden', { timeout: 400 });
  // playing again: not before 1.5 s of continuous playing
  const resumedAt = (await yt(page))!.t;
  await fire(page, 1);
  await page.waitForTimeout(700);
  await expect(pv).toHaveAttribute('data-phase', 'hidden');
  await expect(pv).toHaveAttribute('data-phase', 'on', { timeout: 3000 });
  expect((await yt(page))!.t).toBeGreaterThanOrEqual(resumedAt + 1.5);
  // PAUSED → hidden at once, too
  await fire(page, 2);
  await expect(pv).toHaveAttribute('data-phase', 'hidden', { timeout: 400 });
});

test('preview sound: after a user activation it is ramped in after the reveal; the toggle ramps it out and is saved', async ({ page }) => {
  await stubYouTube(page);
  await signIn(page);
  await openTitle(page);
  await page.keyboard.press('Shift'); // a user activation on this page (a remote press on a TV)
  await page.evaluate(() => ((window as unknown as W).__yt!.p.t = 9));
  await fire(page, 1);
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-phase', 'on', { timeout: 4000 });
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 2000 }).toBe(MATCH);
  const s = (await yt(page))!;
  expect(s.muted).toBe(false);
  // a ramp, not a jump: several setVolume steps between 0 and the level, after the unMute
  const vols = s.log.slice(s.log.indexOf('unMute')).filter((x) => x.startsWith('vol:')).map((x) => Number(x.slice(4)));
  expect(vols[0]).toBe(0);
  expect(vols.filter((v) => v > 0 && v < MATCH).length).toBeGreaterThanOrEqual(4);
  // the toggle: ramp out, then mute; saved as the setting
  await expect(page.getByTestId('title-sound')).toHaveAttribute('aria-label', 'Mute preview');
  await page.getByTestId('title-sound').click();
  await expect.poll(async () => (await yt(page))!.muted, { timeout: 2000 }).toBe(true);
  expect((await yt(page))!.vol).toBe(0);
  await expect(page.getByTestId('title-sound')).toHaveAttribute('aria-label', 'Unmute preview');
  await page.goto('/settings/appearance');
  await expect(page.getByText('Preview sound')).toBeVisible();
  const saved = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k) ?? '').find((v) => v.includes('"previewSound":'))); // the settings object, not the unsynced-keys list (["previewSound"]) that can sit before it
  expect(saved).toContain('"previewSound":false');
});

test('preview sound: no user activation → muted with the toggle visible; one click enables it', async ({ page }) => {
  await stubYouTube(page);
  await signInQuiet(page);
  await openTitle(page); // no activation yet
  await page.evaluate(() => ((window as unknown as W).__yt!.p.t = 9));
  await fire(page, 1);
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-phase', 'on', { timeout: 4000 });
  await page.waitForTimeout(800);
  expect((await yt(page))!.muted).toBe(true);
  expect((await yt(page))!.log).not.toContain('unMute');
  await expect(page.getByTestId('title-sound')).toHaveAttribute('aria-label', 'Unmute preview');
  await page.getByTestId('title-sound').click(); // the click is the activation
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 2000 }).toBe(MATCH);
  expect((await yt(page))!.muted).toBe(false);
});

test('preview sound: YouTube stays muted (refused) → falls back to muted, toggle offered', async ({ page }) => {
  await stubYouTube(page, { stickyMute: true });
  await signIn(page);
  await openTitle(page);
  await page.keyboard.press('Shift');
  await page.evaluate(() => ((window as unknown as W).__yt!.p.t = 9));
  await fire(page, 1);
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-phase', 'on', { timeout: 4000 });
  await expect(page.getByTestId('title-sound')).toHaveAttribute('aria-label', 'Unmute preview', { timeout: 2500 });
  const log = (await yt(page))!.log;
  expect(log.lastIndexOf('mute')).toBeGreaterThan(log.indexOf('unMute'));
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-phase', 'on'); // the picture carries on
});

test('expanded-tile preview: sound only after 2 s of focus on the card, ramped out when focus moves on', async ({ page }) => {
  await stubYouTube(page);
  await signIn(page);
  await page.goto('/?glass=full');
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  // down to a poster row (Up Next cards don't expand): a card has focus, and the page has an activation
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    if (await page.locator('[data-focused="true"][data-testid^="card-"], [data-focused="true"][data-testid^="top10-"]').count()) break;
  }
  await expect(page.getByTestId('tile-preview')).toBeVisible({ timeout: 6000 });
  await expect.poll(() => yt(page).then((x) => !!x), { timeout: 15_000 }).toBe(true); // ~6.6 s of server "pending" before the YouTube fallback
  await page.evaluate(() => ((window as unknown as W).__yt!.p.t = 9));
  await fire(page, 1);
  await expect(page.getByTestId('tile-trailer')).toHaveAttribute('data-phase', 'on', { timeout: 4000 });
  // focus has been on the card over 2 s by now (1.2 s dwell + the 1.5 s hidden lead-in): sound on
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 2000 }).toBe(MATCH);
  expect((await yt(page))!.muted).toBe(false);
  await page.keyboard.press('ArrowRight'); // focus moves on: the panel goes, the sound ramps out
  await expect.poll(async () => { const s = await yt(page); return !s || s.muted || s.vol === 0; }, { timeout: 1500 }).toBe(true);
});

test('preview volume slider: hover expands it next to the sound toggle; the value drives setVolume and persists', async ({ page }) => {
  await stubYouTube(page);
  await signIn(page);
  await openTitle(page);
  await page.keyboard.press('Shift');
  await page.evaluate(() => ((window as unknown as W).__yt!.p.t = 9));
  await fire(page, 1);
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 4000 }).toBe(MATCH); // default Preview volume: the player's
  const vol = page.getByTestId('title-volume');
  await vol.hover();
  const slider = page.getByTestId('title-volume-slider');
  await expect.poll(() => slider.evaluate((e) => e.getBoundingClientRect().width), { timeout: 2000 }).toBeGreaterThan(100);
  await page.waitForTimeout(350); // the expand transition (220 ms) has settled
  const box = (await slider.locator('.vol-track').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height / 2);
  await expect(slider).toHaveAttribute('aria-valuenow', '40');
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 2000 }).toBe(gain(40));
  // ← / → while focused
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuenow', '45');
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 2000 }).toBe(gain(45));
  // persists as Settings → Preview volume: after a reload the next reveal ramps to 45
  await page.reload();
  await expect.poll(() => yt(page).then((x) => !!x), { timeout: 15_000 }).toBe(true); // ~6.6 s of server "pending" before the YouTube fallback
  await page.keyboard.press('Shift');
  await page.evaluate(() => ((window as unknown as W).__yt!.p.t = 9));
  await fire(page, 1);
  await expect.poll(async () => (await yt(page))!.vol, { timeout: 4000 }).toBe(gain(45));
});

// ---- previews whose trailer comes only from GET /api/trailer on dwell (no `trailer` field on the summary / detail)
const YT_AUTOPLAY = YT_STUB.replace("setTimeout(function () { o.events.onReady({ target: self }); }, 30);", "setTimeout(function () { o.events.onReady({ target: self }); setTimeout(function () { window.__yt.fire(1); }, 50); }, 30);");
async function trailerOnlyFromApi(page: Page) {
  await notReady(page);
  await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: YT_AUTOPLAY }));
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => k !== 'trailer' && k !== 'preview').map(([k, x]) => [k, strip(x)]));
    return v;
  };
  const asked: string[] = [];
  await page.route(/\/api\/(home|title)(\/|$|\?)/, async (route) => {
    const res = await route.fetch();
    return route.fulfill({ response: res, json: strip(await res.json()) });
  });
  await page.route(/\/api\/trailer\//, (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { trailer: { kind: 'youtube', key: 'apiOnlyKey' } } });
  });
  return asked;
}

test('hero preview: the trailer only from /api/trailer → the preview still appears', async ({ page }) => {
  const asked = await trailerOnlyFromApi(page);
  await signIn(page);
  await page.goto('/?glass=full');
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('hero-preview')).toHaveAttribute('data-phase', 'on', { timeout: 15_000 });
  expect(asked.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as W).__yt!.o as unknown as { videoId: string }).then((o) => o.videoId)).toBe('apiOnlyKey');
});

test('title page + expanded tile: trailer only from /api/trailer → both previews appear', async ({ page }) => {
  const asked = await trailerOnlyFromApi(page);
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001?glass=full');
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-phase', 'on', { timeout: 15_000 });
  expect(asked.some((p) => p.includes('tmdb-movie-900001'))).toBe(true);
  await page.goto('/?glass=full');
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    if (await page.locator('[data-focused="true"][data-testid^="card-"], [data-focused="true"][data-testid^="top10-"]').count()) break;
  }
  await expect(page.getByTestId('tile-trailer')).toHaveAttribute('data-phase', 'on', { timeout: 15_000 });
});
