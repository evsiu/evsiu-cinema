// The 24 fixes from the usability round of 23 Dec 2026, checked the way the testers met them (demo data). The rules behind them have
// their own unit and contract tests (usability-round, sports-spoilers, up-next-rules, remove-safety, guest-entrance, avatars).
import { expect, test, type Page } from '@playwright/test';
import { focusedId, press } from './support/dpad';
import { waitForPlayback } from './support/player';

type Layout = 'tv' | 'web';
async function signIn(page: Page, layout: Layout = 'web', profile = 'edison') {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId(`profile-${profile}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function pressTo(page: Page, key: string, want: string, max = 30) {
  for (let i = 0; i < max && (await focusedId(page)) !== want; i++) await press(page, key);
  expect(await focusedId(page)).toBe(want);
}

test.describe('settings', () => {
  test('by remote, a language is set in one visit: OK opens the list on the current choice, OK picks, the cursor is back on the row', async ({ page }) => {
    await signIn(page, 'tv');
    await page.goto('/settings/language?layout=tv');
    await expect(page.getByTestId('setting-defaultAudioLang')).toBeVisible();
    await press(page, 'ArrowRight');
    await pressTo(page, 'ArrowUp', 'setting-defaultAudioLang', 8);
    await page.keyboard.press('Enter');
    await expect.poll(() => focusedId(page)).toBe('pick-defaultAudioLang-en');
    await pressTo(page, 'ArrowDown', 'pick-defaultAudioLang-es', 20);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pick-defaultAudioLang')).toHaveCount(0);
    await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('Spanish');
    await expect.poll(() => focusedId(page)).toBe('setting-defaultAudioLang');
    // Back closes a list without choosing
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pick-defaultAudioLang')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pick-defaultAudioLang')).toHaveCount(0);
    await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('Spanish');
  });
});

test.describe('party links', () => {
  const dead = `/party/${encodeURIComponent(Buffer.from(JSON.stringify({ g: 'gone', p: '/play/m-meridian' })).toString('base64'))}`;

  test('a party that is over says so, and still offers the film', async ({ page }) => {
    await signIn(page);
    await page.goto(dead);
    await expect(page.getByTestId('party-ended')).toContainText('This watch party has ended');
    await page.getByTestId('party-ended-watch').click();
    await expect(page).toHaveURL(/\/play\/m-meridian/);
  });

  test('the Join page takes the link from the same home too, and a word that is no link gets a plain answer', async ({ page }) => {
    await signIn(page);
    await page.goto('/together/join');
    const box = page.getByTestId('party-join-code');
    await box.fill('hello');
    await expect(page.getByTestId('party-ended')).toHaveCount(0);
    await expect(box).toBeVisible();
    await box.fill(`http://127.0.0.1${dead}`); // checked as soon as it is pasted
    await expect(page.getByTestId('party-ended')).toBeVisible();
    await page.getByTestId('party-ended-retype').click();
    await expect(page.getByTestId('party-join-code')).toBeVisible();
  });
});

test.describe('watched marks', () => {
  test('one episode: the eye marks it, Undo takes it back; a season has its own row in the menu', async ({ page }) => {
    await signIn(page);
    await page.goto('/title/show/s-lowtide');
    const eye = page.locator('[data-testid^="ep-watched-"][aria-pressed="false"], [data-testid^="ep-watched-"][aria-label$="as watched"]').first();
    await expect(eye).toBeVisible();
    const id = (await eye.getAttribute('data-testid'))!;
    const mine = page.getByTestId(id);
    await mine.click();
    await expect(mine).toHaveAttribute('aria-label', /as unwatched$/);
    await page.getByTestId('toast-action').click();
    await expect(mine).toHaveAttribute('aria-label', /as watched$/);
    await page.getByTestId('title-actions-more').click();
    await page.getByTestId('title-watched-season').click();
    await expect(page.locator('.toasts')).toContainText(/marked as (un)?watched/);
    const marks = () => page.locator('[data-testid^="ep-watched-"]').evaluateAll((els) => new Set(els.map((e) => e.getAttribute('aria-label')!.replace(/\d+/, ''))).size);
    await expect.poll(marks).toBe(1);
  });

  test('on a TV, holding OK on an episode offers the mark', async ({ page }) => {
    await signIn(page, 'tv');
    await page.goto('/title/show/s-lowtide?layout=tv');
    const ep = page.locator('[data-testid^="episode-1-"], [data-testid^="episode-2-"]').first();
    await expect(ep).toBeVisible();
    await expect(page.locator('[data-testid^="ep-watched-"]')).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { __evsiuNav?: { setFocus?: (k: string) => void } }).__evsiuNav?.setFocus?.(document.querySelector('.episode-tile')!.getAttribute('data-fk')!));
    await page.keyboard.down('Enter');
    await page.waitForTimeout(800);
    await page.keyboard.up('Enter');
    await expect(page.getByText(/Mark as (un)?watched/).first()).toBeVisible();
  });
});

test.describe('live and sports', () => {
  test('a future game picked for recording is in Recordings, and can be called off there', async ({ page }) => {
    await signIn(page);
    await page.goto('/sports');
    await page.getByTestId('sports-view-scores').click();
    await page.getByTestId('league-nba').click();
    await expect(page.getByTestId('league-page')).toBeVisible();
    await page.getByTestId('league-tab-scores').click();
    await page.getByTestId('day-1').click();
    await page.locator('.sg-card').first().click();
    const rec = page.getByTestId('game-record');
    await expect(rec).toContainText('Record this game');
    await rec.click();
    await expect(rec).toContainText(/cancel/);
    await page.goto('/live/recordings');
    const row = page.getByTestId('rec-soon').locator('.rec-item').first();
    await expect(row).toBeVisible();
    await row.locator('.btn').click();
    await expect(page.locator('[data-testid^="wait-"]:not([data-testid^="wait-cancel"]), [data-testid^="sched-"]:not([data-testid^="sched-cancel"])')).toHaveCount(0);
  });

  test('two Live addresses at once: the second one opens, never a blank page', async ({ page }) => {
    await signIn(page);
    await page.goto('/movies');
    await expect(page.locator('main .page')).toBeVisible();
    // the second address arrives exactly while the first is still being turned into its tab (iPhone Safari, 24 Dec 2026)
    const met = await page.evaluate(async () => {
      const go = (u: string) => (history.pushState({}, '', u), window.dispatchEvent(new PopStateEvent('popstate')));
      const main = document.querySelector('main')!;
      let hit = false;
      const seen = new MutationObserver(() => {
        if (hit || main.querySelector('.page')) return;
        hit = true;
        go('/live/recordings');
      });
      seen.observe(main, { childList: true, subtree: true });
      go('/live/channels');
      for (let i = 0; i < 100 && !hit; i++) await new Promise((r) => setTimeout(r, 50));
      seen.disconnect();
      return hit;
    });
    expect(met).toBe(true);
    await expect(page.getByTestId('recordings')).toBeVisible();
  });

  test('Multiview by remote: pick two, take one off again, and the picks are kept', async ({ page }) => {
    await signIn(page, 'tv');
    await page.goto('/multiview?layout=tv');
    await expect.poll(() => focusedId(page)).toBe('mv-pick');
    for (const at of [0, 1]) {
      if (at) {
        await expect(page.getByTestId('mv-add').first()).toBeVisible();
        await pressTo(page, 'ArrowRight', 'mv-add', 6);
      }
      await page.keyboard.press('Enter');
      await expect.poll(() => focusedId(page)).toBe('mv-choice-0');
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-testid^="mv-tile-"]')).toHaveCount(at + 1);
    }
    await page.getByTestId('mv-remove-1').click();
    await expect(page.locator('[data-testid^="mv-tile-"]')).toHaveCount(1);
  });
});

test.describe('player', () => {
  test('the subtitle menu stays while it is open, and size and style are one press away', async ({ page }) => {
    await signIn(page);
    await page.goto('/play/m-meridian?restart=1');
    await waitForPlayback(page, 0.5);
    await page.mouse.move(400, 400);
    await page.getByTestId('vp-tracks').click();
    await expect(page.getByTestId('tracks-panel')).toBeVisible();
    await page.waitForTimeout(6000); // the bare bar goes after four seconds; an open menu does not
    await expect(page.getByTestId('tracks-panel')).toBeVisible();
    await page.getByTestId('sub-options').click();
    await expect(page.getByTestId('subtitle-options')).toBeVisible();
    await page.getByTestId('subtitleSize-large').click();
    await expect(page.getByTestId('subtitleSize-large')).toHaveClass(/on/);
    await page.getByTestId('subopt-back').click();
    await expect(page.getByTestId('sub-off')).toBeVisible();
  });

  test('the ? key lists the keys, and M mutes', async ({ page }) => {
    await signIn(page);
    await page.goto('/play/m-meridian?restart=1');
    await waitForPlayback(page, 0.5);
    await page.keyboard.press('?');
    await expect(page.getByTestId('vp-keys')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('vp-keys')).toHaveCount(0);
    await page.keyboard.press('m');
    await expect.poll(() => page.evaluate(() => document.querySelector('video')!.muted || document.querySelector('video')!.volume === 0)).toBe(true);
  });
});

test.describe('finding the way', () => {
  test('every page names itself, and the link before the menu jumps past it', async ({ page }) => {
    await signIn(page);
    await page.goto('/title/movie/m-meridian');
    await expect(page).toHaveTitle(/The Long Meridian/);
    await page.goto('/settings');
    await expect(page).toHaveTitle(/Settings/);
    await page.goto('/movies');
    await expect(page).toHaveTitle(/Movies/);
    // the page puts the focus on its first button by itself, a moment after it opens; from there back over the menu to the link before it
    // (at the pace of fingers: the app's own focus follows a Tab about 20 ms later)
    await expect(page.locator('[data-fk="HERO-movie-play"]')).toBeFocused();
    const link = page.locator('.skip-link');
    const on = () => link.evaluate((e) => e === document.activeElement);
    for (let i = 0; i < 25 && !(await on()); i++) {
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(100);
    }
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    await expect(page).toHaveURL(/\/movies/);
    // the next Tab is in the page, not in the menu
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('#main') && document.activeElement.id !== 'main')).toBe(true);
  });

  test('Skip Intro appearing does not take the highlight out of an open player menu', async ({ page }) => {
    await signIn(page);
    await page.goto('/play/s-lowtide?episode=s-lowtide-s1e2&restart=1');
    await waitForPlayback(page, 0.2);
    await page.keyboard.press('ContextMenu');
    await expect(page.getByTestId('strip-info')).toHaveAttribute('data-focused', 'true');
    // the intro runs from 0:04 to 0:16
    await expect(page.getByTestId('skip-segment')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500); // it takes the highlight only after a quiet moment
    await expect(page.getByTestId('strip-info')).toHaveAttribute('data-focused', 'true');
    await press(page, 'ArrowRight');
    await expect(page.getByTestId('cast-panel')).toBeVisible();
  });

  test('sending a party to a TV from a phone: the list of TVs arrives without moving "Send to TV"', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let answer = () => undefined as void;
    const asked = new Promise<void>((r) => (answer = r));
    await page.route('**/api/party/tvs', async (r) => {
      await asked;
      await r.fulfill({ json: { tvs: [{ code: 'ABCDEF', name: 'Living room', ageSec: 1 }] } });
    });
    await signIn(page);
    await page.goto('/together/pair?c=QWERTY');
    await page.getByTestId('party-pair-link').fill('evsiu-party-1.x');
    const send = page.getByTestId('party-pair-send');
    await expect(send).toBeEnabled();
    await page.waitForTimeout(600); // the card's entrance is over
    const before = await send.boundingBox();
    answer();
    await expect(page.getByTestId('party-pair-tv')).toBeVisible();
    expect(await send.boundingBox()).toEqual(before);
  });

  test('offline: the app says so until the network is back', async ({ page, context }) => {
    await signIn(page);
    await page.goto('/title/movie/m-meridian');
    await expect(page.getByTestId('title-actions-more')).toBeVisible();
    await context.setOffline(true);
    await expect(page.locator('.offline-line, [data-testid="offline-line"]').first()).toBeVisible();
    await context.setOffline(false);
    await expect(page.locator('.offline-line, [data-testid="offline-line"]')).toHaveCount(0);
  });

  test('an invite can be typed in from "Who’s watching?"', async ({ page }) => {
    await page.goto('/profiles?mockSpeed=6');
    await page.getByTestId('profiles-invite').click();
    await expect(page).toHaveURL(/\/invite/);
    await page.getByTestId('invite-back').click();
    await expect(page.getByTestId('profile-edison')).toBeVisible();
  });
});
