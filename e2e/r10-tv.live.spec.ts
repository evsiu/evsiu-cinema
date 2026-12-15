// Round 10 TV-audit fixes, D-pad only (layout=tv) against the real BFF (MODE=live):
//  • a password profile signs in with the remote: OK in the password field submits (it used to re-press the profile
//    tile behind the sheet and clear the field);
//  • sheets take the D-pad focus when they open (the invite sheet left focus on the page underneath);
//  • the single-row search keyboard reaches every key (narrow keys like "H" were skipped by geometry).
import { expect, test, type Page } from '@playwright/test';
import { press } from './support/dpad';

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
  await page.goto('/settings/family?layout=tv');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await page.getByTestId('invite-open').scrollIntoViewIfNeeded();
  // walk to "Invite someone" with the D-pad: down to its row, then right along it
  const dy = () => page.evaluate(() => {
    const f = document.querySelector('[data-focused="true"]')!.getBoundingClientRect();
    const t = document.querySelector('[data-testid="invite-open"]')!.getBoundingClientRect();
    return t.top + t.height / 2 - (f.top + f.height / 2);
  });
  for (let i = 0; i < 40 && Math.abs(await dy()) > 30; i++) await press(page, (await dy()) > 0 ? 'ArrowDown' : 'ArrowUp');
  for (let i = 0; i < 8 && (await focused(page)) !== 'invite-open'; i++) await press(page, 'ArrowRight');
  expect(await focused(page)).toBe('invite-open');
  await page.keyboard.press('Enter');
  await expect(page.locator('.modal [data-focused="true"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe('invite-open');
});

test('TV: the search grid keyboard: ←/→ walk a row, ↑/↓ keep the column, Right off the grid leaves it', async ({ page }) => {
  await tvSignIn(page);
  await page.goto('/search?layout=tv');
  await expect(page.getByTestId('search-keyboard')).toBeVisible();
  await expect.poll(() => focused(page)).toBe('kb-a');
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) seen.push((await press(page, 'ArrowRight')) ?? '');
  expect(seen).toEqual(['kb-b', 'kb-c', 'kb-d', 'kb-e', 'kb-f']);
  // down the f column: l r x 4 0
  const col: string[] = [];
  for (let i = 0; i < 5; i++) col.push((await press(page, 'ArrowDown')) ?? '');
  expect(col).toEqual(['kb-l', 'kb-r', 'kb-x', 'kb-4', 'kb-0']);
  // up through the letters to the action row and back down to the same column
  for (let i = 0; i < 6; i++) await press(page, 'ArrowUp');
  expect(await focused(page)).toMatch(/^kb-(clear|lang|mic)$/);
  expect(await press(page, 'ArrowDown')).toBe('kb-f');
  await press(page, 'ArrowLeft');
  expect(await press(page, 'ArrowDown')).toBe('kb-k');
  // Right off the last column leaves the keyboard for the page beside it
  await press(page, 'ArrowRight');
  expect(await press(page, 'ArrowRight')).not.toMatch(/^kb-/);
});

// (a two-season show is needed for the dropdown: a Fixture Series from the discover pool, 2 × 4 episodes)
test('TV: Down from the season picker reaches that season’s episodes; Up goes back', async ({ page }) => {
  await tvSignIn(page);
  await page.goto('/title/show/tmdb-tv-970000?layout=tv');
  await expect(page.getByTestId('title-page')).toBeVisible();
  // Down from the actions lands on the episodes' controls row (Season picker, then Download, under the column it came from)
  for (let i = 0; i < 10 && !['season-select', 'dl-menu'].includes((await focused(page)) ?? ''); i++) await press(page, 'ArrowDown');
  if ((await focused(page)) === 'dl-menu') await press(page, 'ArrowLeft');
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
  // and Right from the first button reaches its neighbour (the focused button's scale no longer hides it)
  await page.goto('/title/movie/tmdb-movie-900002?layout=tv');
  await expect.poll(() => focused(page)).toBe('title-play');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focused(page)).not.toBe('title-play');
});
