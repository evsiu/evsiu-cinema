// Every in-player switch is seamless for the person: what they set stays set, and a paused film stays paused.
// An audio or quality switch, a reconnect and the next episode each make a new player underneath (Player.tsx key = playSessionId),
// which used to drop the sleep timer, the speed and the sound effects, and a quality switch started a paused film.
// Against the real BFF (MODE=live, fake Jellyfin) with a generated clip, like language-switch.live.spec.ts.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { resetMeridian } from './support/fixture-state';

let clip = '';
test.beforeAll(() => {
  // VP9 + Opus in WebM: every Chromium build plays it (CI's open-source Chromium has no H.264 / AAC)
  clip = join(mkdtempSync(join(tmpdir(), 'seam-')), 'clip.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '90', '-g', '24', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '500k', '-c:a', 'libopus', clip]);
});
// these plays report positions upstream: put the shared fixture's resume point back for the specs after this one
test.afterAll(async ({ request }) => resetMeridian(request));

type Vid = { t: number; paused: boolean; rate: number };
const vid = (page: Page): Promise<Vid> =>
  page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer?: { video?: HTMLVideoElement } }).__evsiuPlayer?.video;
    return { t: v?.currentTime ?? 0, paused: v?.paused ?? true, rate: v?.playbackRate ?? 0 };
  });
const sessionId = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { playSessionId: string } } }).__evsiuPlayer.session.playSessionId);

type Answer = { playSessionId: string; audioIndex?: number; audioTracks: { index: number; language: string; label: string; isDefault: boolean }[] };
/** the bodies of every POST /api/play this page made */
async function openFilm(page: Page, edit?: (s: Answer) => void): Promise<Record<string, unknown>[]> {
  const plays: Record<string, unknown>[] = [];
  await page.route('**/api/playback/report', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  // the clip with ranges, so the picture can really jump
  const body = readFileSync(clip);
  await page.route('**/api/stream/**/stream?*', (r) => {
    const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? 'bytes=0-')!;
    const a = Number(m[1]);
    const b = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    return r.fulfill({ status: 206, contentType: 'video/webm', headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${body.length}` }, body: body.subarray(a, b + 1) });
  });
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    const body = r.request().postDataJSON() as Record<string, unknown>;
    plays.push(body);
    // the first play starts at the top of the clip (the fixture's resume point is past its end)
    const res = await r.fetch(plays.length === 1 ? { postData: JSON.stringify({ ...body, startSec: 2 }) } : {});
    const j = (await res.json()) as Answer;
    // the fake Jellyfin answers every PlaybackInfo with the same id; the real one never does (a new id is what makes a new player)
    j.playSessionId = `${j.playSessionId}-${plays.length}`;
    edit?.(j);
    return r.fulfill({ response: res, json: j });
  });
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/title/movie/tmdb-movie-900001');
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await vid(page)).t, { timeout: 30_000 }).toBeGreaterThan(3);
  return plays;
}
async function showBar(page: Page) {
  await page.mouse.move(900, 300);
  await page.mouse.move(940, 340);
}
async function more(page: Page, id: string) {
  await showBar(page);
  if (!(await page.getByTestId('vp-more-row').count())) await page.getByTestId('vp-more').click();
  await page.getByTestId(id).click();
}
/** another quality than the one that is on (a pick is remembered on the shared server, so which one that is depends on what ran before) */
async function pickQuality(page: Page) {
  const was = await sessionId(page);
  await more(page, 'vp-quality');
  const on = await page.getByTestId('quality-720p').evaluate((e) => e.classList.contains('on'));
  await page.getByTestId(on ? 'quality-480p' : 'quality-720p').click();
  await expect.poll(() => sessionId(page), { timeout: 20_000 }).not.toBe(was);
}

test('speed, sleep timer and sound effects stay on through a quality switch and an audio switch', async ({ page }) => {
  await openFilm(page);
  await more(page, 'vp-speed');
  await page.getByTestId('speed-1.5').click();
  await expect.poll(async () => (await vid(page)).rate).toBe(1.5);
  await more(page, 'vp-audiofx');
  await page.getByTestId('fx-dialogue').click();
  await more(page, 'vp-sleep');
  await page.getByTestId('sleep-30').click();
  await expect(page.getByTestId('sleep-status')).toBeVisible();

  await pickQuality(page);
  await expect.poll(async () => (await vid(page)).paused, { timeout: 20_000 }).toBe(false);
  expect((await vid(page)).rate).toBe(1.5);
  await showBar(page);
  await expect(page.getByTestId('sleep-status')).toContainText(/Sleep in (30|29)/);

  const was = await sessionId(page);
  await showBar(page);
  await page.getByTestId('vp-tracks').click();
  await page.getByTestId('tracks-panel').locator('.vp-opt:not(.on)').filter({ hasText: /Spanish|English/ }).first().click();
  await expect.poll(() => sessionId(page), { timeout: 20_000 }).not.toBe(was);
  await expect.poll(async () => (await vid(page)).paused, { timeout: 20_000 }).toBe(false);
  expect((await vid(page)).rate).toBe(1.5);
  await showBar(page);
  await expect(page.getByTestId('sleep-status')).toBeVisible();
  await more(page, 'vp-audiofx');
  await expect(page.getByTestId('fx-dialogue')).toHaveClass(/\bon\b/);
  // the new player's sound really goes through the effect, on the one running audio context
  expect(await page.evaluate(() => (window as unknown as { __evsiuAudio: unknown }).__evsiuAudio)).toMatchObject({ dialogue: true, peakGainDb: 7, state: 'running' });
});

test('a quality switch while paused stays paused on the same spot', async ({ page }) => {
  await openFilm(page);
  await showBar(page);
  await page.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await vid(page)).paused).toBe(true);
  const at = (await vid(page)).t;
  await pickQuality(page);
  await page.waitForTimeout(4000);
  const now = await vid(page);
  expect(now.paused).toBe(true);
  expect(Math.abs(now.t - at)).toBeLessThan(1);
  await expect(page.getByTestId('vp-loading')).toHaveCount(0);
  await showBar(page);
  await page.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await vid(page)).t, { timeout: 15_000 }).toBeGreaterThan(at + 1);
});

test('quick quality picks: only the last one plays, whatever order the server answers in', async ({ page }) => {
  await openFilm(page);
  // the first pick's answer comes back last
  let n = 0;
  const caps: unknown[] = [];
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const mine = ++n;
    if (mine === 1) await new Promise((res) => setTimeout(res, 2500));
    caps.push(mine);
    return r.fallback();
  });
  await more(page, 'vp-quality');
  await page.getByTestId('quality-original').click();
  await more(page, 'vp-quality');
  await page.getByTestId('quality-1080p').click();
  await expect.poll(() => caps.length, { timeout: 15_000 }).toBe(2);
  await page.waitForTimeout(200);
  const after2 = await sessionId(page);
  await page.waitForTimeout(3000);
  expect(await sessionId(page), 'the late first answer does not replace the pick on screen').toBe(after2);
  await more(page, 'vp-quality');
  await expect(page.getByTestId('quality-1080p')).toHaveClass(/\bon\b/);
});

test('fast-forward keys: one press jumps at once, quick ones after it land as one jump', async ({ page }) => {
  const plays = await openFilm(page);
  // a slow start may already have asked twice (the player asks again by itself when the browser never begins, seen on CI's WebKit on
  // 27 Dec 2026): what counts here is that the keys ask for nothing
  const opened = plays.length;
  const press = () => page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaFastForward', bubbles: true, cancelable: true })));
  await page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video;
    const w = window as unknown as { __seeks: number };
    w.__seeks = 0;
    v.addEventListener('seeking', () => w.__seeks++);
  });
  const seeks = () => page.evaluate(() => (window as unknown as { __seeks: number }).__seeks);
  const t0 = (await vid(page)).t;
  await press();
  expect((await vid(page)).t).toBeGreaterThan(t0 + 29);
  await page.waitForTimeout(700);
  expect(await seeks()).toBe(1);
  await page.evaluate(() => ((window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.currentTime = 80));
  await page.waitForTimeout(700);
  const n0 = await seeks();
  for (let i = 0; i < 5; i++) await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaRewind', bubbles: true, cancelable: true })));
  await page.waitForTimeout(900);
  expect((await seeks()) - n0, 'the first press and one jump for the rest').toBeLessThanOrEqual(2);
  expect((await vid(page)).t).toBeLessThan(5);
  expect(plays.length, 'the keys jump in the film that is playing').toBe(opened);
});

test('quality switches keep the language that is playing, also when it was never picked and is not the first one listed', async ({ page }) => {
  // none marked default, another language listed first (Spider-Man: Portuguese on top, English playing). Which track plays depends on
  // the language earlier specs left on the shared server, so the first answer says it
  let playing: number | undefined;
  const plays = await openFilm(page, (s) => {
    playing ??= s.audioIndex;
    const on = (t: { index: number }) => t.index === playing;
    s.audioTracks = s.audioTracks.map((t) => ({ ...t, isDefault: false, language: on(t) ? 'fr' : 'pt', label: on(t) ? 'French' : 'Portuguese' })).sort((a, b) => Number(on(a)) - Number(on(b)));
  });
  expect(playing).toBeDefined();
  // (a start that stalls on a slow machine is asked for again by the player itself: that is its rescue, not a quality pick; seen once, on CI's
  // WebKit, 24 Dec 2026)
  const starts = plays.length;
  if (starts > 1) console.log(`the player asked for the film ${starts} times before it ran`);
  await pickQuality(page);
  await pickQuality(page);
  expect(plays.slice(starts).map((p) => p.audioIndex)).toEqual([playing, playing]);
  await showBar(page);
  await page.getByTestId('vp-tracks').click();
  await expect(page.getByTestId('tracks-panel').locator('.vp-opt.on').filter({ hasText: 'French' }).first()).toBeVisible();
});
