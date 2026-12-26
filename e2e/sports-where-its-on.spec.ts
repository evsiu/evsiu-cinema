// Every place Sports shows a game says where it is on (25 Dec 2026, Edison picked "Names only": the name, no button that opens the other app).
// Checked on a TV, a desktop and a phone, with room for the words (no cut-off, nothing past the page's edge). SHOTS=<dir> also saves pictures.
import { expect, test, type Page } from '@playwright/test';
import { go, pinSportsClock, signIn, VPS } from './support/sportsLayout';

test.beforeEach(async ({ context }) => { await pinSportsClock(context); });

const NET = /ESPN|ABC|TNT|NBC|Peacock|Apple TV|Paramount\+/;
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };

for (const vp of VPS.filter((v) => ['tv1080', 'desk1080', 'phone'].includes(v.name))) {
  test(`a game says where it is on: ${vp.name}`, async ({ page }) => {
    await signIn(page, vp);
    await go(page, '/sports', vp);
    const cards = page.locator('.b3-card .b3-on');
    await expect(cards.first()).toHaveText(NET);
    expect(await cards.evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent))).toEqual([]);
    await cards.first().scrollIntoViewIfNeeded();
    await shot(page, `${vp.name}-home`);

    // a game not started yet, from its team's schedule: the row and the "Next game" card
    await go(page, '/sports/team/nba/BOS', vp);
    await expect(page.getByTestId('tm-next')).toBeVisible();
    await expect(page.getByTestId('tm-next').locator('.tm-nx-when')).toHaveText(NET);
    await page.getByTestId('tp-tab-schedule').click();
    await expect(page.locator('.tm-game.k-pre .tm-on').first()).toHaveText(NET);
    await shot(page, `${vp.name}-team`);

    // a race: no channel of ours has it, its page still says where
    const day = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
    await go(page, `/sports/event/ufc/ufc-${day}?d=${day}`, vp);
    await expect(page.locator('.lg-kicker')).toContainText('On Paramount+');
    await shot(page, `${vp.name}-event`);
    await go(page, '/sports/league/nba', vp);
    await page.waitForTimeout(500);
    await shot(page, `${vp.name}-nba`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}
