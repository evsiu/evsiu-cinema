// Language switch without a black screen (9 Dec, Edison on iPhone): an audio change that needs a new stream keeps the paused picture
// on screen, dimmed, with the loader over it in the title's colour, until the new stream plays. Against the real BFF (MODE=live, fake
// Jellyfin): the Meridian fixture has English + Spanish audio and plays as a direct file, which Chromium can't switch in place.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { resetMeridian } from './support/fixture-state';
import { loadFresh } from './support/reload';

/** the fake Jellyfin's file is placeholder bytes: this test plays a real (generated) picture so there is a frame to keep */
function realClip(): string {
  // VP9 + Opus in WebM: every Chromium build plays it (CI's open-source Chromium has no H.264 / AAC)
  const f = join(mkdtempSync(join(tmpdir(), 'lsw-')), 'clip.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '60', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '600k', '-c:a', 'libopus', f]);
  return f;
}

// these plays report positions upstream (the BFF's own stop on an audio switch): put the fixture's resume point back,
// because the live-fake server is shared with the specs that run after this one (live.spec expects the 30:00 resume)
test.afterAll(async ({ request }) => resetMeridian(request));

type W = Record<string, unknown>;
const t = (page: Page) => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video?: HTMLVideoElement } | undefined)?.video?.currentTime ?? 0);

async function signIn(page: Page) {
  await page.route('**/api/playback/report', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await loadFresh(page, '/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test('audio switch: the paused frame stays under a content-coloured loader, never a black screen', async ({ page }) => {
  page.on('console', (m) => console.log('[console]', m.type(), m.text().slice(0, 200)));
  test.skip(!(() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })(), 'needs ffmpeg');
  const clip = realClip();
  await page.route('**/api/stream/**/stream?*', (r) => r.fulfill({ path: clip, contentType: 'video/webm' }));
  // start at the top of the clip (the fixture's resume point is past its end)
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    const body = { ...(r.request().postDataJSON() as Record<string, unknown>), startSec: 2 };
    return r.continue({ postData: JSON.stringify(body) });
  });
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001');
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(1);
  // hold the switch's new session a moment, so what is on screen meanwhile can be checked
  let plays = 0;
  await page.unroute('**/api/play/**');
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() === 'POST' && ++plays >= 1) await new Promise((res) => setTimeout(res, 1500));
    return r.continue();
  });
  await page.getByTestId('video-player').hover();
  await page.getByTestId('vp-tracks').click();
  const panel = page.getByTestId('tracks-panel');
  await expect(panel).toBeVisible();
  const other = panel.locator('.vp-opt:not(.on)').filter({ hasText: /Spanish/ }).first();
  await other.click();
  // during the switch: the still (a real picture, not black) and the loader over it
  const freeze = page.getByTestId('vp-freeze');
  await expect(freeze).toBeVisible({ timeout: 5_000 });
  await expect(page.getByTestId('vp-loading')).toHaveClass(/over-frame/);
  const src = await freeze.locator('img').getAttribute('src');
  expect(src).toMatch(/^data:image\/jpeg/);
  await page.screenshot({ path: 'test-results/screens/language-switch-during.png' });
  // after: the new stream plays and the still lifts away
  await expect.poll(() => plays, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await expect(freeze).toHaveCount(0, { timeout: 30_000 });
  const t1 = await t(page);
  await expect.poll(() => t(page), { timeout: 20_000 }).toBeGreaterThan(t1 + 0.5);
});

test('subtitles: a pick shows the cues around the playhead at once, window by window (no whole-film wait)', async ({ page }) => {
  test.skip(!(() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })(), 'needs ffmpeg');
  const clip = realClip();
  await page.route('**/api/stream/**/stream?*', (r) => r.fulfill({ path: clip, contentType: 'video/webm' }));
  const asked: string[] = [];
  // the server's windows (server/src/playback/subwindow.ts), answered here: window N holds one cue at N*30+1 s
  await page.route('**/test-cues/*.vtt', (r) => {
    const n = Number(/\/(\d+)\.vtt/.exec(r.request().url())![1]);
    asked.push(String(n));
    const s = n * 30;
    return r.fulfill({ contentType: 'text/vtt', body: `WEBVTT\n\n00:00:${String(s + 1).padStart(2, '0')}.000 --> 00:00:${String(s + 25).padStart(2, '0')}.000\nWindow ${n} line\n` });
  });
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    const body = { ...(r.request().postDataJSON() as Record<string, unknown>), startSec: 2 };
    const res = await r.fetch({ postData: JSON.stringify(body) });
    const j = (await res.json()) as { subtitleTracks: { cues?: string; url?: string }[] };
    for (const t of j.subtitleTracks) {
      t.cues = '/test-cues';
      t.url = '/never-fetched.vtt';
    }
    return r.fulfill({ response: res, json: j });
  });
  const full: string[] = [];
  page.on('request', (r) => r.url().includes('never-fetched') && full.push(r.url()));
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001');
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2.5);
  await page.getByTestId('video-player').hover();
  await page.getByTestId('vp-tracks').click();
  await page.getByTestId('tracks-panel').getByTestId('sub-eng').click();
  const showing = () =>
    page.evaluate(() => {
      const v = document.querySelector('video')!;
      const tt = Array.from(v.textTracks).find((x) => x.mode === 'showing');
      return tt ? Array.from(tt.activeCues ?? []).map((c) => (c as VTTCue).text) : null;
    });
  await expect.poll(showing, { timeout: 10_000 }).toEqual(['Window 0 line']);
  expect(asked).toEqual(expect.arrayContaining(['0', '1']));
  expect(full).toEqual([]);
  await page.screenshot({ path: 'test-results/screens/subtitles-window.png' });
});

const hasFfmpeg = () => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } };

/** play the Meridian fixture from 2 s with a real clip; every later POST /api/play is recorded (audioIndex) and held `holdMs` */
async function startClip(page: Page, holdMs: number) {
  // served with byte ranges, like the BFF does, so the new session can start at the switch point (a plain 200 can't seek)
  const clip = readFileSync(realClip());
  await page.route('**/api/stream/**/stream?*', (r) => {
    const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
    if (!m) return r.fulfill({ body: clip, contentType: 'video/webm', headers: { 'accept-ranges': 'bytes' } });
    const a = Number(m[1]);
    const b = m[2] ? Math.min(Number(m[2]), clip.length - 1) : clip.length - 1;
    return r.fulfill({ status: 206, body: clip.subarray(a, b + 1), contentType: 'video/webm', headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${clip.length}` } });
  });
  const picks: (number | undefined)[] = [];
  let first = true;
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    const body = r.request().postDataJSON() as Record<string, unknown>;
    if (first) {
      first = false;
      return r.continue({ postData: JSON.stringify({ ...body, startSec: 2 }) });
    }
    picks.push(body.audioIndex as number | undefined);
    await new Promise((res) => setTimeout(res, holdMs));
    // the fake Jellyfin reuses one PlaySessionId; real Jellyfin gives each session its own (the player remounts on it)
    const res = await r.fetch();
    const j = (await res.json()) as { playSessionId: string };
    return r.fulfill({ response: res, json: { ...j, playSessionId: `${j.playSessionId}-${picks.length}` } });
  });
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001');
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => t(page), { timeout: 30_000 }).toBeGreaterThan(2.5);
  return picks;
}
const audioOpts = (page: Page) => page.getByTestId('tracks-panel').locator('.vp-opt:not([data-testid^="sub-"])');
async function openPanel(page: Page) {
  await page.getByTestId('video-player').hover();
  if (!(await page.getByTestId('tracks-panel').isVisible())) await page.getByTestId('vp-tracks').click();
}
/** pick the audio language that is not playing (the live-fake remembers a title's last pick across tests); returns its name */
async function pickOtherAudio(page: Page): Promise<string> {
  await openPanel(page);
  const o = audioOpts(page).and(page.locator(':not(.on)')).first();
  const name = (await o.innerText()).trim();
  await o.click();
  return name;
}
const audioOn = async (page: Page) => (await openPanel(page), (await audioOpts(page).and(page.locator('.on')).allInnerTexts()).join(' ').trim());

test('audio switch while paused: the new language waits on the same frame, paused', async ({ page }) => {
  test.skip(!hasFfmpeg(), 'needs ffmpeg');
  const picks = await startClip(page, 300);
  await page.getByTestId('video-player').hover();
  await page.getByTestId('vp-playpause').click();
  await expect.poll(() => page.evaluate(() => ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video.paused)).toBe(true);
  const at = await t(page);
  await pickOtherAudio(page);
  await expect.poll(() => picks.length, { timeout: 10_000 }).toBe(1);
  // the new session opened, the still lifted, and it is still paused where it was
  await expect(page.getByTestId('vp-freeze')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => {
    const v = ((window as unknown as W).__evsiuPlayer as { video: HTMLVideoElement }).video;
    return { paused: v.paused, time: v.currentTime };
  });
  expect(after.paused).toBe(true);
  expect(Math.abs(after.time - at)).toBeLessThan(1.5);
});

test('rapid audio switches: only the last pick wins, at the same place, and it keeps playing', async ({ page }) => {
  test.skip(!hasFfmpeg(), 'needs ffmpeg');
  const picks = await startClip(page, 1500);
  const at = await t(page);
  const first = await audioOn(page);
  await pickOtherAudio(page);
  await expect.poll(() => picks.length, { timeout: 5_000 }).toBe(1);
  await pickOtherAudio(page); // back to the first language while the other session is still on its way
  await expect.poll(() => picks.length, { timeout: 10_000 }).toBe(2);
  await expect(page.getByTestId('vp-freeze')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(2000); // a late Spanish answer must not take over
  expect(await audioOn(page)).toBe(first);
  const t1 = await t(page);
  expect(t1).toBeGreaterThan(at - 1.5);
  await expect.poll(() => t(page), { timeout: 20_000 }).toBeGreaterThan(t1 + 0.5);
});

test('audio switch, then a subtitle pick: the subtitle shows on the new session', async ({ page }) => {
  test.skip(!hasFfmpeg(), 'needs ffmpeg');
  const picks = await startClip(page, 200);
  const now = await pickOtherAudio(page);
  await expect.poll(() => picks.length, { timeout: 10_000 }).toBe(1);
  await expect(page.getByTestId('vp-freeze')).toHaveCount(0, { timeout: 30_000 });
  await openPanel(page);
  const subOn = (await page.getByTestId('sub-eng').getAttribute('aria-pressed')) === 'true';
  await page.getByTestId(subOn ? 'sub-off' : 'sub-eng').click();
  await expect
    .poll(() => page.evaluate(() => Array.from(document.querySelector('video')!.textTracks).filter((x) => x.mode === 'showing').length), { timeout: 10_000 })
    .toBe(subOn ? 0 : 1);
  // the subtitle pick kept the new audio and opened no new stream
  expect(await audioOn(page)).toBe(now);
  expect(picks.length).toBe(1);
});
