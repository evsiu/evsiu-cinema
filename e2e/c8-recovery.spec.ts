// Round 8 (8C) · player recovery with fault injection on the HLS path (MockSource movies stream HLS through hls.js):
//   - the playlist answers 404 (Jellyfin restarted, the transcode is gone) → Reconnecting… → a new session → plays
//   - resumed after a long pause → the session is re-created at the paused position before playing on
//   - the network drops (requests fail) while playing → hls.js startLoad() with backoff → plays on, no new session
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

type W = Record<string, unknown>;
const t = (page: Page) => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video?: HTMLVideoElement } | undefined)?.video?.currentTime ?? 0);
const log = (page: Page) => page.evaluate(() => (((window as unknown as W).__evsiuRecovery as { log: { step: string; reason: string; pos: number }[] } | undefined)?.log ?? []).map((x) => `${x.step}:${x.reason}`));
const sessionId = (page: Page) => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { session: { playSessionId: string; protocol: string } }).session);

async function signIn(page: Page, opts?: Record<string, number>) {
  if (opts) await page.addInitScript((o) => ((window as unknown as W).__evsiuRecoveryOpts = o), opts);
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('HLS playlist 404 (Jellyfin restarted) → Reconnecting… → new session → plays', async ({ page }) => {
  await signIn(page);
  let refused = 0;
  // the first two sessions find the transcode gone
  await page.route('**/media/hls/**/*.m3u8', (r) => (refused < 2 ? (refused++, r.fulfill({ status: 404, body: 'Not Found' })) : r.continue()));
  await page.goto('/play/m-glasshouse?restart=1');
  await expect(page.getByTestId('reconnecting')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(0.5);
  await expect(page.getByTestId('reconnecting')).toHaveCount(0);
  expect(refused).toBe(2);
  const l = await log(page);
  expect(l.filter((x) => x.startsWith('resession:stream gone upstream (404)')).length).toBe(2);
  expect(l.filter((x) => x.startsWith('new-session')).length).toBe(2);
  expect((await sessionId(page)).protocol).toBe('hls');
});

test('resume after a long pause re-creates the session at the paused position', async ({ page }) => {
  await signIn(page, { longPauseHlsMs: 1500, longPauseDirectMs: 1500 });
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2);
  const first = (await sessionId(page)).playSessionId;
  await page.keyboard.press('Space'); // a person's pause (an unrequested one is resumed by the player)
  await expect.poll(() => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.paused)).toBe(true);
  const at = await t(page);
  await page.waitForTimeout(2000);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await sessionId(page)).playSessionId, { timeout: 15_000 }).not.toBe(first);
  await expect.poll(() => t(page), { timeout: 20_000 }).toBeGreaterThan(at + 0.3);
  expect(Math.abs((await page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { session: { startSec: number } }).session.startSec)) - at)).toBeLessThan(0.5);
  expect((await log(page)).some((x) => x === 'resession:resumed after a long pause')).toBe(true);
});

test('network drop while playing → hls.js startLoad with backoff → plays on in the same session', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(0.5);
  const first = (await sessionId(page)).playSessionId;
  // drop everything HLS for a moment, then make hls.js see a fatal network error (as after its own retries)
  await page.route('**/media/hls/**', (r) => r.abort('internetdisconnected'));
  await page.evaluate(() => {
    const h = (window as unknown as W).__evsiuHlsInstance as { trigger: (e: string, d: unknown) => void } | undefined;
    h?.trigger('hlsError', { type: 'networkError', details: 'fragLoadError', fatal: true, response: { code: 0 } });
  });
  await expect(page.getByTestId('reconnecting')).toBeVisible();
  await page.unroute('**/media/hls/**');
  await expect.poll(async () => (await log(page)).some((x) => x.startsWith('startLoad:network error, retry 1/3')), { timeout: 10_000 }).toBe(true);
  const before = await t(page);
  await expect.poll(() => t(page), { timeout: 20_000 }).toBeGreaterThan(before + 0.5);
  expect((await sessionId(page)).playSessionId).toBe(first);
});

test('picture frozen while the sound plays on (decoded frames stand still) → re-sync seek at the playhead, same session', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(1);
  const first = (await sessionId(page)).playSessionId;
  await page.evaluate(() => {
    const v = ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video;
    (window as unknown as W).__seeks = 0;
    v.addEventListener('seeking', () => ((window as unknown as W).__seeks = ((window as unknown as W).__seeks as number) + 1));
  });
  // a healthy picture is left alone
  await page.waitForTimeout(4000);
  expect(await page.evaluate(() => (window as unknown as W).__seeks as number)).toBe(0);
  // the decoder stops producing frames while the clock runs on (a hole in the video track)
  await page.evaluate(() => {
    const v = ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video;
    const n = v.getVideoPlaybackQuality().totalVideoFrames || 1;
    v.getVideoPlaybackQuality = () => ({ totalVideoFrames: n, droppedVideoFrames: 0, corruptedVideoFrames: 0, creationTime: performance.now() }) as VideoPlaybackQuality;
  });
  const at = await t(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__seeks as number), { timeout: 10_000 }).toBeGreaterThan(0);
  // re-synced where it was (no jump back, no skip ahead) and still the same session
  expect(Math.abs((await t(page)) - at)).toBeLessThan(6);
  expect((await sessionId(page)).playSessionId).toBe(first);
});

test('resume far into a film: a slow first frame is not "no picture" (no restart loop)', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-glasshouse?restart=1');
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(1);
  const first = (await sessionId(page)).playSessionId;
  // the decoder has not shown a frame yet (a 4K stream's first frame takes a moment) while the clock already runs, far from 0:00
  await page.evaluate(() => {
    const v = ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video;
    v.getVideoPlaybackQuality = () => ({ totalVideoFrames: 0, droppedVideoFrames: 0, corruptedVideoFrames: 0, creationTime: performance.now() }) as VideoPlaybackQuality;
    v.currentTime = Math.min(20, Math.max(8, v.duration - 8));
  });
  await page.waitForTimeout(3500);
  expect((await log(page)).filter((x) => x.startsWith('resession'))).toEqual([]);
  expect((await sessionId(page)).playSessionId).toBe(first);
  // a picture that really never comes is still caught, 6 s of this session's clock after the jump
  await expect.poll(async () => (await log(page)).filter((x) => x.startsWith('resession')), { timeout: 15_000 }).toEqual(['resession:unsupported']);
});
