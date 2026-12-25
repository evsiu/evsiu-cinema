// Round 2: one version per title, smart start, pre-warming, typeahead and the Apple TV parity features (MockSource, Chromium).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { pickSetting } from './support/settings';

const SHOTS = 'test-results/screens';
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });

async function signIn(page: Page, speed = 6) {
  await page.addInitScript(() => {
    (window as unknown as { __evsiuPrewarm: unknown[] }).__evsiuPrewarm = [];
  });
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const video = (page: Page) =>
  page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video;
    return v ? { t: v.currentTime, paused: v.paused, rate: v.playbackRate, showing: Array.from(v.textTracks).filter((x) => x.mode === 'showing').length } : null;
  });
const waitPlaying = (page: Page, minT = 0.5) => expect.poll(async () => (await video(page))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(minT);
const remoteLog = (page: Page) => page.evaluate(() => ((window as unknown as { __evsiuRemote?: { deviceId: string; action: string }[] }).__evsiuRemote ?? []).map((x) => `${x.deviceId}:${x.action}`));

test.describe.configure({ mode: 'serial' });

test('title page: no Versions / quality lanes anywhere (the app picks the best itself); the "..." menu carries audio + subtitles instead', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await expect(page.getByTestId('lanes')).toHaveCount(0);
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('about-sheet')).toBeVisible();
  await expect(page.getByTestId('lanes')).toHaveCount(0);
  await expect(page.getByTestId('lane-now')).toHaveCount(0);
  await expect(page.getByTestId('lane-best')).toHaveCount(0);
  await expect(page.getByTestId('about-sheet')).not.toContainText('Versions');
  await page.keyboard.press('Escape');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('actions-menu')).toBeVisible();
  await expect(page.getByTestId('actions-menu')).toContainText('Audio language');
  await expect(page.getByTestId('actions-menu')).not.toContainText(/Best quality|Play now|Versions/);
  // one glass sheet, every control on screen at once: nothing scrolls, and it sits inside the TV safe area (6 % / 5 %)
  const box = await page.getByTestId('actions-menu').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { sh: el.scrollHeight, ch: el.clientHeight, l: r.left, t: r.top, r: r.right, b: r.bottom, w: window.innerWidth, h: window.innerHeight };
  });
  expect(box.sh).toBeLessThanOrEqual(box.ch + 1);
  expect(box.l).toBeGreaterThanOrEqual(box.w * 0.06 - 1);
  expect(box.r).toBeLessThanOrEqual(box.w * 0.94 + 1);
  expect(box.t).toBeGreaterThanOrEqual(box.h * 0.05 - 1);
  expect(box.b).toBeLessThanOrEqual(box.h * 0.95 + 1);
  // it opens right next to the "..." button (just above it here), not in the middle of the screen (Edison, 12 Dec)
  const more = (await page.getByTestId('title-actions-more').boundingBox())!;
  expect(more.y - box.b).toBeGreaterThanOrEqual(0);
  expect(more.y - box.b).toBeLessThan(40);
  expect(box.l).toBeLessThan(more.x + more.width / 2);
  expect(box.r).toBeGreaterThan(more.x + more.width / 2);
  for (const id of ['title-audioLang-orig', 'title-subtitleLang-off', 'menu-mylist', 'title-watched', 'title-share', 'rate-down', 'rate-up', 'rate-love', 'actions-close']) await expect(page.getByTestId(id)).toBeInViewport();
  await shot(page, '20-title-menu-1080');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('actions-menu')).toHaveCount(0);
  // collection link
  await page.getByTestId('collection-link').click();
  await expect(page.getByTestId('collection-page')).toContainText('Meridian Cycle');
  await expect(page.getByTestId('collection-page').locator('[data-testid^="card-"]')).toHaveCount(2);
});

test('player: quality-path line + “Why?”, What did they say?, chapters, speed, audio effects, sleep timer, who’s on screen', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await waitPlaying(page);
  await expect(page.getByTestId('quality-path-top')).not.toBeEmpty();
  await openMore(page);
  await page.getByTestId('vp-info').click();
  await expect(page.getByTestId('quality-path')).toHaveText(/·/);
  await page.getByTestId('quality-why').click();
  await expect(page.getByTestId('quality-why-list').locator('li').first()).toBeVisible();
  await shot(page, '22-player-quality-why-1080');
  await page.keyboard.press('Escape');

  await openMore(page);
  await page.getByTestId('vp-chapters').click();
  await page.getByTestId('chapter-3').click(); // "Act two" at 34 s
  await expect.poll(async () => (await video(page))!.t).toBeGreaterThan(33.5);
  const before = (await video(page))!.t;
  await openMore(page);
  await page.getByTestId('vp-wdts').click();
  await expect(page.getByTestId('wdts-status')).toBeVisible();
  const after = (await video(page))!;
  expect(after.t).toBeLessThan(before - 8);
  await expect.poll(async () => (await video(page))!.showing).toBe(1);

  await openMore(page);
  await page.getByTestId('vp-speed').click();
  await page.getByTestId('speed-1.5').click();
  await expect.poll(async () => (await video(page))!.rate).toBe(1.5);
  await page.keyboard.press('Escape');

  await openMore(page);
  await page.getByTestId('vp-audiofx').click();
  await expect(page.getByTestId('audiofx-panel')).toBeVisible();
  await page.getByTestId('fx-dialogue').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuAudio?: { dialogue: boolean; peakGainDb: number } }).__evsiuAudio)).toMatchObject({ dialogue: true, peakGainDb: 7 });
  await page.keyboard.press('Escape');

  await openMore(page);
  await page.getByTestId('vp-sleep').click();
  await page.getByTestId('sleep-15').click();
  await expect(page.getByTestId('sleep-status')).toContainText('Sleep in 1');

  await openMore(page);
  await page.getByTestId('vp-cast').click();
  await expect(page.getByTestId('cast-panel')).toContainText('Who’s on screen');
  await expect(page.getByTestId('cast-0')).toBeVisible();
  await shot(page, '23-player-whos-on-screen-1080');
});

test('smart start: VBR-aware plans — WEB-DL plays at once on 22 Mbps, remux gets a byte-counted head start, slow client gets a choice', async ({ page }) => {
  await signIn(page, 30);
  await page.goto('/settings/demo');
  // Simulated connection: Typical → Evening (22 Mbps Usenet ingest)
  await pickSetting(page, 'mockLine', 'Evening slow (22 Mbps)');
  // regression: the 18 Mbps 4K WEB-DL on a 22 Mbps line used to be pushed to a transcode (1.6× invented peak)
  await page.goto('/play/m-meridian?restart=1');
  await waitPlaying(page);
  expect(await page.evaluate(() => (window as unknown as { __evsiuSmart: { mode: string; bottleneck: string } }).__evsiuSmart)).toMatchObject({ mode: 'now', bottleneck: 'ingest' });

  // a 130 Mbps 8K remux over the same line needs a real head start, counted in bytes cached on the NAS
  await page.goto('/play/m-temple?restart=1');
  const card = page.getByTestId('smart-start');
  await expect(card).toBeVisible();
  // the screen fills the player (a stray position:relative once shrank it to the card's own height: a band across the top of the TV)
  const vh = page.viewportSize()!.height;
  expect((await card.boundingBox())!.height).toBeGreaterThan(vh * 0.95);
  await expect(card).toHaveAttribute('data-bottleneck', 'ingest');
  await expect(page.getByTestId('smart-detail')).toContainText('Arriving from Usenet at 22 Mbps');
  await expect(page.getByTestId('smart-full')).toHaveText('Wait for full quality') // no time estimates in the app;
  await expect(page.getByTestId('smart-lower')).toContainText('Play now at lower quality');
  await shot(page, '24-smart-start-1080');
  await page.getByTestId('smart-full').click();
  await expect(page.getByTestId('player')).toHaveAttribute('data-phase', 'buffering');
  await expect(page.getByTestId('smart-detail')).toContainText(/\d+ of \d+ MB cached\./);
  const w1 = await page.evaluate(() => (window as unknown as { __evsiuWarm: { warmedBytes: number } }).__evsiuWarm.warmedBytes);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuWarm: { warmedBytes: number } }).__evsiuWarm.warmedBytes)).toBeGreaterThan(w1);
  await page.getByTestId('smart-now-anyway').click();
  await waitPlaying(page);

  // Away from home (8 Mbps to this device), in a browser that can't play the film's 4K HEVC: it is re-made for this browser anyway, at the
  // 8 Mbps the link carries, so it starts with no question (a link slower than that: start-skip.xbrowser.spec.ts)
  await page.goto('/settings/demo');
  await pickSetting(page, 'mockLine', 'Away from home (8 Mbps)');
  await page.goto('/play/m-meridian?restart=1');
  await waitPlaying(page);
  await expect(page.getByTestId('smart-start')).toHaveCount(0);
  const path = () => page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { qualityPath?: { line: string } } } }).__evsiuPlayer.session.qualityPath?.line);
  expect(await path()).toMatch(/^Transcoding/);

  // the same link on a device that plays the file as it is: it can't fit this device's buffer → choice, never an automatic transcode
  await page.addInitScript(() => {
    navigator.mediaCapabilities.decodingInfo = async () => ({ supported: true, smooth: true, powerEfficient: true }) as MediaCapabilitiesDecodingInfo;
  });
  await page.goto('/play/m-meridian?restart=1');
  await expect(page.getByTestId('smart-start')).toHaveAttribute('data-mode', 'choice');
  await expect(page.getByTestId('smart-start')).toHaveAttribute('data-bottleneck', 'client');
  await page.getByTestId('smart-lower').click();
  await waitPlaying(page);
  expect(await path()).toMatch(/^Transcoding/);
});

test('subtitles: PGS drawn on a canvas, ASS through libass (wasm), image formats only burned in after a warning', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await waitPlaying(page);
  await page.getByTestId('vp-tracks').click();
  await page.getByTestId('sub-others').click(); // the picture and styled versions are behind it: the list itself has one row a language
  await page.getByTestId('sub-en-pgs').click();
  const canvas = page.locator('[data-testid="pgs-canvas"]');
  await expect(canvas).toHaveCount(1);
  // the cue at 2–14 s is painted (non-transparent pixels where the bitmap is)
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.dataset.cue ?? ''), { timeout: 15_000 }).not.toBe('');
  const painted = await canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  expect(painted).toBeGreaterThan(1000);
  await shot(page, '27-player-pgs-1080');
  // ASS: libass worker + wasm from /libass/, rendering into its own canvas. The tracks panel closes itself after a few idle seconds
  // (painting the PGS cue + the screenshot can take that long on a slow CI runner): open it again if it went
  // (the controls fade with it: a mouse move brings them back; the Language button toggles, so it may take a second press)
  const pick = async (id: string) => {
    await expect(async () => {
      if (await page.getByTestId(id).isVisible()) return;
      await page.mouse.move(400 + Math.random() * 200, 300 + Math.random() * 200);
      await page.getByTestId('vp-tracks').click({ timeout: 2000 });
      await expect(page.getByTestId('sub-off')).toBeVisible({ timeout: 1500 });
      if (!(await page.getByTestId(id).count())) await page.getByTestId('sub-others').click({ timeout: 1500 });
      await expect(page.getByTestId(id)).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 20_000 });
    await page.getByTestId(id).click();
  };
  await pick('sub-en-ass');
  await expect(canvas).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __evsiuAss?: boolean }).__evsiuAss)).toBe(true);
  await expect.poll(() => page.locator('canvas.libassjs-canvas').count(), { timeout: 15_000 }).toBeGreaterThan(0);
  // an image (DVD) track asks before burning in, and says what it costs
  await pick('sub-fr-burn-in');
  await expect(page.getByTestId('burn-in-confirm')).toContainText('paint them into the video');
  await page.getByTestId('burn-in-yes').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { burnedInSubtitles?: boolean; qualityPath?: { line: string } } } }).__evsiuPlayer.session.qualityPath?.line)).toMatch(/subtitles burned in$/);
});

test('no automatic fetch: opening an On-demand title and dwelling on Play request nothing; Play does, and goes straight to Preparing (round 16)', async ({ page }) => {
  await signIn(page);
  const hits: string[] = [];
  page.on('request', (r) => /\/api\/(prewarm|request)\b/.test(r.url()) && hits.push(r.url()));
  await page.goto('/title/movie/m-ashfall');
  await expect(page.getByTestId('title-get')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'))).toBe('title-play');
  await page.keyboard.press('ArrowRight'); // dwell on the next button
  await page.waitForTimeout(1500);
  const log = await page.evaluate(() => (window as unknown as { __evsiuPrewarm?: { titleId: string; result: string }[] }).__evsiuPrewarm ?? []);
  expect(log.filter((x) => x.titleId === 'm-ashfall' && x.result === 'sent')).toHaveLength(0);
  expect(hits).toEqual([]);
  await expect(page.getByTestId('title-page').locator('[data-availability]').first()).toHaveAttribute('data-availability', 'ondemand');
  // Play: the request starts and the Preparing screen shows
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
});

test('search: instant local typeahead, then full results', async ({ page }) => {
  await signIn(page);
  await page.goto('/search');
  const input = page.getByTestId('search-input');
  await input.click();
  const t0 = Date.now();
  await input.pressSequentially('pap');
  await expect(page.getByTestId('typeahead')).toContainText('Paper Lanterns');
  expect(Date.now() - t0).toBeLessThan(2000);
  await input.fill('lantren'); // typo
  await expect(page.getByTestId('typeahead')).toContainText('Paper Lanterns');
  await shot(page, '25-search-typeahead-1080');
  await page.getByTestId('ta-s-lanterns').click();
  await expect(page).toHaveURL(/\/title\/show\/s-lanterns/);
});

test('sports: spoiler-free scores toggle and Multiview with audio following the selected tile', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  // the hub opens on Home now: the event cards with their scores are on the Watch view
  await page.getByTestId('sports-view-watch').click();
  const score = page.locator('[data-testid^="score-"]').first();
  await expect(score).toHaveText('Score hidden');
  await page.getByTestId('spoiler-toggle').click();
  await expect(score).not.toHaveText('Score hidden');
  await page.getByTestId('multiview-open').click();
  const mv = page.getByTestId('multiview');
  await expect(mv).toBeVisible();
  const tiles = mv.locator('[data-testid^="mv-tile-"]');
  const asked = new URL(page.url()).searchParams.get('ids')!.split(',').length;
  expect(asked).toBeGreaterThanOrEqual(2);
  await expect(mv).toHaveAttribute('data-max', '4'); // desktop Chromium
  await expect(tiles).toHaveCount(Math.min(4, asked));
  const muted = () => page.locator('[data-testid="mv-video"]').evaluateAll((vs) => (vs as HTMLVideoElement[]).map((v) => v.muted));
  await expect.poll(muted).toEqual([false, ...Array((await tiles.count()) - 1).fill(true)]);
  await page.keyboard.press('ArrowRight');
  await expect.poll(muted).toEqual([true, false, ...Array((await tiles.count()) - 2).fill(true)]);
  // the audio bar is on screen (it used to sit off the bottom of the fixed grid) and every tile has its own speaker
  const bar = page.getByTestId('mv-audio');
  await expect(bar).toBeInViewport();
  await page.getByTestId('mv-mode-all').click();
  await expect.poll(muted).toEqual(Array(await tiles.count()).fill(false));
  await page.getByTestId('mv-listen-0').click();
  await expect.poll(muted).toEqual([true, ...Array((await tiles.count()) - 1).fill(false)]);
  await page.getByTestId('mv-mute').click();
  await expect.poll(muted).toEqual(Array(await tiles.count()).fill(true));
  await page.getByTestId('mv-mute').click();
  await page.getByTestId('mv-mode-one').click();
  await page.getByTestId('mv-listen-1').click();
  await expect.poll(muted).toEqual([true, false, ...Array((await tiles.count()) - 2).fill(true)]);
  await shot(page, '26-multiview-1080');
});

test('Multiview on a Samsung TV starts with one decoded tile + stills, upgrades to two after the decoder check', async ({ browser }) => {
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36', viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('multiview-open').click();
  const mv = page.getByTestId('multiview');
  await expect(mv).toHaveAttribute('data-max', '2');
  await expect(mv).toHaveAttribute('data-decoders', '1');
  await expect(page.getByTestId('mv-video')).toHaveCount(1);
  await expect(page.getByTestId('mv-still')).toHaveCount(1);
  // the runtime check plays two muted videos at once; Chromium can, so the TV mode upgrades to two live tiles
  await expect(mv).toHaveAttribute('data-decoders', '2', { timeout: 10_000 });
  await expect(page.getByTestId('mv-video')).toHaveCount(2);
  await ctx.close();
});

test('phone as remote + handoff, Watch Together across two tabs, glass lite toggle, mark watched', async ({ page, context }) => {
  await signIn(page);
  await page.goto('/remote');
  await page.getByTestId('remote-dev-dev-s95').click();
  await page.getByTestId('remote-cmd-PlayPause').click();
  await expect.poll(() => remoteLog(page)).toContain('dev-s95:PlayPause');

  // watch party: tab A starts it, tab B joins, A pauses → B pauses
  await page.goto('/play/m-meridian?restart=1');
  await waitPlaying(page);
  await openMore(page);
  await page.getByTestId('vp-together').click();
  await page.getByTestId('together-create').click();
  await expect(page.getByTestId('together-status')).toBeVisible();
  const b = await context.newPage();
  await b.goto('/play/m-meridian?restart=1');
  await waitPlaying(b);
  await openMore(b);
  await b.getByTestId('vp-together').click();
  await b.locator('[data-testid^="together-join-"]').first().click();
  await expect(b.getByTestId('together-status')).toContainText('watch party');
  await page.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(b))!.paused).toBe(true);
  await b.close();

  // send to TV from the player
  await openMore(page);
  await page.getByTestId('vp-send').click();
  await page.getByTestId('send-dev-s95').click();
  await expect.poll(() => remoteLog(page)).toContainEqual(expect.stringMatching(/^dev-s95:handoff:m-meridian@\d+$/));

  await page.goto('/settings/appearance');
  await pickSetting(page, 'glass', 'Lite');
  await expect(page.locator('html')).toHaveClass(/glass-lite/);

  await page.goto('/title/movie/m-temple');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('title-watched').click(); // closes the menu, and a note offers Undo
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-watched')).toHaveAttribute('aria-label', 'Mark as unwatched');
});

async function openMore(page: Page) {
  if (!(await page.getByTestId('vp-more-row').count())) await page.getByTestId('vp-more').click();
}

// 9 Dec 2026 (guest entrance): a watch-party link opens the same title in another tab and joins the party
test('watch-party link: Copy invite link, open it elsewhere, land in the party', async ({ page, context }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await waitPlaying(page);
  await openMore(page);
  await page.getByTestId('vp-together').click();
  await page.getByTestId('together-create').click();
  await expect(page.getByTestId('together-status')).toBeVisible();
  // the panel stays open on the party: its first option makes the link
  if (!(await page.getByTestId('together-link').count())) {
    await openMore(page);
    await page.getByTestId('vp-together').click();
  }
  await page.getByTestId('together-link').click();
  const url = (await page.getByTestId('together-link-url').textContent())?.trim() ?? '';
  expect(url).toContain('/party/');
  const b = await context.newPage();
  await b.goto(url);
  await expect(b).toHaveURL(/\/play\/m-meridian\?party=/);
  await expect(b.getByTestId('together-status')).toContainText('watch party');
  await b.close();
});
