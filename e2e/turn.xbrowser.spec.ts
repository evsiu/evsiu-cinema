// Turning the phone while a film plays (30 Dec 2026, an iPhone away from home: "it weirdly pauses and brings the loading bubbles"). The film
// goes on through a turn, and a film that runs dry for a moment keeps its last picture instead of going back to the loading screen, without
// asking a slow line for a big backdrop. The page is the real one against the real server code (tests/live-fake); the film is made here.
import { expect, test, type Page } from '@playwright/test';
import { hasFfmpeg, realFilm, VOICES, type RealFilm } from '../tests/helpers/realfilm';

const LIVE = `http://127.0.0.1:${process.env.E2E_LIVE_PORT ?? 4321}`;
test.skip(!hasFfmpeg, 'needs ffmpeg');
let film: RealFilm | undefined;
let made: boolean | undefined;
test.afterAll(() => film?.close());

const UP = { width: 393, height: 852 };
const SIDE = { width: 852, height: 393 };


/** a film that plays; `net.hold(piece)` = that piece of it is not there yet */
async function play(page: Page, net: { hold?: (piece: number) => boolean } = {}) {
  await page.setViewportSize(UP);
  // what the player tells the server, read in the page itself: Chromium 85 hands Playwright these requests without their text
  await page.addInitScript(() => {
    const said: string[] = ((window as unknown as { __said: string[] }).__said = []);
    const real = window.fetch;
    window.fetch = function (this: unknown, ...a: Parameters<typeof fetch>) {
      if (String(a[0] instanceof Request ? a[0].url : a[0]).includes('/api/playback/report')) said.push((JSON.parse(String(a[1]?.body)) as { event: string }).event);
      return real.apply(window, a);
    };
  });
  await page.goto(`${LIVE}/profiles`);
  const h264 = await page.evaluate(() => { const M = window.MediaSource ?? (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource; return !M || (M.isTypeSupported('video/mp4;codecs="avc1.42C01E"') && M.isTypeSupported('audio/mp4;codecs="mp4a.40.2"')); });
  if (!film || made !== h264) film = realFilm((made = h264));
  await page.route('**/api/playback/report', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await page.route('**/api/stream/realfilm/**', async (r) => {
    const path = new URL(r.request().url()).pathname.replace('/api/stream/realfilm/', '');
    const n = Number(/^(\d+)\.mp4$/.exec(path)?.[1] ?? NaN);
    while (Number.isFinite(n) && net.hold?.(n) && !page.isClosed()) await new Promise((res) => setTimeout(res, 25));
    const a = await film!.answer(path);
    await (a ? r.fulfill({ status: 200, contentType: a.type, body: a.body }) : r.fulfill({ status: 404 })).catch(() => {});
  });
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    const res = await r.fetch({ postData: r.request().postData() ?? '{"startSec":0}' });
    return r.fulfill({ response: res, json: {
      ...((await res.json()) as Record<string, unknown>), url: '/api/stream/realfilm/master.m3u8', protocol: 'hls', startSec: 0, durationSec: 60, segments: [], chapters: [], next: undefined, trickplay: undefined,
      warm: undefined, audioIndex: 2, audioChoice: undefined, audioTracks: VOICES.map(({ hz: _, ...v }) => v), subtitleTracks: [],
    } });
  });
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
  const go = (path: string) => page.evaluate((p) => { history.pushState({}, '', p); window.dispatchEvent(new PopStateEvent('popstate')); }, path);
  await go('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await go('/play/tmdb-movie-900001?restart=1');
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(0.5);
  await expect(page.getByTestId('vp-loading')).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as { __turn: string[]; __video: HTMLVideoElement };
    const v = (w.__video = document.querySelector<HTMLVideoElement>('.vp video')!);
    const log: string[] = (w.__turn = []);
    for (const n of ['pause', 'waiting', 'emptied', 'loadstart', 'seeking']) v.addEventListener(n, () => log.push(n));
    new MutationObserver(() => {
      for (const [sel, name] of [['.vp-loading', 'bubbles'], ['.vp-stage-bg', 'backdrop']]) {
        const on = !!document.querySelector(sel);
        if (on !== (log.filter((x) => x.startsWith(name)).at(-1) === `${name} on`)) log.push(`${name} ${on ? 'on' : 'off'}`);
      }
    }).observe(document.querySelector('.player-page')!, { childList: true, subtree: true });
  });
}
const stops = (page: Page) => page.evaluate(() => (window as unknown as { __said: string[] }).__said.filter((e) => e === 'stop').length);
const time = (page: Page) => page.evaluate(() => document.querySelector<HTMLVideoElement>('.vp video')?.currentTime ?? 0);
const log = (page: Page) => page.evaluate(() => (window as unknown as { __turn: string[] }).__turn);
const same = (page: Page) => page.evaluate(() => (window as unknown as { __video: HTMLVideoElement }).__video === document.querySelector('.vp video'));
async function turn(page: Page, to: typeof UP) {
  await page.setViewportSize(to);
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
}

test('turning the phone again and again: the film goes on, no pause, no loader', async ({ page }) => {
  await play(page);
  const pictures: string[] = [];
  page.on('request', (r) => r.url().includes('/api/img') && pictures.push(r.url()));
  const from = await time(page);
  const at = Date.now();
  for (let i = 0; i < 6; i++) {
    await turn(page, i % 2 ? UP : SIDE);
    await page.waitForTimeout(700);
  }
  const wall = (Date.now() - at) / 1000;
  expect(await log(page)).toEqual([]);
  expect(await same(page)).toBe(true);
  expect((await time(page)) - from).toBeGreaterThan(wall - 1);
  expect(pictures).toEqual([]);
});

test('the film runs dry for a moment as the phone is turned: its picture stays, no loader', async ({ page }) => {
  let held = true;
  await play(page, { hold: (n) => held && n >= 2 });
  await expect.poll(() => log(page), { timeout: 20_000, intervals: [20] }).toContain('waiting');
  await turn(page, SIDE);
  held = false;
  const at = await time(page);
  await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(at + 1);
  expect((await log(page)).filter((x) => /^(bubbles|backdrop|pause|emptied)/.test(x))).toEqual([]);
});

test('the film waits longer: the bubbles come over its last picture, and no picture is downloaded meanwhile', async ({ page }) => {
  let held = true;
  await play(page, { hold: (n) => held && n >= 2 });
  const pictures: string[] = [];
  page.on('request', (r) => r.url().includes('/api/img') && pictures.push(r.url()));
  await expect(page.getByTestId('vp-loading')).toHaveClass(/over-frame/, { timeout: 20_000 });
  for (const to of [SIDE, UP, SIDE]) {
    await turn(page, to);
    await page.waitForTimeout(300);
  }
  await expect(page.locator('.vp-stage-bg')).toHaveCount(0);
  held = false;
  const at = await time(page);
  await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(at + 1);
  await expect(page.getByTestId('vp-loading')).toHaveCount(0);
  expect(await same(page)).toBe(true);
  expect((await log(page)).filter((x) => /^(backdrop|pause|emptied)/.test(x))).toEqual([]);
  expect(pictures).toEqual([]);
});

test('leaving the film with the arrow: it plays on in the corner (a TV closes it), and the server is told it ended only when it has', async ({ page }) => {
  await play(page);
  await page.locator('.vp-back').dispatchEvent('click');
  // a TV has no corner player: leaving closes the film, and the server hears it at once
  if (await page.evaluate(() => document.documentElement.classList.contains('layout-tv'))) {
    await expect(page.locator('.vp')).toHaveCount(0);
    return expect.poll(() => stops(page)).toBe(1);
  }
  await expect(page.getByTestId('mini-player')).toBeVisible();
  const at = await time(page);
  await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(at + 1.5);
  expect(await stops(page)).toBe(0);
  await page.getByTestId('mini-close').click();
  await expect.poll(() => stops(page)).toBe(1);
});
