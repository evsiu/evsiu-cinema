// Round 10 TV-audit fixes, D-pad only (layout=tv) against the real BFF (MODE=live):
//  • a password profile signs in with the remote: OK in the password field submits (it used to re-press the profile
//    tile behind the sheet and clear the field);
//  • sheets take the D-pad focus when they open (the invite sheet left focus on the page underneath);
//  • the single-row search keyboard reaches every key (narrow keys like "H" were skipped by geometry).
import { expect, test, type Page } from '@playwright/test';

const focused = (page: Page) => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? null);

async function tvSignIn(page: Page) {
  await page.goto('/profiles?layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?layout=tv');
  await expect.poll(() => focused(page)).toBe('profile-edison');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('pin-password')).toBeFocused();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter'); // the remote's OK
  await expect(page.getByTestId('home')).toBeVisible();
}

test('TV: a password profile signs in with the remote (OK submits the password)', async ({ page }) => {
  await tvSignIn(page);
});

test('TV: a sheet takes the D-pad focus when it opens (invite) and gives it back when it closes', async ({ page }) => {
  await tvSignIn(page);
  await page.goto('/settings?layout=tv');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await page.getByTestId('invite-open').scrollIntoViewIfNeeded();
  // walk to "Invite someone" with the D-pad: down to its row, then right along it
  const dy = () => page.evaluate(() => {
    const f = document.querySelector('[data-focused="true"]')!.getBoundingClientRect();
    const t = document.querySelector('[data-testid="invite-open"]')!.getBoundingClientRect();
    return t.top + t.height / 2 - (f.top + f.height / 2);
  });
  for (let i = 0; i < 40 && Math.abs(await dy()) > 30; i++) await page.keyboard.press((await dy()) > 0 ? 'ArrowDown' : 'ArrowUp');
  for (let i = 0; i < 8 && (await focused(page)) !== 'invite-open'; i++) await page.keyboard.press('ArrowRight');
  expect(await focused(page)).toBe('invite-open');
  await page.keyboard.press('Enter');
  await expect(page.locator('.modal [data-focused="true"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe('invite-open');
});

test('TV: the search keyboard reaches every key with ←/→ (H between G and I)', async ({ page }) => {
  await tvSignIn(page);
  await page.goto('/search?layout=tv');
  await expect(page.getByTestId('search-keyboard')).toBeVisible();
  await expect.poll(() => focused(page)).toMatch(/^kb-/);
  // to "a", then right one key at a time through the alphabet
  for (let i = 0; i < 40 && (await focused(page)) !== 'kb-a'; i++) await page.keyboard.press('ArrowLeft');
  const seen: string[] = [];
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('ArrowRight');
    seen.push((await focused(page)) ?? '');
  }
  expect(seen).toEqual('bcdefghijklmnopqrstuvwxyz'.split('').map((c) => `kb-${c}`));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  expect(await focused(page)).toBe('kb-x');
});

// (a two-season show is needed for the dropdown: a Fixture Series from the discover pool, 2 × 4 episodes)
test('TV: Down from the season picker reaches that season’s episodes; Up goes back', async ({ page }) => {
  await tvSignIn(page);
  await page.goto('/title/show/tmdb-tv-970000?layout=tv');
  await expect(page.getByTestId('title-page')).toBeVisible();
  for (let i = 0; i < 10 && (await focused(page)) !== 'season-select'; i++) await page.keyboard.press('ArrowDown');
  expect(await focused(page)).toBe('season-select');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focused(page)).toMatch(/^episode-\d+-1$/);
  const season = (await focused(page))!.split('-')[1];
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focused(page)).toBe('season-select');
  // Enter opens the menu on the current season; Down + Enter picks the next one; Back closes without changing
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe(`season-${season}`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('season-menu')).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe('season-select');
});

test('TV: Up from a title’s buttons never lands on the hidden top bar', async ({ page }) => {
  await tvSignIn(page);
  await page.goto('/title/movie/tmdb-movie-900002?layout=tv');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect.poll(() => focused(page)).toMatch(/^title-/);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
  const f = await page.evaluate(() => {
    const e = document.querySelector('[data-focused="true"]');
    return e ? { id: e.getAttribute('data-testid'), w: e.getBoundingClientRect().width } : null;
  });
  expect(f).not.toBeNull();
  expect(f!.w).toBeGreaterThan(0); // something visible has focus (the hero's buttons or the sidebar)
  // and Right from the first button reaches its neighbour (the focused button's scale no longer hides it): Get → Play
  // while Ashfall is On demand, Play → the next button once an earlier test got it
  await page.goto('/title/movie/tmdb-movie-900002?layout=tv');
  await expect.poll(() => focused(page)).toMatch(/^title-(get|play)$/);
  const first = (await focused(page))!;
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focused(page)).not.toBe(first);
  if (first === 'title-get') expect(await focused(page)).toBe('title-play');
});
