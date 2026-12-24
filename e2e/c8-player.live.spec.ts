// Round 8 (8C) · the player against the real BFF (MODE=live, fake Jellyfin/Seerr), with fault injection:
//   - Android TV / Fire TV bridge: an injected fake window.evsiuNative → its capabilities reach /api/play, the session
//     is handed to the "native player", its events are reported, "closed" navigates back;
//   - recovery: the stream link answers 401 (expired play token / BFF restart) → Reconnecting… → a new /api/play at the
//     position → plays;
//   - Samsung AVPlay engine with a mocked webapis.avplay;
//   - Google Cast with a fake cast_sender.js (served by page.route, no network): a receiver-compatible session is
//     started and loaded at the current position;
//   - honest Preparing: transient /api/status errors are retried, a stalled state says so and offers Notify me.
// Progress reports and requests are answered in the page (page.route) so the shared fake server's state — used by
// e2e/live.spec.ts afterwards — is not changed.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';
import { resetMeridian } from './support/fixture-state';

// most of these start The Long Meridian from its fixture resume point (the prompt's Restart); an earlier play on the
// shared server (this file's or another spec's) may have moved it
test.beforeEach(async ({ request }) => resetMeridian(request));
// a player that is still open says where it stopped as its page goes: before the next test puts the film's saved place back, not after it
test.afterEach(async ({ page }) => {
  await page.goto('about:blank');
  await page.waitForTimeout(300);
});
test.afterAll(async ({ request }) => resetMeridian(request));

/** Play on the title page (an On-demand title goes straight to the Preparing screen) */
async function playTitle(page: Page) {
  await page.getByTestId('title-play').click();
}


/** PIN pad, or the password form when the BFF asks for the Jellyfin password (round 9: both accepted) */
async function enterPin(page: Page) {
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
}


type W = Record<string, unknown>;
const video = (page: Page) => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video?: HTMLVideoElement } | undefined)?.video?.currentTime ?? 0);
const recovery = (page: Page) => page.evaluate(() => (((window as unknown as W).__evsiuRecovery as { log: { step: string; reason: string; pos: number }[] } | undefined)?.log ?? []).map((x) => ({ step: x.step, reason: x.reason, pos: x.pos })));

async function signIn(page: Page) {
  // keep the shared fake server's progress / request state as live.spec.ts expects it
  await page.route('**/api/playback/report', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await loadFresh(page, '/profiles');
  await page.getByTestId('profile-edison').click();
  await enterPin(page);
  await expect(page.getByTestId('home')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('Android TV bridge: native caps → /api/play, hand-off to the native player, events reported, closed → back', async ({ page }) => {
  await page.addInitScript(() => {
    const caps = {
      cls: 'generic',
      video: { h264: true, hevc: true, hevcMain10: true, av1: false, vp9: true, maxWidth: 3840, h264Level: 51, hevcLevel: 153 },
      hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: true, dvRequiresFallback: false },
      audio: { aac: true, opus: true, flac: true, ac3: true, eac3: true, eac3Atmos: true, truehd: true, dts: true, maxChannels: 8, dtsHd: true },
      passthrough: true,
      losslessBitstream: true,
      nativeHls: true,
      containers: ['mkv', 'mp4'],
    };
    const w = window as unknown as W;
    w.__nativeSpecs = [];
    // "Ask before resuming" is opt-in (Settings; off by default since the TV auto-resume change): this spec checks the prompt hand-off, so it opts in
    (w as unknown as { __evsiuAskResume: boolean }).__evsiuAskResume = true;
    w.evsiuNative = {
      capabilities: () => JSON.stringify(caps),
      play: (spec: string) => ((w.__nativeSpecs as string[]).push(spec), true),
      version: () => 'test-1.0',
    };
  });
  await signIn(page);
  await loadFresh(page, '/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  const play = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/api/play/'));
  await playTitle(page);
  const body = (await play).postDataJSON() as { caps: { cls: string; passthrough: boolean; audio: { truehd: boolean } } };
  // the shell's measured capabilities, not the browser's probe
  expect(body.caps).toMatchObject({ cls: 'generic', passthrough: true, audio: { truehd: true } });
  await expect.poll(() => page.evaluate(() => ((window as unknown as W).__nativeSpecs as string[]).length)).toBe(1);
  const spec = JSON.parse(await page.evaluate(() => ((window as unknown as W).__nativeSpecs as string[])[0])) as { v: number; url: string; playSessionId: string; resumePrompt: boolean; titleId: string };
  expect(spec.v).toBe(1);
  expect(spec.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/stream\/[\w-]+\/Videos\/aaaaaaaabbbbccccddddeeeeeeee0001\/stream/);
  expect(spec.titleId).toBe('tmdb-movie-900001');
  expect(spec.resumePrompt).toBe(true); // Jellyfin has a resume point at 30:00
  // the web page does not play it (no <video>, no prebuffering)
  await expect(page.getByTestId('video')).toHaveCount(0);
  await expect(page.getByTestId('player')).toHaveAttribute('data-phase', 'loading');
  // the native player's events are reported to the BFF like the web player's own
  const rep = page.waitForRequest((r) => r.url().endsWith('/api/playback/report') && (r.postDataJSON() as { event: string }).event === 'start');
  await page.evaluate((id) => (window as unknown as { __evsiuNativeEvent: (j: string) => void }).__evsiuNativeEvent(JSON.stringify({ type: 'start', playSessionId: id, positionSec: 1800 })), spec.playSessionId);
  expect(((await rep).postDataJSON() as { positionSec: number }).positionSec).toBe(1800);
  // closed without a next episode → back to the title page
  await page.evaluate((id) => (window as unknown as { __evsiuNativeEvent: (j: string) => void }).__evsiuNativeEvent(JSON.stringify({ type: 'closed', playSessionId: id, positionSec: 1810 })), spec.playSessionId);
  await expect(page.getByTestId('title-page')).toBeVisible();
});

test('recovery: the stream link answers 401 → Reconnecting… → a new /api/play at the position → plays', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as { __evsiuAskResume?: boolean }).__evsiuAskResume = true; });
  await signIn(page);
  const tokens: string[] = [];
  let refused = 0;
  await page.route('**/api/stream/**', async (r) => {
    const tok = new URL(r.request().url()).pathname.split('/')[3];
    if (!tokens.includes(tok)) tokens.push(tok);
    // the first session's link has "expired" (e.g. the BFF restarted overnight)
    if (tok === tokens[0]) {
      refused++;
      return r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Stream link expired"}' });
    }
    return r.continue();
  });
  const plays: { startSec?: number }[] = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().includes('/api/play/') && plays.push(r.postDataJSON() as { startSec?: number }));
  await loadFresh(page, '/title/movie/tmdb-movie-900001');
  await playTitle(page);
  await expect(page.getByTestId('reconnecting')).toBeVisible();
  await page.screenshot({ path: 'test-results/screens/c8-reconnecting-1080.png' });
  // a second session was started at the resume position; the prompt is still asked
  await expect.poll(() => plays.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  // (the position is the <video>'s own currentTime, which hls.js aligns to the segment it starts in: within one segment of the 30:00 resume point)
  expect(plays[1].startSec).toBeGreaterThanOrEqual(1790);
  expect(plays[1].startSec).toBeLessThanOrEqual(1800);
  await expect(page.getByTestId('resume-prompt')).toBeVisible();
  await page.getByTestId('resume-restart').click();
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(1);
  await expect(page.getByTestId('reconnecting')).toHaveCount(0);
  expect(refused).toBeGreaterThan(0);
  expect(tokens.length).toBeGreaterThanOrEqual(2);
  const log = await recovery(page);
  expect(log.some((x) => x.step === 'resession')).toBe(true);
  expect(log.some((x) => x.step === 'new-session')).toBe(true);
});

test('recovery gives up honestly when the NAS keeps refusing: a small notice, back on the title page, Play works again', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as { __evsiuAskResume?: boolean }).__evsiuAskResume = true; });
  await page.addInitScript(() => ((window as unknown as W).__evsiuRecoveryOpts = { maxResessions: 1 }));
  await signIn(page);
  let block = true;
  await page.route('**/api/stream/**', (r) => (block ? r.fulfill({ status: 404, body: 'gone' }) : r.continue()));
  await loadFresh(page, '/title/movie/tmdb-movie-900001');
  await playTitle(page);
  await expect(page.locator('.toast').filter({ hasText: 'Lost the connection' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('title-page')).toBeVisible();
  block = false;
  await playTitle(page);
  await expect(page.getByTestId('resume-prompt')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('resume-restart').click();
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(1);
});

test('Samsung AVPlay engine (mocked webapis.avplay): opted in, plays the BFF URL on the video plane, seeks, releases it', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as { __evsiuAskResume?: boolean }).__evsiuAskResume = true; });
  await page.addInitScript(() => {
    const w = window as unknown as W;
    const log: unknown[][] = [];
    let listener: Record<string, (x?: unknown) => void> = {};
    let t = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    w.__avlog = log;
    w.webapis = {
      avplay: {
        open: (u: string) => log.push(['open', u]),
        close: () => log.push(['close']),
        setListener: (l: typeof listener) => (listener = l),
        setDisplayRect: (...a: number[]) => log.push(['rect', ...a]),
        setDisplayMethod: (m: string) => log.push(['method', m]),
        setStreamingProperty: (k: string, v: string) => log.push(['prop', k, v]),
        prepareAsync: (ok: () => void) => setTimeout(() => (log.push(['prepared']), ok()), 50),
        getDuration: () => 60_000,
        getCurrentTime: () => t,
        getState: () => 'READY',
        play: () => {
          log.push(['play']);
          clearInterval(timer);
          timer = setInterval(() => listener.oncurrentplaytime?.((t += 250)), 250);
        },
        pause: () => (log.push(['pause']), clearInterval(timer)),
        stop: () => (log.push(['stop']), clearInterval(timer)),
        seekTo: (ms: number, ok?: () => void) => ((t = ms), log.push(['seek', ms]), ok?.()),
      },
    };
    localStorage.setItem('evsiu.playerEngine', 'avplay');
  });
  await signIn(page);
  await loadFresh(page, '/title/movie/tmdb-movie-900001');
  await playTitle(page);
  await page.getByTestId('resume-restart').click();
  await expect(page.getByTestId('avplayer')).toBeAttached();
  await expect(page.getByTestId('video')).toHaveCount(0);
  await expect.poll(() => video(page), { timeout: 10_000 }).toBeGreaterThan(1);
  const log = (await page.evaluate(() => (window as unknown as W).__avlog)) as unknown[][];
  expect(String(log.find((x) => x[0] === 'open')?.[1])).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/stream\/[\w-]+\/Videos\/aaaaaaaabbbbccccddddeeeeeeee0001\/stream/);
  expect(log.find((x) => x[0] === 'rect')).toEqual(['rect', 0, 0, 1920, 1080]);
  expect(log.some((x) => x[0] === 'play')).toBe(true);
  expect(await page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { engine: string }).engine)).toBe('avplay');
  // seeking (the scrubber) goes to AVPlay
  await page.getByTestId('scrubber').click({ position: { x: 200, y: 6 }, force: true });
  await expect.poll(async () => ((await page.evaluate(() => (window as unknown as W).__avlog)) as unknown[][]).some((x) => x[0] === 'seek')).toBe(true);
  // Back releases the video plane
  // (Back: a visible bar hides first, the next Back leaves)
  await page.keyboard.press('Escape');
  if (!(await page.getByTestId('title-page').waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.keyboard.press('Escape');
  await expect(page.getByTestId('title-page')).toBeVisible();
  const end = (await page.evaluate(() => (window as unknown as W).__avlog)) as unknown[][];
  expect(end.some((x) => x[0] === 'close')).toBe(true);
});

test('Google Cast: fake cast_sender.js loaded only on tap; a receiver-compatible session loads at the position', async ({ page, browserName }) => {
  await page.addInitScript(() => { (window as unknown as { __evsiuAskResume?: boolean }).__evsiuAskResume = true; });
  let sdkLoads = 0;
  await page.route('https://www.gstatic.com/cv/js/sender/v1/cast_sender.js*', (r) => {
    sdkLoads++;
    return r.fulfill({
      contentType: 'text/javascript',
      body: `(() => {
        const loads = (window.__castLoads = []);
        window.chrome = window.chrome || {};
        window.chrome.cast = {
          AutoJoinPolicy: { ORIGIN_SCOPED: 'origin_scoped' },
          Image: function (u) { this.url = u; },
          media: {
            DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845',
            StreamType: { BUFFERED: 'BUFFERED' },
            MediaInfo: function (url, type) { this.contentId = url; this.contentType = type; },
            MovieMediaMetadata: function () {},
            LoadRequest: function (m) { this.media = m; },
          },
        };
        const session = { loadMedia: async (req) => { loads.push(JSON.parse(JSON.stringify(req))); }, getCastDevice: () => ({ friendlyName: 'Living Room TV' }) };
        let opts = null;
        window.cast = { framework: { CastContextEventType: { SESSION_STATE_CHANGED: 's' }, CastContext: { getInstance: () => ({ setOptions: (o) => (opts = o, window.__castOpts = o), requestSession: async () => {}, getCurrentSession: () => session }) } } };
        setTimeout(() => window.__onGCastApiAvailable && window.__onGCastApiAvailable(true), 10);
      })();`,
    });
  });
  // Cast needs Chrome (window.chrome) in a secure context; 127.0.0.1 is one. Google makes it for Chrome and Edge only: Safari has AirPlay in
  // its place, and no other browser may offer a button that cannot work
  const chrome = browserName === 'chromium';
  if (chrome) await page.addInitScript(() => ((window as unknown as W).chrome ??= {}));
  await signIn(page);
  await loadFresh(page, '/title/movie/tmdb-movie-900001');
  await playTitle(page);
  await page.getByTestId('resume-restart').click();
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(1);
  expect(sdkLoads).toBe(0); // nothing loaded until the user taps Cast
  if (!chrome) {
    await openMore(page);
    await expect(page.getByTestId('vp-chromecast')).toHaveCount(0);
    return;
  }
  const castPlay = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/api/play/') && !!(r.postDataJSON() as { caps?: { nativeHls?: boolean; video?: { hevc?: boolean } } }).caps?.nativeHls);
  await openMore(page);
  await page.getByTestId('vp-chromecast').click();
  const req = (await castPlay).postDataJSON() as { caps: { cls: string; video: { h264: boolean; hevc: boolean; maxWidth: number }; audio: { aac: boolean; eac3: boolean } }; startSec: number };
  expect(req.caps).toMatchObject({ cls: 'generic', video: { h264: true, hevc: false, maxWidth: 1920 }, audio: { aac: true, eac3: false } });
  await expect.poll(() => page.evaluate(() => ((window as unknown as W).__castLoads as unknown[] | undefined)?.length ?? 0)).toBe(1);
  const load = (await page.evaluate(() => ((window as unknown as W).__castLoads as unknown[])[0])) as { media: { contentId: string; contentType: string; streamType: string; metadata: { title: string } }; currentTime: number; autoplay: boolean };
  expect(load.media.contentId).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/stream\/[\w-]+\/Videos\//);
  // the fake Jellyfin's MediaSource has no Container, so the URL carries none: MP4 is the receiver default
  expect(load.media.contentType).toBe('video/mp4');
  expect(load.media.metadata.title).toBe('The Long Meridian');
  expect(load.currentTime).toBeGreaterThan(0.5);
  expect(load.autoplay).toBe(true);
  expect(await page.evaluate(() => ((window as unknown as W).__castOpts as { receiverApplicationId: string }).receiverApplicationId)).toBe('CC1AD845');
  // the page pauses and says where it went
  await expect(page.getByText(/Casting to Living Room TV/)).toBeVisible();
  expect(sdkLoads).toBe(1);
});

test('Preparing: transient poll errors are retried, a stalled state says so, Notify me registers a watch', async ({ page }) => {
  await signIn(page);
  // a Ready fixture title, presented as on demand so Play goes through Preparing; requests answered in the page
  await page.route('**/api/title/movie/tmdb-movie-960005', async (r) => {
    const res = await r.fetch();
    const t = (await res.json()) as { availability: { state: string } };
    return r.fulfill({ response: res, json: { ...t, availability: { state: 'ondemand' } } });
  });
  await page.route('**/api/request', (r) => r.fulfill({ json: { titleId: 'tmdb-movie-960005', availability: { state: 'requested' }, event: { step: 'requested', progress: 0.05, message: 'Requested' } } }));
  let polls = 0;
  await page.route('**/api/status/tmdb-movie-960005*', (r) => {
    polls++;
    // the BFF restarts / the proxy drops: three failed polls
    if (polls <= 3) return polls === 2 ? r.abort('connectionreset') : r.fulfill({ status: 503, body: 'upstream unavailable' });
    return r.fulfill({ json: { titleId: 'tmdb-movie-960005', availability: { state: 'preparing' }, event: { step: 'searching', progress: 0.18, message: 'No release found on your indexers yet · Radarr keeps checking new uploads', stage: 'no-releases', stalled: true } } });
  });
  await loadFresh(page, '/title/movie/tmdb-movie-960005');
  await playTitle(page);
  await expect(page.getByTestId('prepare')).toBeVisible();
  await expect.poll(() => polls, { timeout: 40_000 }).toBeGreaterThan(3);
  // not failed by the transient errors; the honest stalled state is shown
  // (a "no release" stage is its own halted state since the fast no-release change: not the generic 'stuck' verdict; Search again is the primary action)
  await expect(page.getByTestId('prepare')).toHaveAttribute('data-verdict', 'no-release');
  await expect(page.getByTestId('prepare')).toHaveAttribute('data-stage', 'no-releases');
  await expect(page.getByTestId('prepare-no-release')).toContainText('No working copy');
  await expect(page.getByTestId('prepare-retry')).toBeVisible();
  await page.screenshot({ path: 'test-results/screens/c8-prepare-stuck-1080.png' });
  const notify = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/notify'));
  await page.getByTestId('prepare-notify').click();
  expect((await notify).postDataJSON()).toMatchObject({ titleId: 'tmdb-movie-960005', title: expect.any(String) });
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByText(/let you know|notify this device/)).toBeVisible({ timeout: 10_000 });
});

async function openMore(page: import('@playwright/test').Page) {
  if (!(await page.getByTestId('vp-more-row').count())) await page.getByTestId('vp-more').click();
}
