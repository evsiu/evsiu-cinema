import type { Page } from '@playwright/test';

/**
 * Back (Escape) out of the player. While it plays with its bar on screen, the first Back only hides the bar (Apple TV behaviour,
 * Player.tsx useBackHandler); the next one leaves. Presses until the URL is no longer /play/ (at most 3 presses).
 */
export async function leavePlayer(page: Page): Promise<void> {
  for (let i = 0; i < 3 && /\/play\//.test(page.url()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForURL((u) => !/\/play\//.test(u.pathname), { timeout: 400 }).catch(() => undefined);
  }
}

/**
 * Wait until the page's <video> has played past `minSec`. On timeout it fails with the video's state and what the
 * player shows (CI runs can't hand back traces, so the failure message carries the evidence).
 */
export async function waitForPlayback(page: Page, minSec: number, timeout = 20_000): Promise<void> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const t = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0).catch(() => 0);
    if (t > minSec) return;
    await page.waitForTimeout(200);
  }
  const state = await page.evaluate(() => {
    const v = document.querySelector('video');
    const ids = [...document.querySelectorAll('[data-testid]')]
      .filter((e) => (e as HTMLElement).offsetParent !== null)
      .map((e) => e.getAttribute('data-testid'))
      .slice(0, 40);
    return {
      url: location.pathname + location.search,
      videos: document.querySelectorAll('video').length,
      video: v && {
        src: v.currentSrc || v.src, t: v.currentTime, paused: v.paused, muted: v.muted, ready: v.readyState, net: v.networkState,
        err: v.error && `${v.error.code} ${v.error.message}`, buffered: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
      },
      ids,
      text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 400),
    };
  });
  throw new Error(`video never played past ${minSec}s in ${timeout} ms: ${JSON.stringify(state)}`);
}
