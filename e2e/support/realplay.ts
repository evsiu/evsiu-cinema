// Opens the real page on a small real film (tests/helpers/realfilm.ts): the real server code with fake upstreams (tests/live-fake), the film's
// pieces answered here, so a test decides how late each one comes. Used by the *.xbrowser specs that play for real.
import { expect, type Page } from '@playwright/test';
import { realFilm, SUBS, VOICES, type RealFilm } from '../../tests/helpers/realfilm';

export const LIVE = `http://127.0.0.1:${process.env.E2E_LIVE_PORT ?? 4321}`;
let film: RealFilm | undefined;
let made: boolean | undefined;
export const closeFilm = () => film?.close();

/** @param late says of a piece of the film whether the server gives up on it this time (504 audio_timeout); it may also just take its time
 *  @param before runs on Home, right before the play */
export async function open(page: Page, late?: (path: string) => boolean | Promise<boolean>, before?: () => Promise<unknown>) {
  await page.goto(`${LIVE}/profiles`);
  const h264 = await page.evaluate(() => { const M = window.MediaSource ?? (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource; return !M || (M.isTypeSupported('video/mp4;codecs="avc1.42C01E"') && M.isTypeSupported('audio/mp4;codecs="mp4a.40.2"')); });
  if (!film || made !== h264) film = realFilm((made = h264));
  await page.route('**/api/playback/report', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await page.route('**/realfilm/**', async (r) => {
    const path = new URL(r.request().url()).pathname.replace('/realfilm/', '');
    // the server reads a whole Blu-ray track out of the whole film first, minutes on a cold one: the first line must not wait for it
    if (path === 'whole.sup') return;
    if (await late?.(path)) return r.fulfill({ status: 504, contentType: 'application/json', body: '{"code":"audio_timeout"}' }).catch(() => {});
    if (path === 'whole.ass') await new Promise((res) => setTimeout(res, 3000));
    const a = await film!.answer(path);
    await (a ? r.fulfill({ status: 200, contentType: a.type, body: a.body }) : r.fulfill({ status: 404 })).catch(() => {});
  });
  // it starts at 0: WebKit on Linux (GStreamer) can lock up for good on a seek before the first frame when sound and picture are separate
  // streams (its main thread waits inside gst_pad_push_event, 22 Dec). Starting at a saved spot is tested in player.xbrowser.spec.ts
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    // (Playwright can't read a request's body in a browser as old as Samsung's; the answer is replaced below anyway)
    const res = await r.fetch({ postData: r.request().postData() ?? '{"startSec":0}' });
    const j = (await res.json()) as Record<string, unknown>;
    return r.fulfill({ response: res, json: {
      ...j, url: '/realfilm/master.m3u8', protocol: 'hls', startSec: 0, durationSec: 60, segments: [], chapters: [], next: undefined, trickplay: undefined, audioIndex: 2, audioChoice: undefined,
      audioTracks: VOICES.map(({ hz: _, ...v }) => v),
      subtitleTracks: SUBS.map((s) => ({ ...s, cues: `/realfilm/s/${s.index}`, url: `/realfilm/whole.${s.format === 'pgs' ? 'sup' : s.format}` })),
    } });
  });
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
  await before?.();
  // in-app navigation (one document), the way a press on Play moves through the router
  await page.evaluate(() => { history.pushState({}, '', '/play/tmdb-movie-900001?restart=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(0.5);
}
export const time = (page: Page) => page.evaluate(() => document.querySelector<HTMLVideoElement>('.vp video')?.currentTime ?? 0);
