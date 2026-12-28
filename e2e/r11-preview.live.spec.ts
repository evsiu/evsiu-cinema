// Round 11: server-direct trailer previews against the real BFF (MODE=live, fake Jellyfin + Seerr) with a fake yt-dlp
// whose "googlevideo" URLs serve the test reel — so every preview below is the real path: GET /api/preview/…/status →
// GET /api/preview/… → ffmpeg copy-mux → a native <video>. Timings asserted (and logged):
//   • web hover: no panel before 400 ms; the clip on screen ≲ 1.5 s after the pointer came to rest;
//   • keyboard / D-pad focus: the panel at 1.2 s of settled focus (pre-buffered from 600 ms), the clip right after;
//   • hero: on its own ~1.8 s after it shows; leaves when focus takes the page down, and comes back when focus returns;
//   • title page: opened from a playing preview, it continues from the same moment (Netflix);
//   • YouTube fallback (the server says "not ready"): cropped 1.25, starts 8 s in, shown after ≥ 1.5 s of PLAYING, and
//     the status ask itself started the server's resolution.
import { expect, test, type Page } from '@playwright/test';
import { press } from './support/dpad';

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the server has resolved (URL resolution only) what Home warmed */
async function serverReady(page: Page) {
  await expect.poll(async () => ((await (await page.request.get('/__fake/previews')).json()) as { resolver: { cached: number } }).resolver.cached, { timeout: 15_000 }).toBeGreaterThan(0);
}
const phaseOn = (page: Page, id: string) => page.getByTestId(id).and(page.locator('[data-phase="on"]'));
/**
 * In-page clock (Playwright round-trips are slow on a 2-CPU box): the last pointer move / key press, when the tile
 * panel first appeared and when its trailer first showed (data-phase="on"), all in page time.
 */
async function installClock(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __clk: { restAt: number; panelAt: number; onAt: number } };
    w.__clk = { restAt: 0, panelAt: 0, onAt: 0 };
    const rest = () => ((w.__clk.restAt = performance.now()), (w.__clk.panelAt = 0), (w.__clk.onAt = 0));
    addEventListener('pointermove', rest, true);
    addEventListener('keydown', rest, true);
    new MutationObserver(() => {
      const now = performance.now();
      if (!w.__clk.panelAt && document.querySelector('[data-testid="tile-preview"]')) w.__clk.panelAt = now;
      if (!w.__clk.onAt && document.querySelector('[data-testid="tile-trailer"][data-phase="on"]')) w.__clk.onAt = now;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-phase', 'data-testid'] });
  });
}
const clock = (page: Page) => page.evaluate(() => {
  const c = (window as unknown as { __clk: { restAt: number; panelAt: number; onAt: number } }).__clk;
  return { panel: c.panelAt ? Math.round(c.panelAt - c.restAt) : -1, on: c.onAt ? Math.round(c.onAt - c.restAt) : -1 };
});

/** the first movie on a poster / Top 10 row (movies have the fake's YouTube trailer; the fake's shows mostly none) */
async function firstMovie(page: Page): Promise<{ label: string; idx: number; row: string }> {
  const home = await page.evaluate(async () => {
    const sid = JSON.parse(localStorage.getItem('evsiu.cinema.live.session') ?? '""');
    return (await fetch('/api/home', { headers: { 'x-evsiu-session': sid } })).json();
  });
  type R = { id: string; layout: string; items: { title: { kind: string; title: string; year?: number } }[] };
  // (Up Next and Recently played are progress cards: they never expand into a preview panel)
  const row = (home.rows as R[]).find((r) => r.id !== 'upnext' && r.id !== 'recent' && (r.layout === 'top10' || r.layout === 'poster') && r.items.some((i) => i.title.kind === 'movie'))!;
  const idx = row.items.findIndex((i) => i.title.kind === 'movie');
  const t = row.items[idx].title;
  return { label: row.layout === 'top10' ? `Number ${idx + 1}: ${t.title}` : `${t.title}${t.year ? `, ${t.year}` : ''}`, idx, row: row.id };
}

test.beforeEach(async ({ page }) => {
  await page.request.post('/__fake/previews/reset');
});

test('web hover: 400 ms stationary hover → panel; the server-direct clip is on screen within ~1.5 s', async ({ page }) => {
  await signIn(page);
  await page.goto('/?glass=full');
  await serverReady(page);
  const m = await firstMovie(page);
  const card = page.locator(`[aria-label="${m.label}"]`).first();
  await page.waitForTimeout(1500); // Home has settled (lazy rows; a card moving under the pointer cancels a hover)
  // a row far down Home draws its cards only once it comes near the screen: bring the row there first
  await page.locator(`[data-row-id="${m.row}"]`).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await card.evaluate((e) => e.scrollIntoView({ block: 'center' })); // mid-screen, clear of the top bar
  await page.waitForTimeout(800);
  const box = (await card.boundingBox())!;
  await installClock(page);
  await page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2 - 20);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await expect(page.getByTestId('tile-preview')).toBeVisible({ timeout: 2000 });
  await expect(phaseOn(page, 'tile-trailer')).toHaveCount(1, { timeout: 3000 });
  const { panel: panelMs, on: onMs } = await clock(page);
  const pv = page.getByTestId('tile-trailer');
  await expect(pv).toHaveAttribute('data-kind', 'direct');
  // a native <video> on the server clip: muted, inline, no controls, no iframe anywhere
  const v = await pv.locator('video').evaluate((e) => {
    const el = e as HTMLVideoElement;
    return { src: el.currentSrc, muted: el.muted, inline: el.playsInline, controls: el.controls, playing: !el.paused && el.currentTime > 0, frames: document.querySelectorAll('[data-testid="tile-trailer"] iframe').length };
  });
  expect(v).toMatchObject({ muted: true, inline: true, controls: false, playing: true, frames: 0 });
  expect(v.src).toMatch(/\/api\/preview\/movie\/[^?]+\?t=/);
  const ttff = Number(await pv.getAttribute('data-ttff'));
  console.log(`[r11] hover: panel ${panelMs} ms, clip on screen ${onMs} ms after the pointer rested (player ttff ${ttff} ms)`);
  expect(panelMs).toBeGreaterThanOrEqual(390); // not before 400 ms of stationary hover
  expect(panelMs).toBeLessThan(700);
  expect(onMs).toBeLessThan(1500);
  // the crossfade: 350 ms
  expect(await pv.evaluate((e) => getComputedStyle(e).transitionDuration)).toBe('0.35s');
  // the pointer resting on the card keeps the panel (nothing in the panel takes the pointer from the card)
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('tile-preview')).toBeVisible();
  await expect(phaseOn(page, 'tile-trailer')).toHaveCount(1);
  // pointer leaves: gone
  await page.mouse.move(5, 5);
  await expect(page.getByTestId('tile-preview')).toHaveCount(0, { timeout: 2000 });
});

test('keyboard / D-pad focus: the panel after 1.2 s of settled focus (pre-buffered at 600 ms), then the clip', async ({ page }) => {
  await signIn(page);
  await page.goto('/?glass=full');
  await serverReady(page);
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  const movie = await firstMovie(page);
  await installClock(page);
  let t0 = 0;
  const statusAsk = page.waitForRequest((r) => /\/api\/preview\/movie\/[^/]+\/status\?prebuffer=1/.test(r.url()), { timeout: 12000 });
  statusAsk.catch(() => undefined);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('ArrowDown');
    t0 = Date.now();
    await page.waitForTimeout(150);
    if (await page.locator(`[data-row-id="${movie.row}"] [data-focused="true"]`).count()) break;
  }
  // to the tile by what is focused, not by a press count: Down lands on the tile nearest the one above (the row above can be
  // longer or shorter), and the D-pad governor can drop a press on a busy runner
  const target = page.locator(`[aria-label="${movie.label}"][data-focused="true"]`);
  for (let i = 0; i < movie.idx + 12 && !(await target.count()); i++) {
    const dir = await page.evaluate((label) => {
      const at = document.querySelector('[data-focused="true"]')?.getBoundingClientRect().x ?? 0;
      const want = document.querySelector(`[aria-label="${label}"]`)?.getBoundingClientRect().x ?? 0;
      return want < at ? 'ArrowLeft' : 'ArrowRight';
    }, movie.label);
    await page.keyboard.press(dir);
    t0 = Date.now();
    await page.waitForTimeout(150);
  }
  await expect(target).toHaveCount(1);
  await page.waitForTimeout(Math.max(0, 900 - (Date.now() - t0)));
  await expect(page.getByTestId('tile-preview')).toHaveCount(0); // not at 0.9 s
  await statusAsk.catch(() => undefined); // the decision (and the server pre-buffer) before the panel — skipped when the status is already cached
  await expect(page.getByTestId('tile-preview')).toBeVisible({ timeout: 2000 });
  await expect(phaseOn(page, 'tile-trailer')).toHaveCount(1, { timeout: 3000 });
  const { panel: panelMs, on: onMs } = await clock(page);
  console.log(`[r11] focus: panel ${panelMs} ms, clip on screen ${onMs} ms after the last key press`);
  expect(panelMs).toBeGreaterThanOrEqual(1190); // 1.2 s of settled focus
  expect(panelMs).toBeLessThan(1700);
  expect(onMs).toBeLessThan(2300);
  await expect(page.getByTestId('tile-trailer')).toHaveAttribute('data-kind', 'direct');
});

test('hero: starts on its own ~1.8 s after it shows; leaves with focus, comes back when focus returns', async ({ page }) => {
  await signIn(page);
  await serverReady(page);
  await page.goto('/?glass=full');
  await expect(page.getByTestId('hero')).toBeVisible();
  const t0 = Date.now();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId('hero-preview')).toHaveCount(0); // not at 1.2 s
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1, { timeout: 4000 });
  const onMs = Date.now() - t0;
  console.log(`[r11] hero: on screen ${onMs} ms after the hero showed`);
  expect(onMs).toBeGreaterThanOrEqual(1700);
  expect(onMs).toBeLessThan(3500);
  await expect(page.getByTestId('hero-preview')).toHaveAttribute('data-kind', 'direct');
  // focus goes down into the rows and the page moves: the preview leaves (it plays on while the page is at its top: hero-under.spec.ts)
  for (let i = 0; i < 5 && (await page.evaluate(() => window.scrollY)) <= 8; i++) {
    await press(page, 'ArrowDown');
    await page.waitForTimeout(500);
  }
  await expect(page.getByTestId('hero-preview')).toHaveCount(0, { timeout: 2000 });
  // and comes back (a fresh run — round 10 played once and never returned)
  for (let i = 0; i < 5 && !(await page.locator('.hero [data-focused="true"]').count()); i++) {
    await press(page, 'ArrowUp');
    await page.waitForTimeout(500);
  }
  const t1 = Date.now();
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1, { timeout: 4000 });
  console.log(`[r11] hero: back on screen ${Date.now() - t1} ms after focus returned`);
  // returning to Home from another page: it starts again too
  await page.goto('/search');
  await page.goBack();
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1, { timeout: 5000 });
});

test('hero: moving around the top bar keeps the preview playing; a new title always gets its own preview', async ({ page }) => {
  await signIn(page);
  await serverReady(page);
  await page.goto('/?glass=full');
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1, { timeout: 6000 });
  await press(page, 'ArrowUp'); // focus → the tab bar: the hero is still on screen
  await expect(page.locator('[data-testid="tabbar"] [data-focused="true"]')).toHaveCount(1);
  await press(page, 'ArrowRight');
  await press(page, 'ArrowRight');
  await page.waitForTimeout(1500);
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1);
  await press(page, 'ArrowLeft');
  await press(page, 'ArrowLeft');
  await press(page, 'ArrowDown'); // back to Play: still the same running preview
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1);
  // Right on More info moves to the next title: the old preview ends and the new title's starts on its own
  await press(page, 'ArrowRight');
  await press(page, 'ArrowRight');
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1, { timeout: 8000 });
});

test('title page opened from a playing hero preview continues from the same moment', async ({ page }) => {
  await signIn(page);
  await serverReady(page);
  await page.goto('/?glass=full');
  await expect(phaseOn(page, 'hero-preview')).toHaveCount(1, { timeout: 5000 });
  const heroVideo = page.getByTestId('hero-preview').locator('video');
  await expect.poll(() => heroVideo.evaluate((v) => (v as HTMLVideoElement).currentTime), { timeout: 5000 }).toBeGreaterThan(3);
  const at = await heroVideo.evaluate((v) => (v as HTMLVideoElement).currentTime);
  await page.getByTestId('hero-info').click(); // More info → the title page
  await expect(page.getByTestId('title-page')).toBeVisible();
  const t0 = Date.now();
  await expect(phaseOn(page, 'title-preview')).toHaveCount(1, { timeout: 3000 });
  const onMs = Date.now() - t0;
  const now = await page.getByTestId('title-preview').locator('video').evaluate((v) => (v as HTMLVideoElement).currentTime);
  console.log(`[r11] title page: on screen ${onMs} ms after opening; hero was at ${at.toFixed(2)} s, title page continues at ${now.toFixed(2)} s`);
  expect(onMs).toBeLessThan(1500);
  expect(now).toBeGreaterThan(at - 0.5);
  expect(now).toBeLessThan(at + 3);
});

test('title page without a handoff: the preview after ~1 s', async ({ page }) => {
  await signIn(page);
  await serverReady(page);
  await page.goto('/title/movie/tmdb-movie-900001?glass=full');
  await expect(page.getByTestId('title-page')).toBeVisible();
  const t0 = Date.now();
  await expect(phaseOn(page, 'title-preview')).toHaveCount(1, { timeout: 4000 });
  const onMs = Date.now() - t0;
  console.log(`[r11] title page: on screen ${onMs} ms after the page showed`);
  expect(onMs).toBeGreaterThanOrEqual(900);
  expect(onMs).toBeLessThan(2500);
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-kind', 'direct');
});

// a YouTube stub that plays as soon as it is ready; the clock advances while PLAYING
const YT_STUB = `
window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 }, Player: function (el, o) {
  var f = document.createElement('iframe'); f.src = 'about:blank'; el.parentNode.replaceChild(f, el);
  var self = { t: o.playerVars.start, d: 120, playing: false, getIframe: function () { return f; }, mute: function () {}, unMute: function () {}, isMuted: function () { return true; }, setVolume: function () {},
    playVideo: function () {}, getCurrentTime: function () { return self.t; }, getDuration: function () { return self.d; }, destroy: function () { f.remove(); } };
  setInterval(function () { if (self.playing) self.t += 0.1; }, 100);
  window.__yt = { p: self, o: o, playingAt: 0 };
  setTimeout(function () { o.events.onReady({ target: self }); setTimeout(function () { self.playing = true; window.__yt.playingAt = Date.now(); o.events.onStateChange({ data: 1 }); }, 50); }, 30);
  return self;
} };
if (window.onYouTubeIframeAPIReady) window.onYouTubeIframeAPIReady();`;

test('YouTube fallback when the server is not ready: cropped 1.25, 8 s in, shown after 1.5 s of PLAYING; the ask starts the resolution', async ({ page }) => {
  await page.request.post('/__fake/previews/reset?delayMs=4000'); // the server resolution takes a while
  // the app now asks the server for its own clip a few times (3 × 2.2 s) before the YouTube fallback, and the server holds a status ask while
  // it resolves; so the page sees "pending" at once while each ask still reaches the server (which starts the resolution)
  await page.route(/\/api\/preview\/[^/]+\/[^/]+\/status/, async (r) => {
    void r.fetch().catch(() => undefined);
    await r.fulfill({ json: { ready: false, kind: 'youtube', state: 'pending' } });
  });
  await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: YT_STUB }));
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001?glass=full');
  const pv = page.getByTestId('title-preview');
  await expect(pv).toHaveAttribute('data-kind', 'youtube', { timeout: 12_000 });
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __yt?: unknown }).__yt), { timeout: 5000 }).toBe(true);
  const o = await page.evaluate(() => (window as unknown as { __yt: { o: { videoId: string; playerVars: { start: number; controls: number } } } }).__yt.o);
  expect(o.videoId).toBe('Official001');
  expect(o.playerVars).toMatchObject({ start: 8, controls: 0 });
  expect(await pv.locator('.tp-player').evaluate((e) => getComputedStyle(e).transform)).toBe('matrix(1.25, 0, 0, 1.25, 0, 0)');
  expect(await pv.locator('iframe').evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');
  await expect(pv).toHaveAttribute('data-phase', 'on', { timeout: 4000 });
  const lead = await page.evaluate(() => Date.now() - (window as unknown as { __yt: { playingAt: number } }).__yt.playingAt);
  console.log(`[r11] YouTube fallback: shown ${lead} ms after PLAYING`);
  expect(lead).toBeGreaterThanOrEqual(1400);
  // the status ask started the server's resolution: next time it is direct
  await expect.poll(async () => ((await (await page.request.get('/__fake/previews')).json()) as { resolver: { cached: number } }).resolver.cached, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.request.post('/__fake/previews/reset'); // (delay back to 0 for the next run)
  await serverReady(page).catch(() => undefined);
});

test('give-up is silent: a clip that never delivers a frame leaves the artwork after ~2.5 s (console.debug says why)', async ({ page }) => {
  const logs: string[] = [];
  page.on('console', (m) => m.type() === 'debug' && logs.push(m.text()));
  await signIn(page);
  await serverReady(page);
  // the clip request hangs (the server is stuck): nothing ever plays
  await page.route(/\/api\/preview\/movie\/[^/]+\?t=/, async (r) => {
    await new Promise((res) => setTimeout(res, 8000));
    await r.fulfill({ status: 404, body: '' }).catch(() => undefined);
  });
  await page.goto('/title/movie/tmdb-movie-900001?glass=full');
  await expect(page.getByTestId('title-preview')).toHaveAttribute('data-phase', 'loading', { timeout: 4000 });
  const t0 = Date.now();
  await expect(page.getByTestId('title-preview')).toHaveCount(0, { timeout: 9000 });
  const ms = Date.now() - t0;
  console.log(`[r11] give-up: the preview left ${ms} ms after its player was created (2.5 s budget + fade)`);
  expect(ms).toBeLessThan(8000); // two tries (the quiet retry) of 2.5 s + fade
  expect(logs.some((l) => /\[preview\] gave up/.test(l))).toBe(true);
  await expect(page.locator('.title-backdrop img').first()).toBeVisible();
  // and the page is fine: no error UI
  await expect(page.getByTestId('title-play')).toBeVisible();
});
