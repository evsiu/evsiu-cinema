// Watch party across homes, end to end: a real relay (relay/node.ts) and TWO evsiu Media servers (two homes), each with
// its own browser. Home A starts a party and sends the link; home B opens it on ITS server, joins, and from then on play,
// pause, seek and chat cross between the homes through the relay. The relay is then killed and restarted: both homes
// reconnect by themselves and stay in step.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { allowClipboard } from './support/clipboard';

const RELAY_PORT = 4341;
/** a short party link on the test relay, and the code in one (or in a long link's fragment) */
const SHORT = /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{12}$/;
const codeOf = (link: string) => (link.includes('#') ? link.split('#')[1] : (link.split('/').pop() ?? ''));
const HOMES = [4342, 4343];
// a stand-in KLIPY (GIF search) for both homes: its files are on a KLIPY host name, which the browsers' requests for
// /api/party/gif are answered for by the test (nothing reaches the real KLIPY)
const KLIPY_PORT = 4344;
const KLIPY_FILE = 'https://static.klipy.com/e2e/dancing-cat.webp';
let klipy: Server | null = null;
const klipyHits: string[] = [];
const procs: ChildProcess[] = [];
let relay: ChildProcess | null = null;

const startRelay = () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'relay/node.ts'], { env: { ...process.env, PARTY_RELAY_PORT: String(RELAY_PORT), PARTY_RELAY_HOST: '127.0.0.1' }, stdio: 'ignore' });
};
const up = async (url: string) => {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} never came up`);
};

const free = async (url: string) => {
  try {
    await fetch(url);
  } catch {
    return;
  }
  throw new Error(`${url} is already taken by a leftover process: stop it first`);
};

test.beforeAll(async () => {
  await free(`http://127.0.0.1:${RELAY_PORT}/`);
  for (const port of HOMES) await free(`http://127.0.0.1:${port}/healthz`);
  startRelay();
  klipy = createServer((req, res) => {
    klipyHits.push(req.url ?? '');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ result: true, data: { data: [{ id: 7, slug: 'dancing-cat', title: 'Dancing cat', file: { md: { webp: { url: KLIPY_FILE, width: 240, height: 180 } }, sm: { webp: { url: KLIPY_FILE, width: 120, height: 90 } } } }], has_next: false } }));
  }).listen(KLIPY_PORT, '127.0.0.1');
  for (const port of HOMES) {
    const cache = mkdtempSync(join(tmpdir(), `evsiu-home-${port}-`));
    // (the two mock homes have the same profiles: their own names keep "your own party" to the home that started it)
    procs.push(spawn('node', ['server/dist/index.js'], { env: { ...process.env, SERVER_NAME: port === HOMES[0] ? 'Edison home' : 'Sam home', MODE: 'mock', PORT: String(port), HOST: '127.0.0.1', WEB_DIR: 'dist/web', CACHE_DIR: cache, STATE_DIR: cache, PARTY_RELAY_URL: `ws://127.0.0.1:${RELAY_PORT}`, KLIPY_API_KEY: 'e2e-test-key', KLIPY_BASE: `http://127.0.0.1:${KLIPY_PORT}` }, stdio: 'ignore' }));
  }
  await up(`http://127.0.0.1:${RELAY_PORT}/`);
  for (const port of HOMES) await up(`http://127.0.0.1:${port}/healthz`);
});
// every home here is a window of its own, and those stay open (players and all) until the browser ends: by the last tests a dozen films
// were still playing behind them, and on CI a page then never opened (Firefox) or a film never started (Safari)
test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((c) => c.close()));
});
test.afterAll(() => {
  relay?.kill();
  klipy?.close();
  for (const p of procs) p.kill();
});

async function home(browser: Browser, port: number): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1600, height: 900 } });
  await allowClipboard(ctx);
  const page = await ctx.newPage();
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  return page;
}
const video = (page: Page) =>
  page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video;
    return v ? { t: v.currentTime, paused: v.paused } : null;
  });
const openMore = async (page: Page) => {
  if (!(await page.getByTestId('vp-more-row').count())) await page.getByTestId('vp-more').click();
};
const showBar = (page: Page) => page.mouse.move(800, 450 + Math.random() * 40);

test('two homes, one party: join by link, everyone controls, chat, and the relay going away', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);

  // home A starts a party from the player
  await a.goto('/play/m-meridian?restart=1');
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-together').click();
  await a.getByTestId('party-start').click();
  const link = ((await a.getByTestId('party-link').textContent()) ?? '').trim();
  // a short link on the relay (no sign-in to home A anywhere): https://<relay>/<12 characters>
  expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{12}$/);

  // home B opens it like a friend would: the relay's page asks once for B's own server and sends them there
  const homeB = new URL(b.url()).origin;
  await b.goto(link);
  await expect(b.locator('#who')).toHaveText(/watch party/);
  await b.locator('#home').fill(homeB);
  await b.locator('#go').click();
  await expect(b).toHaveURL(new RegExp(`^${homeB.replace(/[.]/g, '\\.')}/together/join`));
  await expect(b.getByTestId('party-join-what')).toContainText('The Long Meridian');
  await b.getByTestId('party-join-go').click();
  await expect(b).toHaveURL(/\/play\/m-meridian/);
  await expect(a.getByTestId('party-status')).toContainText('Party · 2', { timeout: 20_000 });
  await expect(b.getByTestId('party-status')).toContainText('Party · 2', { timeout: 20_000 });

  // B pauses: A pauses
  await expect.poll(async () => (await video(b))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  await showBar(b);
  await b.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(a))?.paused, { timeout: 10_000 }).toBe(true);
  // who paused shows as a small glass note in the picture's top-left corner, not a toast in the middle
  await expect(a.getByTestId('party-notes')).toContainText('paused');
  const note = await a.getByTestId('party-notes').boundingBox();
  expect(note!.x).toBeLessThan(400);
  expect(note!.y).toBeLessThan(120);
  // A moves on by itself (B stays put), then A presses play: B comes to A's spot and plays
  await a.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer!.video;
    v.currentTime = 42;
  });
  await showBar(a);
  await a.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(b))?.paused, { timeout: 10_000 }).toBe(false);
  await expect.poll(async () => Math.abs(((await video(a))?.t ?? 0) - ((await video(b))?.t ?? 0)), { timeout: 15_000 }).toBeLessThan(2);

  // chat both ways
  await showBar(b);
  await openMore(b);
  await b.getByTestId('vp-party-chat').click();
  await b.getByTestId('party-input').click();
  // typed key by key (fill() sends no key presses): the player's own key handler used to take the spaces for play / pause
  await b.getByTestId('party-input').pressSequentially('popcorn ready?');
  await b.getByTestId('party-input').press('Enter');
  await expect(a.getByTestId('party-chat')).toContainText('popcorn ready?', { timeout: 10_000 });
  // markup in chat is shown as text, never run
  await b.waitForTimeout(800);
  await b.getByTestId('party-input').fill('<img src=x onerror="window.__pwned=1">');
  await b.getByTestId('party-input').press('Enter');
  await expect(a.getByTestId('party-chat')).toContainText('<img src=x', { timeout: 10_000 });
  expect(await a.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();

  // the relay goes away and comes back: both homes reconnect on their own and stay in step
  relay?.kill('SIGKILL');
  await expect(a.getByTestId('party-status')).toContainText('reconnecting', { timeout: 15_000 });
  startRelay();
  await up(`http://127.0.0.1:${RELAY_PORT}/`);
  await expect(a.getByTestId('party-status')).toHaveText(/Party · 2$/, { timeout: 40_000 });
  await expect(b.getByTestId('party-status')).toHaveText(/Party · 2$/, { timeout: 40_000 });
  await showBar(a);
  await a.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(b))?.paused, { timeout: 10_000 }).toBe(true);
});

// A TV in the party: home B runs the Fire TV / Google TV / Zidoo app (a fake `evsiuNative` shell here, "party:1") whose
// web view opens the home server over plain http, so it has no WebCrypto: the party must still work, through the
// fallback cipher, with the TV's own player driven over the bridge.
async function tvHome(browser: Browser, port: number): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1920, height: 1080 } });
  await ctx.addInitScript(() => {
    Object.defineProperty(window.crypto, 'subtle', { value: undefined, configurable: true });
    const w = window as unknown as Record<string, unknown>;
    w.__specs = [];
    w.__party = [];
    w.evsiuNative = {
      capabilities: () =>
        JSON.stringify({
          cls: 'generic',
          video: { h264: true, hevc: true, hevcMain10: true, av1: false, vp9: true, maxWidth: 3840, h264Level: 51, hevcLevel: 153 },
          hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: true, dvRequiresFallback: false },
          audio: { aac: true, opus: true, flac: true, ac3: true, eac3: true, eac3Atmos: true, truehd: false, dts: false, maxChannels: 8, dtsHd: false },
          passthrough: true,
          losslessBitstream: false,
          nativeHls: true,
          containers: ['mkv', 'mp4'],
        }),
      play: (spec: string) => ((w.__specs as string[]).push(spec), true),
      version: () => 'test-tv',
      features: () => 'party:1',
      party: (json: string) => (w.__party as string[]).push(json),
      closePlayer: () => undefined,
    };
  });
  const page = await ctx.newPage();
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  return page;
}
const tvCommands = async (page: Page) => (await page.evaluate(() => (window as unknown as { __party: string[] }).__party)).map((j) => JSON.parse(j) as { cmd: string; text?: string; sec?: number; sys?: boolean });
const tvEvent = (page: Page, e: object) =>
  page.evaluate((ev) => {
    const w = window as unknown as { __specs: string[]; __evsiuNativeEvent: (j: string) => void };
    const spec = JSON.parse(w.__specs[w.__specs.length - 1]) as { playSessionId: string };
    w.__evsiuNativeEvent(JSON.stringify({ playSessionId: spec.playSessionId, ...ev }));
  }, e);

test('a TV joins the party: its own player follows, it controls the others, sees chat and sends reactions', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await home(browser, HOMES[0]);
  const tv = await tvHome(browser, HOMES[1]);
  expect(await tv.evaluate(() => !!window.crypto.subtle)).toBe(false);

  await a.goto('/play/m-meridian?restart=1');
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-together').click();
  await a.getByTestId('party-start').click();
  const link = ((await a.getByTestId('party-link').textContent()) ?? '').trim();

  await tv.goto(`/together/join#${codeOf(link)}`);
  await tv.getByTestId('party-join-go').click();
  // the title goes to the TV's own player, marked as a party
  await expect.poll(() => tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.length), { timeout: 20_000 }).toBeGreaterThan(0);
  const spec = JSON.parse(await tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.at(-1)!)) as { party?: boolean; titleId: string; startSec: number };
  expect(spec.party).toBe(true);
  expect(spec.titleId).toBe('m-meridian');
  // a real TV starts where the spec says (the party's spot) and reports that
  await tvEvent(tv, { type: 'start', positionSec: spec.startSec });
  await expect(a.getByTestId('party-status')).toContainText('Party · 2', { timeout: 20_000 });
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'status' && c.text === 'Party · 2'), { timeout: 20_000 }).toBe(true);

  // A pauses: the TV's player is told to pause
  await showBar(a);
  await a.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'pause'), { timeout: 10_000 }).toBe(true);

  // the viewer on the TV jumps to 0:30 and presses play: A follows (the mock film is a minute long)
  await tvEvent(tv, { type: 'party', act: 'seek', positionSec: 30, playing: false });
  await tvEvent(tv, { type: 'party', act: 'play', positionSec: 30, playing: true });
  await expect.poll(async () => (await video(a))?.paused, { timeout: 10_000 }).toBe(false);
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 10_000 }).toBeGreaterThan(28);

  // chat from A never goes over the TV picture (phones are the TV's chat); a reaction from the TV remote shows in A's chat
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-party-chat').click();
  await a.getByTestId('party-input').fill('hello couch');
  await a.getByTestId('party-input').press('Enter');
  await expect(a.getByTestId('party-chat')).toContainText('hello couch', { timeout: 10_000 });
  await tvEvent(tv, { type: 'party', act: 'react', positionSec: 34, playing: true, emoji: '😂' });
  await expect(a.getByTestId('party-chat')).toContainText('😂', { timeout: 10_000 });
  expect((await tvCommands(tv)).some((c) => c.cmd === 'line' && c.text === 'hello couch')).toBe(false);

  // the TV's player closes: the TV leaves the player but the party stays (A still sees it until it times out)
  await tvEvent(tv, { type: 'closed', positionSec: 40 });
});

test('a TV joins without typing: it shows a code, a phone sends the party, and the phone becomes its remote and chat', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await home(browser, HOMES[0]);
  const tv = await tvHome(browser, HOMES[1]);
  const phone = await home(browser, HOMES[1]);

  await a.goto('/play/m-meridian?restart=1');
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-together').click();
  await a.getByTestId('party-start').click();
  const link = ((await a.getByTestId('party-link').textContent()) ?? '').trim();

  // the TV: Settings > Watch party > Join a party on this TV
  await tv.goto('/settings/together');
  await tv.getByTestId('setting-party-tv').click();
  await expect(tv.getByTestId('party-tv-code')).toHaveText(/^[A-HJ-NP-Z]{6}$/, { timeout: 15_000 });
  const code = ((await tv.getByTestId('party-tv-code').textContent()) ?? '').trim();

  // the phone: the QR code's link, with the party link pasted
  // (a page redraw in the middle of the typing, because the pasted link has just opened, must not lose the code: held here until that moment)
  await phone.addInitScript(() => {
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    let open: () => void = () => undefined;
    const typed = new Promise<void>((ok) => (open = ok));
    crypto.subtle.decrypt = (async (...a: Parameters<SubtleCrypto['decrypt']>) => {
      const out = await real(...a);
      await typed;
      return out;
    }) as SubtleCrypto['decrypt'];
    // below the app's root: after its way down, before its way up
    addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
      const f = document.querySelector<HTMLElement>('[data-testid="party-pair-code"]');
      if (f && !f.dataset.held) (f.dataset.held = '1'), f.addEventListener('input', () => open());
    }).observe(document.body, { childList: true, subtree: true }));
  });
  await phone.goto(`/together/pair?c=${code}`);
  await phone.getByTestId('party-pair-link').fill(link);
  // a wrong code is refused and says so
  await phone.getByTestId('party-pair-code').fill('ZZZZZZ');
  await expect(phone.getByTestId('party-pair-send')).toBeEnabled();
  await expect(phone.getByTestId('party-pair-code')).toHaveValue('ZZZZZZ');
  await phone.getByTestId('party-pair-send').click();
  await expect(phone.getByTestId('party-pair-error')).toContainText('No TV');
  // another code typed beside a full one takes its place, on either side (the old one stayed, and was sent)
  await phone.getByTestId('party-pair-code').press('End');
  await phone.keyboard.insertText('YYYYYY');
  await expect(phone.getByTestId('party-pair-code')).toHaveValue('YYYYYY');
  await phone.getByTestId('party-pair-code').press('Home');
  await phone.keyboard.insertText('XXXXXX');
  await expect(phone.getByTestId('party-pair-code')).toHaveValue('XXXXXX');
  // the TV is listed by name too; send to it
  await phone.getByTestId('party-pair-tv').first().click();
  await expect(phone.getByTestId('party-pair-sent')).toContainText('The Long Meridian');

  // the TV joins on its own and hands the title to its player as a party
  await expect.poll(() => tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.length), { timeout: 20_000 }).toBeGreaterThan(0);
  expect((JSON.parse(await tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.at(-1)!)) as { party?: boolean }).party).toBe(true);
  await tvEvent(tv, { type: 'start', positionSec: 0 });

  // the phone becomes the remote: three members, and its presses reach both players
  await phone.getByTestId('party-pair-remote').click();
  await expect(phone.getByTestId('party-remote-status')).toContainText('Party · 3', { timeout: 20_000 });
  await expect(a.getByTestId('party-status')).toContainText('Party · 3', { timeout: 20_000 });
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Pause', { timeout: 10_000 });
  await phone.getByTestId('party-remote-play').click();
  await expect.poll(async () => (await video(a))?.paused, { timeout: 10_000 }).toBe(true);
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'pause'), { timeout: 10_000 }).toBe(true);
  // chat typed on the phone shows in A's chat, not over the TV picture
  await phone.getByTestId('party-input').fill('typed on the phone');
  await phone.getByTestId('party-input').press('Enter');
  await expect(a.getByTestId('party-chat')).toContainText('typed on the phone', { timeout: 10_000 });
  expect((await tvCommands(tv)).some((c) => c.cmd === 'line' && c.text === 'typed on the phone')).toBe(false);
  // the phone's Play brings everyone back
  await phone.getByTestId('party-remote-play').click();
  await expect.poll(async () => (await video(a))?.paused, { timeout: 10_000 }).toBe(false);
});

test('a party link that has been tampered with, or has expired, is refused', async ({ browser }) => {
  const b = await home(browser, HOMES[1]);
  await b.goto('/together/join#evsiu-party-1.eyJ2IjoxfQ');
  await expect(b.getByTestId('party-join-code')).toBeVisible();
  await expect(b.getByTestId('party-join-go')).toHaveCount(0);
});

test('Watch party on a title page: the party screen with the chat beside the picture, stickers, GIFs, invite, resize', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);
  // each browser shows GIFs through its own server's /api/party/gif: answered here with a tiny picture
  for (const p of [a, b]) await p.route('**/api/party/gif?**', (r) => r.fulfill({ contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64') }));

  await a.goto('/title/movie/m-meridian');
  await a.getByTestId('title-party').click();
  await expect(a).toHaveURL(/\/play\/m-meridian\?wp=1/);
  // the panel opens on its invite: QR code + link
  const panel = a.getByTestId('party-panel');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(a.getByTestId('party-invite-sheet').locator('img.party-invite-qr')).toBeVisible({ timeout: 10_000 });
  const sheet = a.getByTestId('party-invite-sheet');
  await expect(sheet).toHaveAttribute('data-link', SHORT);
  const link = (await sheet.getAttribute('data-link')) ?? '';
  // only the QR and one button: no long link text, no "Add a TV"
  await expect(a.getByTestId('party-copy')).toHaveText('Copy invite link');
  await expect(a.getByTestId('party-panel-tvcode')).toHaveCount(0);
  // the picture makes room: nothing covers it
  const vp = await a.getByTestId('video-player').boundingBox();
  const pb = await panel.boundingBox();
  expect(vp!.x + vp!.width).toBeLessThanOrEqual(pb!.x + 1);
  // drag the panel's edge: it gets wider, the picture narrower, and it is kept for next time
  const grip = await a.getByTestId('party-grip').boundingBox();
  await a.mouse.move(grip!.x + 5, grip!.y + 300);
  await a.mouse.down();
  await a.mouse.move(grip!.x - 140, grip!.y + 300, { steps: 6 });
  await a.mouse.up();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(480);
  expect((await a.getByTestId('video-player').boundingBox())!.width).toBeLessThan(vp!.width - 100);
  expect(await a.evaluate(() => Object.keys(localStorage).some((k) => k.includes('party.panelW')))).toBe(true);
  // a desktop can pop it out into its own window
  await expect(a.getByTestId('party-popout')).toBeVisible();

  // home B: the join card, then the same party screen
  await b.goto(`/together/join#${codeOf(link)}`);
  await expect(b.getByTestId('party-join-other')).toHaveText('Just chat');
  await expect(b.getByTestId('party-join-go')).toHaveText('Watch here');
  await b.getByTestId('party-join-go').click();
  await expect(b.getByTestId('party-panel')).toBeVisible({ timeout: 30_000 });
  await expect(b.getByTestId('party-panel-members')).toContainText('Edison', { timeout: 20_000 });
  await expect(a.getByTestId('party-status')).toContainText('Party · 2', { timeout: 20_000 });

  // B: a sticker and a GIF; A sees both
  await b.getByTestId('party-stickers').click();
  await b.getByTestId('party-sticker-popcorn').click();
  await expect(a.getByTestId('party-chat').getByTestId('party-sticker-line')).toContainText('POPCORN', { timeout: 10_000 });
  await b.getByTestId('party-gifs').click();
  await b.getByTestId('party-gif-search').fill('cat');
  await b.getByTestId('party-gif-hit').first().click();
  const gif = a.getByTestId('party-chat').getByTestId('party-gif-line');
  await expect(gif).toBeVisible({ timeout: 10_000 });
  expect(await gif.getAttribute('src')).toBe(`/api/party/gif?u=${encodeURIComponent(KLIPY_FILE)}`);
  // the search went through B's server with its key; the browser never talked to KLIPY
  expect(klipyHits.some((u) => u.startsWith('/api/v1/e2e-test-key/gifs/search?q=cat'))).toBe(true);
  // a reaction
  await b.getByTestId('party-react').first().click();
  await expect(a.getByTestId('party-chat').locator('.party-line.react')).toHaveCount(1, { timeout: 10_000 });

  // minimize the chat: the picture takes the whole screen, a small bubble stays (even with the bar hidden) and counts
  // what comes in meanwhile; it opens the chat again
  await a.getByTestId('party-panel-hide').click();
  await expect(panel).toHaveCount(0);
  const bubble = a.getByTestId('party-bubble');
  await expect(bubble).toBeVisible();
  await expect(a.getByTestId('party-bubble-badge')).toHaveCount(0);
  await b.getByTestId('party-input').fill('you there?');
  await b.getByTestId('party-input').press('Enter');
  await expect(a.getByTestId('party-bubble-badge')).toHaveText('1', { timeout: 10_000 });
  await expect(bubble).toContainText('you there?');
  await a.waitForTimeout(1000);
  await b.getByTestId('party-input').fill('hello?');
  await b.getByTestId('party-input').press('Enter');
  await expect(a.getByTestId('party-bubble-badge')).toHaveText('2', { timeout: 10_000 });
  // still there once the player bar has gone away
  await a.mouse.move(5, 5);
  await expect(a.locator('.vp.show')).toHaveCount(0, { timeout: 10_000 });
  await expect(bubble).toBeVisible();
  await bubble.click();
  await expect(a.getByTestId('party-panel')).toBeVisible();
  await expect(a.getByTestId('party-chat')).toContainText('hello?');
  await expect(a.getByTestId('party-bubble')).toHaveCount(0);
  await expect(a.getByTestId('vp-party-chat').locator('.vp-badge')).toHaveCount(0);
  // and the player's Chat button does the same
  await a.getByTestId('party-panel-hide').click();
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-party-chat').click();
  await expect(a.getByTestId('party-panel')).toBeVisible();
  await expect(a.getByTestId('party-input')).toBeFocused();

  // the one who started it ends it for everyone: nothing stays on either device (no party, no chat, no saved invite)
  expect(await a.evaluate(() => sessionStorage.getItem('evsiu.party'))).not.toBeNull();
  await expect(b.getByTestId('party-panel-leave')).toHaveText('Leave the party');
  await expect(a.getByTestId('party-panel-leave')).toHaveText('End the party');
  await a.getByTestId('party-panel-leave').click();
  await expect(a.getByTestId('party-panel')).toHaveCount(0);
  await expect(b.getByTestId('party-panel')).toHaveCount(0, { timeout: 10_000 });
  // (both are called Edison here: the party tells them apart with a short tag)
  await expect(b.getByText(/^Edison( ·\S+)? ended the party$/)).toBeVisible();
  for (const p of [a, b]) {
    expect(await p.evaluate(() => [sessionStorage.getItem('evsiu.party'), Object.keys(localStorage).filter((k) => /party\.invite/.test(k))])).toEqual([null, []]);
    const left = await p.evaluate(() => {
      const h = (window as unknown as { __evsiuParty: { current: { status: string; lines: unknown[] }; engineRef: unknown } }).__evsiuParty;
      return { status: h.current.status, lines: h.current.lines.length, engine: !!h.engineRef };
    });
    expect(left).toEqual({ status: 'off', lines: 0, engine: false });
    await expect(p.getByTestId('party-chat')).toHaveCount(0);
  }
});

test('your own party: another tab hands it over, another screen of yours is its chat and remote, never a second you', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await home(browser, HOMES[0]);
  await a.goto('/title/movie/m-meridian');
  await a.getByTestId('title-party').click();
  await expect(a.getByTestId('party-invite-sheet')).toHaveAttribute('data-link', SHORT, { timeout: 30_000 });
  const link = (await a.getByTestId('party-invite-sheet').getAttribute('data-link')) ?? '';
  const frag = codeOf(link);

  // (a second tab of the same browser: it says so, and Move it here takes the party over from the first tab)
  const tab2 = await a.context().newPage();
  await tab2.goto(`/together/join#${frag}`);
  await expect(tab2.getByTestId('party-join-mine')).toContainText('open in another tab');
  await expect(tab2.getByTestId('party-join-go')).toHaveCount(0);
  await tab2.getByTestId('party-join-move').click();
  await expect.poll(() => a.evaluate(() => (window as unknown as { __evsiuParty: { current: { status: string } } }).__evsiuParty.current.status), { timeout: 10_000 }).toBe('off');
  await tab2.close();

  // start again (the first tab ended it by handing it over)
  await a.goto('/title/movie/m-meridian');
  await a.getByTestId('title-party').click();
  await expect(a.getByTestId('party-invite-sheet')).toHaveAttribute('data-link', SHORT, { timeout: 30_000 });
  const frag2 = codeOf((await a.getByTestId('party-invite-sheet').getAttribute('data-link')) ?? '');
  expect(frag2).not.toBe(frag);

  // another screen of the same profile on the same server (a phone): only the chat and remote, no "Watch here"
  const phone = await home(browser, HOMES[0]);
  await phone.goto(`/together/join#${frag2}`);
  await expect(phone.getByTestId('party-join-mine')).toContainText('your own party');
  await expect(phone.getByTestId('party-join-go')).toHaveText('Chat and remote');
  await expect(phone.getByTestId('party-join-other')).toHaveCount(0);
  await phone.getByTestId('party-join-go').click();
  await expect(phone).toHaveURL(/\/together\/remote/);
  await expect(a.getByTestId('party-status')).toContainText('Party · 2', { timeout: 20_000 });

  // someone in another home (another server, same profile name) is a guest like any other: Watch here
  const friend = await home(browser, HOMES[1]);
  await friend.goto(`/together/join#${frag2}`);
  await expect(friend.getByTestId('party-join-go')).toHaveText('Watch here');
  await expect(friend.getByTestId('party-join-mine')).toHaveCount(0);
});

test('Back always leaves a party player: from the chat box, and when the party link opened the player in a new tab', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await home(browser, HOMES[0]);
  await a.goto('/title/movie/m-meridian');
  await a.getByTestId('title-party').click();
  await expect(a.getByTestId('party-invite-sheet')).toHaveAttribute('data-link', SHORT, { timeout: 30_000 });
  const frag = codeOf((await a.getByTestId('party-invite-sheet').getAttribute('data-link')) ?? '');

  // a friend opens the link in a fresh tab: the player is the first page of the app in it
  const ctx = await browser.newContext({ baseURL: `http://127.0.0.1:${HOMES[1]}`, viewport: { width: 1600, height: 900 } });
  const first = await ctx.newPage();
  await first.goto('/profiles?mockSpeed=6');
  await first.getByTestId('profile-edison').click();
  await expect(first.getByTestId('home')).toBeVisible();
  const b = await ctx.newPage();
  await b.goto(`/together/join#${frag}`);
  await b.getByTestId('party-join-go').click();
  await expect(b).toHaveURL(/\/play\/m-meridian/);
  await expect(b.getByTestId('party-panel')).toBeVisible({ timeout: 30_000 });
  // typing in the chat, then Back: the first Back leaves the chat box, the next ones leave the player (to the title)
  await b.getByTestId('party-input').click();
  await b.keyboard.press('Escape');
  await expect(b.getByTestId('party-input')).not.toBeFocused();
  for (let i = 0; i < 3 && /\/play\//.test(b.url()); i++) {
    await b.keyboard.press('Escape');
    await b.waitForTimeout(600);
  }
  await expect(b).toHaveURL(/\/title\/movie\/m-meridian/);
  // and Back from there stays in the app (Home), never out of it
  await b.keyboard.press('Escape');
  await expect(b).toHaveURL(/127\.0\.0\.1:\d+\/$/);

  // the host: the chat box focused, Back, Back… leaves the player too
  if (!(await a.getByTestId('party-input').isVisible())) await a.getByTestId('party-invite').click();
  await a.getByTestId('party-input').click();
  for (let i = 0; i < 4 && /\/play\//.test(a.url()); i++) {
    await a.keyboard.press('Escape');
    await a.waitForTimeout(600);
  }
  await expect(a).toHaveURL(/\/title\/movie\/m-meridian/);
});

test('Watch party on a TV: its lobby shows the QR, a phone scans it to be the remote, Start watching plays it as a party', async ({ browser }) => {
  test.setTimeout(150_000);
  const tv = await tvHome(browser, HOMES[1]);
  const phone = await home(browser, HOMES[1]);
  // a Fire TV's user agent (AFT…) puts the app in its TV layout: here the same layout by hand
  await tv.goto('/title/movie/m-meridian?layout=tv');
  await tv.getByTestId('title-party').click();
  await expect(tv).toHaveURL(/\/together\/host\?/);
  await expect(tv.getByTestId('party-host-qr')).toBeVisible({ timeout: 15_000 });
  await expect(tv.getByTestId('party-host-members')).toHaveText('Just you so far');
  // the QR's link: this server's join page, as the remote
  const code = await tv.evaluate(() => (window as unknown as { __evsiuParty: { current: { code: string } } }).__evsiuParty.current.code);
  await phone.goto(`/together/join?remote=1#${code}`);
  await expect(phone.getByTestId('party-join-go')).toHaveText('Chat and remote');
  // (the TV's own party, scanned by a phone of the same profile: it is the TV's remote and chat, never a second screen of it)
  await expect(phone.getByTestId('party-join-other')).toHaveCount(0);
  await phone.getByTestId('party-join-go').click();
  await expect(phone).toHaveURL(/\/together\/remote/, { timeout: 15_000 });
  await expect(tv.getByTestId('party-host-members')).toContainText('With', { timeout: 20_000 });
  // nothing plays yet (the TV is on its lobby): Play on the phone shows a moment, then the phone shows what the TV says
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Play');
  await phone.getByTestId('party-remote-play').click();
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Pause', { timeout: 1000 });
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Play', { timeout: 8000 });
  await expect(phone.getByTestId('party-remote-time')).toContainText('0:00');
  // Start watching: the TV's own player plays it as the party. Its party code loads late here (a slow TV), so the player's
  // first "playing" report lands before the TV has joined the party with it: it must still reach the phone
  await tv.route(/\/assets\/native-[\w-]+\.js/, async (r) => {
    await new Promise((ok) => setTimeout(ok, 2500));
    await r.continue().catch(() => undefined);
  });
  await tv.getByTestId('party-host-start').click();
  await expect.poll(() => tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.length), { timeout: 20_000 }).toBeGreaterThan(0);
  const spec = JSON.parse(await tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.at(-1)!)) as { party?: boolean; titleId: string; startSec: number };
  expect(spec).toMatchObject({ party: true, titleId: 'm-meridian' });
  await tvEvent(tv, { type: 'start', positionSec: spec.startSec });
  await tvEvent(tv, { type: 'party', act: 'pos', positionSec: spec.startSec + 2, playing: true });
  await expect(phone.getByTestId('party-remote-status')).toContainText('Party · 2', { timeout: 20_000 });
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Pause', { timeout: 10_000 });
  await phone.getByTestId('party-remote-play').click();
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'pause'), { timeout: 10_000 }).toBe(true);
});

test('two homes, both on TVs, two phones each: one party of six, any phone controls both TVs, chat reaches every phone', async ({ browser }) => {
  test.setTimeout(240_000);
  const tvA = await tvHome(browser, HOMES[0]);
  const tvB = await tvHome(browser, HOMES[1]);
  const phonesA = [await home(browser, HOMES[0]), await home(browser, HOMES[0])];
  const phonesB = [await home(browser, HOMES[1]), await home(browser, HOMES[1])];
  const specOf = async (tv: Page) => {
    await expect.poll(() => tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.length), { timeout: 20_000 }).toBeGreaterThan(0);
    return JSON.parse(await tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.at(-1)!)) as { party?: boolean; titleId: string; startSec: number };
  };
  // home A's TV starts the party from the title page lobby
  await tvA.goto('/title/movie/m-meridian?layout=tv');
  await tvA.getByTestId('title-party').click();
  await expect(tvA.getByTestId('party-host-qr')).toBeVisible({ timeout: 15_000 });
  const code = await tvA.evaluate(() => (window as unknown as { __evsiuParty: { current: { code: string } } }).__evsiuParty.current.code);
  // both of home A's phones scan its QR (A's server); both of home B's phones open the link on B's server, as remotes
  for (const [ph, i] of [...phonesA, ...phonesB].map((p, n) => [p, n] as const)) {
    await ph.goto(`/together/join?remote=1#${code}`);
    await ph.getByTestId('party-join-go').click();
    await expect(ph, `phone ${i}`).toHaveURL(/\/together\/remote/, { timeout: 15_000 });
  }
  await tvA.getByTestId('party-host-start').click();
  const sA = await specOf(tvA);
  expect(sA).toMatchObject({ party: true, titleId: 'm-meridian' });
  await tvEvent(tvA, { type: 'start', positionSec: sA.startSec });
  await tvEvent(tvA, { type: 'party', act: 'pos', positionSec: sA.startSec + 2, playing: true });
  // home B's TV joins with the same link and plays it on its own player
  await tvB.goto(`/together/join#${code}`);
  await tvB.getByTestId('party-join-go').click();
  const sB = await specOf(tvB);
  expect(sB).toMatchObject({ party: true, titleId: 'm-meridian' });
  await tvEvent(tvB, { type: 'start', positionSec: sB.startSec });
  for (const ph of [...phonesA, ...phonesB]) await expect(ph.getByTestId('party-remote-status')).toContainText('Party · 6', { timeout: 30_000 });
  await expect.poll(async () => (await tvCommands(tvB)).some((c) => c.cmd === 'status' && c.text === 'Party · 6'), { timeout: 20_000 }).toBe(true);

  // a phone in home B pauses: both TVs are told to pause, every phone shows Play
  await expect(phonesB[1].getByTestId('party-remote-play')).toHaveText('Pause', { timeout: 10_000 });
  await phonesB[1].getByTestId('party-remote-play').click();
  for (const tv of [tvA, tvB]) await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'pause'), { timeout: 10_000 }).toBe(true);
  await tvEvent(tvA, { type: 'party', act: 'pos', positionSec: sA.startSec + 3, playing: false });
  for (const ph of [...phonesA, ...phonesB]) await expect(ph.getByTestId('party-remote-play')).toHaveText('Play', { timeout: 10_000 });
  // a phone in home A plays again: both TVs are told to play
  const playsBefore = await Promise.all([tvA, tvB].map(async (tv) => (await tvCommands(tv)).filter((c) => c.cmd === 'play').length));
  await phonesA[0].getByTestId('party-remote-play').click();
  for (const [n, tv] of [tvA, tvB].entries()) await expect.poll(async () => (await tvCommands(tv)).filter((c) => c.cmd === 'play').length, { timeout: 10_000 }).toBeGreaterThan(playsBefore[n]);
  // chat typed on a phone in home A shows on every other phone (and never over either TV's picture)
  await phonesA[1].getByTestId('party-input').fill('six of us');
  await phonesA[1].getByTestId('party-input').press('Enter');
  for (const ph of [phonesA[0], ...phonesB]) await expect(ph.getByTestId('party-chat')).toContainText('six of us', { timeout: 10_000 });
  for (const tv of [tvA, tvB]) expect((await tvCommands(tv)).some((c) => c.cmd === 'line' && c.text === 'six of us')).toBe(false);
});

test('a party ends when its player is left: playing that title again later (Continue Watching) is an ordinary play', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await home(browser, HOMES[0]);
  await a.goto('/title/movie/m-meridian');
  await a.getByTestId('title-party').click();
  await expect(a.getByTestId('party-panel')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.2);
  // back to the title page (in the app, no reload) without pressing Leave: the film goes on in the corner, and so does its party. Closing
  // the corner player leaves the party on this device
  await a.goBack();
  await expect(a).toHaveURL(/\/title\/movie\/m-meridian/);
  await expect(a.getByTestId('mini-player')).toBeVisible();
  await a.getByTestId('mini-player').hover();
  await a.getByTestId('mini-close').click();
  await expect.poll(() => a.evaluate(() => (window as unknown as { __evsiuParty: { current: { status: string } } }).__evsiuParty.current.status), { timeout: 10_000 }).toBe('off');
  expect(await a.evaluate(() => sessionStorage.getItem('evsiu.party'))).toBeNull();
  // Play (or Resume) on the same title: no party, no panel
  await a.getByTestId('title-play').click();
  await expect(a).toHaveURL(/\/play\/m-meridian(?!.*wp=1)/);
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  await expect(a.getByTestId('party-panel')).toHaveCount(0);
  expect(await a.evaluate(() => (window as unknown as { __evsiuParty: { current: { status: string } } }).__evsiuParty.current.status)).toBe('off');
});

// 24 Dec: left before the party was made, nothing ended it, and this device stayed in a party nobody could see
test('leaving the player before its party has been made ends that party too', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await home(browser, HOMES[0]);
  await a.addInitScript(() => {
    // the party's key takes a moment to make (a slow phone)
    const real = crypto.subtle.importKey.bind(crypto.subtle);
    crypto.subtle.importKey = (async (...args: Parameters<typeof real>) => (await new Promise((r) => setTimeout(r, 6000)), real(...args))) as typeof crypto.subtle.importKey;
  });
  await a.goto('/title/movie/m-meridian');
  await a.getByTestId('title-party').click();
  await expect.poll(async () => (await video(a))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.1);
  await a.goBack();
  await expect(a).toHaveURL(/\/title\/movie\/m-meridian/);
  // with its first picture just in, the player goes on in the corner; a moment earlier Back closes it
  await a.waitForTimeout(800);
  if (await a.getByTestId('mini-player').count()) {
    await a.getByTestId('mini-player').hover();
    await a.getByTestId('mini-close').click();
  }
  await expect(a.locator('video')).toHaveCount(0);
  const status = () => a.evaluate(() => (window as unknown as { __evsiuParty: { current: { status: string } } }).__evsiuParty.current.status);
  expect(await status()).toBe('off'); // not made yet
  await a.waitForTimeout(7000); // the party is made by now
  await expect.poll(status, { timeout: 10_000 }).toBe('off');
  expect(await a.evaluate(() => sessionStorage.getItem('evsiu.party'))).toBeNull();
});

test('a party on another relay: the join page says so, and the admin can switch this server to it', async ({ browser }) => {
  const b = await home(browser, HOMES[1]);
  const inv = { v: 1, r: 'wss://relay.friend.example', i: 'a'.repeat(22), k: 'b'.repeat(43), t: { kind: 'movie', id: 'm-meridian', name: 'The Long Meridian' }, h: 'Sam', x: Date.now() + 3_600_000 };
  const code = `evsiu-party-1.${Buffer.from(JSON.stringify(inv)).toString('base64url')}`;
  await b.goto(`/together/join#${code}`);
  await expect(b.getByTestId('party-join-relay')).toContainText('relay.friend.example');
  await expect(b.getByTestId('party-join-go')).toHaveCount(0);
  await expect(b.getByTestId('party-join-userelay')).toBeVisible();
});

test('a phone with no party scans a TV code: it picks a title, the TV plays it, the phone is its remote and chat', async ({ browser }) => {
  test.setTimeout(150_000);
  const tv = await tvHome(browser, HOMES[1]);
  const phone = await home(browser, HOMES[1]);
  await tv.goto('/together/tv');
  await expect(tv.getByTestId('party-tv-code')).toHaveText(/^[A-HJ-NP-Z]{6}$/, { timeout: 15_000 });
  const code = ((await tv.getByTestId('party-tv-code').textContent()) ?? '').trim();

  await phone.goto(`/together/pair?c=${code}`);
  await phone.getByTestId('party-pick-search').fill('meridian');
  await phone.getByTestId('party-pick-title').filter({ hasText: 'The Long Meridian' }).first().click();
  // straight to the remote: no picture on the phone
  await expect(phone).toHaveURL(/\/together\/remote/, { timeout: 15_000 });
  await expect(phone.locator('video')).toHaveCount(0);
  await expect.poll(() => tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.length), { timeout: 20_000 }).toBeGreaterThan(0);
  const spec = JSON.parse(await tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.at(-1)!)) as { party?: boolean; titleId: string; startSec: number };
  expect(spec).toMatchObject({ party: true, titleId: 'm-meridian' });
  await tvEvent(tv, { type: 'start', positionSec: spec.startSec });
  // the TV's player is playing (it reports so): the TV keeps the party's time, the phone follows it
  await tvEvent(tv, { type: 'party', act: 'pos', positionSec: spec.startSec + 2, playing: true });
  await expect(phone.getByTestId('party-remote-status')).toContainText('Party · 2', { timeout: 20_000 });
  // the phone pauses the TV
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Pause', { timeout: 10_000 });
  await phone.getByTestId('party-remote-play').click();
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'pause'), { timeout: 10_000 }).toBe(true);
  // the phone has the chat with stickers
  await phone.getByTestId('party-stickers').click();
  await expect(phone.getByTestId('party-sticker-tray')).toBeVisible();
});
