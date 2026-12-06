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
