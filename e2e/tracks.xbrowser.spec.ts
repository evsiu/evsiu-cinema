// Switching sound and subtitles, checked by what is heard and drawn, not by what the menu says (Edison, 22 Dec: "check if audio switching
// and subtitles work for all devices"; "English subtitles should always be on the top of the list, and audio lists right?").
// The page is the real one against the real server code with fake upstreams (tests/live-fake); the film is a real one with a tone per
// language (tests/helpers/realfilm.ts), so the test listens for the right tone and looks for the drawn letters.
import { expect, test, type Page } from '@playwright/test';
import { hasFfmpeg, realFilm, SUBS, VOICES, type RealFilm } from '../tests/helpers/realfilm';

const LIVE = `http://127.0.0.1:${process.env.E2E_LIVE_PORT ?? 4321}`;
test.skip(!hasFfmpeg, 'needs ffmpeg');
let film: RealFilm | undefined;
let made: boolean | undefined;
test.afterAll(() => film?.close());

/** @param late says of a piece of the film whether the server gives up on it this time (504 audio_timeout) */
async function open(page: Page, late?: (path: string) => boolean | Promise<boolean>) {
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
  // in-app navigation (one document), the way a press on Play moves through the router
  await page.evaluate(() => { history.pushState({}, '', '/play/tmdb-movie-900001?restart=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(0.5);
}
const time = (page: Page) => page.evaluate(() => document.querySelector<HTMLVideoElement>('.vp video')?.currentTime ?? 0);

/** what the player knew at a moment something did not happen, for the error */
const why = (page: Page) => page.evaluate(() => {
  const v = document.querySelector<HTMLVideoElement>('.vp video')!;
  const w = window as unknown as { __said?: string[]; __to?: number };
  return JSON.stringify({ t: v.currentTime, ready: v.readyState, paused: v.paused, seeking: v.seeking, error: v.error?.message, to: w.__to, said: w.__said?.join(' '),
    loaded: Array.from({ length: v.buffered.length }, (_, i) => `${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`).join(' ') });
});
const explain = (page: Page) => async (e: Error) => { throw new Error(`${e.message}\n${await why(page)}`); };
/** the film goes on by itself */
const runsOn = (page: Page, from: number) => expect.poll(() => time(page)).toBeGreaterThan(from + 0.3).catch(explain(page));

/** the jumps the player made (a seek that lands more than 3 s from where the film was), since this was first called */
const jumps = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __jumps?: string[] };
  if (!w.__jumps) {
    const said: string[] = (w.__jumps = []);
    const v = document.querySelector<HTMLVideoElement>('.vp video')!;
    let last = v.currentTime;
    v.addEventListener('seeking', () => { if (Math.abs(v.currentTime - last) > 3) said.push(`${last.toFixed(1)} to ${v.currentTime.toFixed(1)}`); });
    // (a jump is marked at once, its event comes later: a sample in between would hide it)
    setInterval(() => { if (!v.seeking) last = v.currentTime; }, 50);
  }
  return w.__jumps;
});

/** the strongest tone coming out of the player right now, in Hz (0 = silence) */
const heard = (page: Page) => page.evaluate(async () => {
  const w = window as unknown as { __ear?: { ac: AudioContext; an: AnalyserNode; v: HTMLVideoElement } };
  const v = document.querySelector<HTMLVideoElement>('.vp video')!;
  if (w.__ear?.v !== v) {
    const ac = new AudioContext();
    const an = ac.createAnalyser();
    an.fftSize = 8192;
    ac.createMediaElementSource(v).connect(an);
    an.connect(ac.destination);
    w.__ear = { ac, an, v };
  }
  const { ac, an } = w.__ear!;
  await Promise.race([ac.resume(), new Promise((r) => setTimeout(r, 500))]);
  await new Promise((r) => setTimeout(r, 250));
  const f = new Float32Array(an.frequencyBinCount);
  an.getFloatFrequencyData(f);
  let k = 0;
  for (let i = 1; i < f.length; i++) if (f[i]! > f[k]!) k = i;
  return f[k]! < -90 ? 0 : Math.round((k * ac.sampleRate) / an.fftSize);
});
const hears = (page: Page, language: string) => {
  const hz = VOICES.find((v) => v.language === language)!.hz;
  return expect.poll(async () => Math.abs((await heard(page)) - hz) < 15, { timeout: 15_000, message: `${language} (${hz} Hz) is heard` }).toBe(true).catch(explain(page));
};

async function panel(page: Page) {
  const p = page.getByTestId('tracks-panel');
  if (await p.isVisible()) return p;
  await page.evaluate(() => document.querySelector('.vp')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 200, clientY: 200 })));
  if (!(await page.locator('.vp.show').count())) await page.keyboard.press('ArrowDown');
  await page.getByTestId('vp-tracks').click();
  await expect(p).toBeVisible();
  return p;
}
const languages = async (page: Page, subs: boolean) =>
  (await (await panel(page)).locator(subs ? '.vp-opt[data-testid^="sub-"]:not([data-testid="sub-off"])' : '.vp-opt:not([data-testid^="sub-"])').allInnerTexts())
    .map((t) => /English|Portuguese|Japanese|French/.exec(t)?.[0]).filter(Boolean);

test('the sound that is picked is the sound that is heard, English first in both lists', async ({ page, browserName }) => {
  await open(page);
  await jumps(page);
  await hears(page, 'eng');
  expect(await languages(page, false)).toEqual(['English', 'Portuguese', 'Japanese']);
  expect(await languages(page, true)).toEqual(['English', 'French', 'Japanese', 'Portuguese']);
  for (const [name, code] of [['Japanese', 'jpn'], ['Portuguese', 'por'], ['English', 'eng']] as const) {
    const before = await time(page);
    await (await panel(page)).locator('.vp-opt:not([data-testid^="sub-"])').filter({ hasText: name }).first().click();
    await hears(page, code);
    // at the same spot, still running, and English still leads the list
    const after = await time(page);
    expect(after).toBeGreaterThanOrEqual(before - 0.5);
    expect(await jumps(page), 'the player jumped on a switch').toEqual([]);
    // (WebKit on Linux plays sound that goes through Web Audio, as this test's listening does, as fast as it arrives after a switch, so its
    // clock runs ahead with no seek: 22 s once on CI; in a loop here 9 times in 17 switches, and never in 34 without the listening. 23 Dec 2026)
    if (browserName !== 'webkit') expect(after - before).toBeLessThan(15);
    await runsOn(page, after);
    expect((await languages(page, false))[0]).toBe('English');
  }
  // after a jump it is still the picked one
  await page.evaluate(() => { document.querySelector<HTMLVideoElement>('.vp video')!.currentTime = 40; });
  await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(40.5);
  expect((await jumps(page)).length, 'this jump is noticed').toBe(1);
  await hears(page, 'eng');
});

for (const said of [true, false]) test(`a film that stands still with everything loaded starts again by itself, at the same spot${said ? '' : ", also when the browser never said 'play'"}`, async ({ page }) => {
  // (Firefox drops the 'play' event now and then when the stream is attached right after play(); the player then never knew the film had
  // begun: it saved no spot and freed nothing)
  if (!said) await page.addInitScript(() => window.addEventListener('play', (e) => e.stopImmediatePropagation(), true));
  let reports = 0;
  page.on('request', (r) => { if (r.url().includes('/api/playback/report')) reports++; });
  await open(page);
  await expect.poll(() => reports, 'the server hears that the film began').toBeGreaterThan(0);
  await expect.poll(() => time(page)).toBeGreaterThan(2.5).catch(explain(page));
  // the engine's clock stops, as WebKit's did after a language switch, until somebody seeks
  const at = await page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('.vp video')!;
    const t = v.currentTime;
    const said: string[] = ((window as unknown as { __said: string[] }).__said = []);
    const t0 = performance.now();
    for (const e of ['playing', 'waiting', 'stalled', 'pause', 'play', 'seeking', 'seeked']) v.addEventListener(e, () => said.push(`${Math.round(performance.now() - t0)}:${e}`));
    Object.defineProperty(v, 'currentTime', { configurable: true, get: () => t, set: (x: number) => { delete (v as { currentTime?: number }).currentTime; (window as unknown as { __to: number }).__to = x; v.currentTime = x; } });
    return t;
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __to?: number }).__to ?? null), { timeout: 10_000 }).toBe(at).catch(explain(page));
  await runsOn(page, at);
});

/** the text on screen from the browser's own cue drawing */
const cueText = (page: Page) => page.evaluate(() => Array.from(document.querySelector<HTMLVideoElement>('.vp video')!.textTracks).filter((t) => t.mode === 'showing').flatMap((t) => Array.from(t.activeCues ?? []).map((c) => (c as VTTCue).text)).join('|'));
/** how many points of the subtitle canvas are painted */
const painted = (page: Page) => page.evaluate(() => {
  const c = document.querySelector<HTMLCanvasElement>('[data-testid="pgs-canvas"]');
  if (!c || !c.width) return 0;
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
  return n;
});

test('a jump to where the sound is not ready in time: the player asks again and plays there, with sound', async ({ page }) => {
  // the server gives up on a piece after 25 s (504 audio_timeout) and goes on making it: on the real server a jump into a part nobody had
  // played needed 29 s (The Odyssey, 22 Dec 2026)
  let jump = () => {};
  let jumped = false;
  const pressed = new Promise<void>((r) => (jump = r));
  let refused = 0;
  await open(page, async (path) => {
    if (Number(/^a\d\/(\d+)\.m4s$/.exec(path)?.[1] ?? 0) < 8) return false;
    // still being made when the jump comes: that request is dropped by the player
    if (!jumped) return pressed.then(() => true);
    return refused < 2 && !!++refused;
  });
  jumped = true;
  jump();
  await page.evaluate(() => { document.querySelector<HTMLVideoElement>('.vp video')!.currentTime = 40; });
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(40.5).catch(explain(page));
  await hears(page, 'eng');
  await runsOn(page, await time(page));
  expect(refused, 'the sound was refused twice').toBe(2);
});

test('the subtitles that are picked are drawn: text, styled and Blu-ray, at once, and gone when off', async ({ page }) => {
  // (the styled drawing failed once in Safari on CI without a trace, 23 Dec 2026: the error now says what the page did for it)
  const said: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') said.push(m.text()); });
  page.on('pageerror', (e) => said.push(e.message));
  page.on('requestfailed', (r) => said.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (/libass|octopus|whole\.ass/.test(r.url())) said.push(`${r.status()} ${r.url()}`); });
  await open(page);
  const pick = async (id: string) => (await panel(page)).getByTestId(id).click();
  await pick('sub-eng');
  await expect.poll(() => cueText(page), { timeout: 10_000 }).toContain('eng line');
  await pick('sub-por');
  await expect.poll(() => cueText(page), { timeout: 10_000 }).toContain('por line');
  expect(await cueText(page)).not.toContain('eng');
  // Blu-ray pictures: drawn although the whole track never arrives
  await pick('sub-jpn-pgs');
  await expect.poll(() => painted(page), { timeout: 10_000 }).toBeGreaterThan(500);
  expect(await cueText(page)).toBe('');
  // styled: the plain line at once, then the real drawing takes over
  await pick('sub-fre-ass');
  await expect.poll(() => cueText(page), { timeout: 2_800, intervals: [100] }).toContain('Every line on the map');
  await expect(page.getByTestId('pgs-canvas')).toHaveCount(0);
  await expect(page.locator('.vp .libassjs-canvas-parent canvas')).toHaveCount(1, { timeout: 15_000 }).catch(async (e: Error) => { throw new Error(`${e.message}\nplain lines: ${await cueText(page)}\n${said.join('\n')}`); });
  await expect.poll(() => cueText(page)).toBe('');
  await pick('sub-off');
  await expect(page.locator('.vp .libassjs-canvas-parent canvas')).toHaveCount(0);
  expect(await cueText(page)).toBe('');
});

test('styled subtitles whose drawing breaks: the plain lines come back, and it is tried once more', async ({ page }) => {
  // the page itself writes down what is on screen, 20 times a second: the plain lines are back for a few seconds only
  await page.addInitScript(() => {
    const w = window as unknown as { __seen: string[] };
    w.__seen = [];
    const W = window.Worker;
    let n = 0;
    window.Worker = class extends W {
      constructor(u: string | URL, o?: WorkerOptions) {
        super(u, o);
        if (/octopus/.test(String(u)) && !n++) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'lost' })), 300);
      }
    };
    setInterval(() => {
      const v = document.querySelector<HTMLVideoElement>('.vp video');
      if (!v) return;
      const plain = Array.from(v.textTracks).some((t) => t.mode === 'showing' && Array.from(t.activeCues ?? []).some((c) => (c as VTTCue).text.includes('Every line on the map')));
      const now = [document.querySelector('.vp .libassjs-canvas-parent canvas') && 'drawn', plain && 'plain'].filter(Boolean).join('+') || 'nothing';
      if (w.__seen[w.__seen.length - 1]?.split(' ')[0] !== now) w.__seen.push(`${now} ${v.currentTime.toFixed(2)}`);
    }, 50);
  });
  await open(page);
  await expect.poll(() => time(page)).toBeGreaterThan(2.5); // the line is on screen from 2 s
  await (await panel(page)).getByTestId('sub-fre-ass').click();
  const seen = () => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  // drawn, lost, the plain line again, drawn again
  await expect.poll(async () => (await seen()).map((x) => x.split(' ')[0]).filter((x) => x === 'drawn').length, { timeout: 25_000 }).toBe(2).catch(async (e: Error) => { throw new Error(`${e.message}\n${(await seen()).join(', ')}`); });
  const all = (await seen()).map((x) => x.split(' ')[0]!);
  expect(all.slice(all.indexOf('drawn') + 1, all.lastIndexOf('drawn')), (await seen()).join(', ')).toContain('plain');
  await expect.poll(() => cueText(page)).toBe('');
  await expect(page.locator('.vp .libassjs-canvas-parent canvas')).toHaveCount(1);
});
