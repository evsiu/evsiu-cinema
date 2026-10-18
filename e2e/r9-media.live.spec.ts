// Round 9 against the real BFF (MODE=live, fake Jellyfin + Seerr):
//  1. images under a flaky proxy (30 % fail, the rest 300–1500 ms late): every image ends up real or procedural
//     within 8 s — no blank or stuck tiles (retry once, then fallback art);
//  2. seamless YouTube previews with a stubbed IFrame API: the iframe stays invisible until PLAYING (and a frame has
//     advanced), fades out on PAUSED / ENDED, and can't receive focus or pointer events.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-dots').waitFor();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const settled = (page: Page) =>
  page.evaluate(() => {
    const imgs = [...document.querySelectorAll('#main img.art')] as HTMLImageElement[];
    const stuck = imgs.filter((i) => {
      const r = i.getBoundingClientRect();
      if (r.width < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false; // off screen
      return i.classList.contains('art-loading') || !i.src || !i.complete || !i.naturalWidth;
    });
    return { total: imgs.length, stuck: stuck.length, fallback: imgs.filter((i) => i.src.startsWith('data:image/svg')).length };
  });

test('flaky image proxy: every visible image is real or procedural within 8 s, none blank', async ({ page }) => {
  let n = 0;
  await page.route(/\/api\/img\?/, async (route) => {
    n++;
    if (Math.random() < 0.3) return route.fulfill({ status: 502, headers: { 'x-evsiu-fallback': '1' }, body: '' });
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 1200));
    return route.continue();
  });
  await signIn(page);
  await page.waitForTimeout(8000);
  const home = await settled(page);
  expect(home.total).toBeGreaterThan(5);
  expect(home.stuck).toBe(0);
  await page.goto('/title/show/tmdb-tv-900101').catch(() => {});
  if (!(await page.getByTestId('title-page').count())) await page.goto('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(8000);
  const title = await settled(page);
  expect(title.stuck).toBe(0);
  expect(n).toBeGreaterThan(0);
});

const YT_STUB = `
window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 }, Player: function (el, o) {
  var f = document.createElement('iframe'); f.src = 'about:blank'; f.setAttribute('data-stub', 'yt');
  el.parentNode.replaceChild(f, el);
  var self = { t: 9, d: 120, getIframe: function () { return f; }, mute: function () { window.__ytMuted = true; }, unMute: function () { window.__ytMuted = false; },
    playVideo: function () {}, getCurrentTime: function () { return self.t; }, getDuration: function () { return self.d; }, destroy: function () { f.remove(); } };
  window.__yt = { p: self, o: o, fire: function (s) { o.events.onStateChange({ data: s }); } };
  setTimeout(function () { o.events.onReady({ target: self }); }, 30);
  return self;
} };
if (window.onYouTubeIframeAPIReady) window.onYouTubeIframeAPIReady();`;

test('YouTube preview: invisible until PLAYING, fades out on PAUSED, never focusable or clickable', async ({ page }) => {
  await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: YT_STUB }));
  // round 11: the server's direct clip isn't ready → the YouTube fallback
  await page.route(/\/api\/preview\/[^/]+\/[^/]+\/status/, (r) => r.fulfill({ json: { ready: false, kind: 'youtube', state: 'pending' } }));
  // the title (and the trailer lookup) answer with a YouTube trailer and no NAS trailer
  await page.route(/\/api\/(title|trailer)\//, async (route) => {
    const res = await route.fetch();
    const j = await res.json();
    const yt = { kind: 'youtube', key: 'stubKey123' };
    if ('trailer' in j && !('id' in j)) return route.fulfill({ json: { trailer: yt } });
    return route.fulfill({ json: { ...j, trailer: yt, preview: undefined } });
  });
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001?glass=full'); // YouTube previews: full glass (lite TVs: NAS trailers only)
  await expect(page.getByTestId('title-page')).toBeVisible();
  // the dwell (1 s) creates the player; nothing shows yet
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __yt?: unknown }).__yt), { timeout: 8000 }).toBe(true);
  const pv = page.getByTestId('title-preview');
  await expect(pv).toHaveAttribute('data-phase', 'loading');
  expect(await pv.evaluate((e) => getComputedStyle(e).opacity)).toBe('0');
  // the iframe: not focusable, no pointer events, inside an inert wrapper
  const f = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="title-preview"] iframe') as HTMLIFrameElement;
    el.focus();
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { tab: el.getAttribute('tabindex'), pe: getComputedStyle(el).pointerEvents, inert: !!el.closest('[inert]'), focused: document.activeElement === el, hitIsFrame: hit === el };
  });
  expect(f).toEqual({ tab: '-1', pe: 'none', inert: true, focused: false, hitIsFrame: false });
  // PLAYING + frames advancing → crossfade in
  await page.evaluate(() => {
    const y = (window as unknown as { __yt: { p: { t: number }; fire: (s: number) => void } }).__yt;
    y.fire(1);
    setInterval(() => (y.p.t += 0.1), 100);
  });
  await expect(pv).toHaveAttribute('data-phase', 'on');
  await expect.poll(() => pv.evaluate((e) => getComputedStyle(e).opacity), { timeout: 3000 }).toBe('1');
  // round 10: Preview sound is on by default and the page has an activation → unmuted after the reveal (ramped in)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ytMuted?: boolean }).__ytMuted), { timeout: 2000 }).toBe(false);
  // (a pause within 1.5 s of unmuting reads as the browser refusing sound — the preview then plays on muted)
  await page.waitForTimeout(1700);
  // PAUSED → hidden at once (round 10: YouTube's play/pause chrome reappears after a stall; it comes back only after
  // 1.5 s of continuous playing — round 11 — or is given up)
  await page.evaluate(() => (window as unknown as { __yt: { fire: (s: number) => void } }).__yt.fire(2));
  await expect(pv).toHaveAttribute('data-phase', 'hidden', { timeout: 500 });
  await expect.poll(() => pv.evaluate((e) => getComputedStyle(e).opacity), { timeout: 1000 }).toBe('0');
});
