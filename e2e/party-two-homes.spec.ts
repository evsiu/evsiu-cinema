// Watch party across homes, end to end: a real relay (relay/node.ts) and TWO evsiu Media servers (two homes), each with
// its own browser. Home A starts a party and sends the link; home B opens it on ITS server, joins, and from then on play,
// pause, seek and chat cross between the homes through the relay. The relay is then killed and restarted: both homes
// reconnect by themselves and stay in step.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

const RELAY_PORT = 4341;
const HOMES = [4342, 4343];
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
  for (const port of HOMES) {
    const cache = mkdtempSync(join(tmpdir(), `evsiu-home-${port}-`));
    procs.push(spawn('node', ['server/dist/index.js'], { env: { ...process.env, MODE: 'mock', PORT: String(port), HOST: '127.0.0.1', WEB_DIR: 'dist/web', CACHE_DIR: cache, STATE_DIR: cache, PARTY_RELAY_URL: `ws://127.0.0.1:${RELAY_PORT}` }, stdio: 'ignore' }));
  }
  await up(`http://127.0.0.1:${RELAY_PORT}/`);
  for (const port of HOMES) await up(`http://127.0.0.1:${port}/healthz`);
});
test.afterAll(() => {
  relay?.kill();
  for (const p of procs) p.kill();
});

async function home(browser: Browser, port: number): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1600, height: 900 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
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
  expect(link).toMatch(/\/together\/join#evsiu-party-1\./);
  // the secret part never goes to a server: it's the fragment
  const fragment = link.split('#')[1];

  // home B opens it on ITS OWN server
  await b.goto(`/together/join#${fragment}`);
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
  await b.getByTestId('party-input').fill('popcorn ready?');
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

  await tv.goto(`/together/join#${link.split('#')[1]}`);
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

  // chat from A shows over the TV picture; a reaction from the TV remote shows in A's chat
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-party-chat').click();
  await a.getByTestId('party-input').fill('hello couch');
  await a.getByTestId('party-input').press('Enter');
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'line' && c.text === 'hello couch'), { timeout: 10_000 }).toBe(true);
  await tvEvent(tv, { type: 'party', act: 'react', positionSec: 34, playing: true, emoji: '😂' });
  await expect(a.getByTestId('party-chat')).toContainText('😂', { timeout: 10_000 });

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
  await tv.goto('/settings');
  await tv.getByTestId('setting-party-tv').click();
  await expect(tv.getByTestId('party-tv-code')).toHaveText(/^[A-HJ-NP-Z]{6}$/, { timeout: 15_000 });
  const code = ((await tv.getByTestId('party-tv-code').textContent()) ?? '').trim();

  // the phone: the QR code's link, with the party link pasted
  await phone.goto(`/together/pair?c=${code}`);
  await phone.getByTestId('party-pair-link').fill(link);
  // a wrong code is refused and says so
  await phone.getByTestId('party-pair-code').fill('ZZZZZZ');
  await phone.getByTestId('party-pair-send').click();
  await expect(phone.getByTestId('party-pair-error')).toContainText('No TV');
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
  // chat typed on the phone shows over the TV picture and in A's chat
  await phone.getByTestId('party-input').fill('typed on the phone');
  await phone.getByTestId('party-input').press('Enter');
  await expect.poll(async () => (await tvCommands(tv)).some((c) => c.cmd === 'line' && c.text === 'typed on the phone'), { timeout: 10_000 }).toBe(true);
  await showBar(a);
  await openMore(a);
  await a.getByTestId('vp-party-chat').click();
  await expect(a.getByTestId('party-chat')).toContainText('typed on the phone', { timeout: 10_000 });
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
