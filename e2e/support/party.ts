// Watch party tests: a real relay (relay/node.ts), two evsiu Media servers (two homes) and the browsers and TVs in them.
// Each spec takes its own ports (relay, home A, home B, the stand-in KLIPY), so two specs can run side by side.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { allowClipboard } from './clipboard';

/** a short party link on the test relay, and the code in one (or in a long link's fragment) */
export const SHORT = /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{12}$/;
export const codeOf = (link: string) => (link.includes('#') ? link.split('#')[1] : (link.split('/').pop() ?? ''));

/** starts the relay and both homes for the spec that calls this (once, at its top), and stops them after it */
export function partyHomes(first: number) {
  const RELAY_PORT = first;
  const HOMES = [first + 1, first + 2];
  // a stand-in KLIPY (GIF search) for both homes: its files are on a KLIPY host name, which the browsers' requests for
  // /api/party/gif are answered for by the test (nothing reaches the real KLIPY)
  const KLIPY_PORT = first + 3;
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
  return { HOMES, RELAY_PORT, KLIPY_FILE, klipyHits, up, startRelay, killRelay: () => relay?.kill('SIGKILL') };
}

export async function home(browser: Browser, port: number): Promise<Page> {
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
export const video = (page: Page) =>
  page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video;
    return v ? { t: v.currentTime, paused: v.paused } : null;
  });
export const openMore = async (page: Page) => {
  if (!(await page.getByTestId('vp-more-row').count())) await page.getByTestId('vp-more').click();
};
export const showBar = (page: Page) => page.mouse.move(800, 450 + Math.random() * 40);

// A TV in the party: home B runs the Fire TV / Google TV / Zidoo app (a fake `evsiuNative` shell here, "party:1") whose
// web view opens the home server over plain http, so it has no WebCrypto: the party must still work, through the
// fallback cipher, with the TV's own player driven over the bridge.
export async function tvHome(browser: Browser, port: number): Promise<Page> {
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
export const tvCommands = async (page: Page) => (await page.evaluate(() => (window as unknown as { __party: string[] }).__party)).map((j) => JSON.parse(j) as { cmd: string; text?: string; sec?: number; sys?: boolean });
export const tvEvent = (page: Page, e: object) =>
  page.evaluate((ev) => {
    const w = window as unknown as { __specs: string[]; __evsiuNativeEvent: (j: string) => void };
    const spec = JSON.parse(w.__specs[w.__specs.length - 1]) as { playSessionId: string };
    w.__evsiuNativeEvent(JSON.stringify({ playSessionId: spec.playSessionId, ...ev }));
  }, e);

