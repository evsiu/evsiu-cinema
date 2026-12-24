// Person pages (round zk) against the mock build: header roles, role chips that filter, library vs everything, deep-link from a title,
// kids, no-library person, search People filter, and D-pad reachability. Pictures: PEOPLE_SHOTS=1 -> test-results/people/.
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { signIn, VPS } from './support/appLayout';
import { press as settled } from './support/dpad';
import { loadFresh } from './support/reload';

const dir = 'test-results/people';
if (process.env.PEOPLE_SHOTS) mkdirSync(dir, { recursive: true });
const shot = async (page: Page, name: string) => {
  if (!process.env.PEOPLE_SHOTS) return;
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${dir}/${name}.png` });
};
const desktop = VPS[2]!;

test.describe.configure({ mode: 'serial' });

test('actor-director: roles in the header, chips with counts, directing chip filters, everything by default vs library', async ({ page }) => {
  await signIn(page, desktop);
  await page.goto('/person/p-idris');
  await expect(page.getByTestId('person-page')).toBeVisible();
  await expect(page.getByTestId('person-roles')).toContainText('Actor');
  await expect(page.getByTestId('person-roles')).toContainText('Director');
  await expect(page.getByTestId('person-mixed')).toHaveText('Actor-director');
  await expect(page.getByTestId('role-chip-acting')).toBeVisible();
  await expect(page.getByTestId('role-chip-directing')).toBeVisible();
  await expect(page.getByTestId('role-chip-writing')).toBeVisible();
  await expect(page.getByTestId('role-chip-voice')).toHaveCount(0); // only roles the person has
  await expect(page.getByTestId('person-known-for')).toBeVisible();
  // the background is a glow of the person's own colours (default glow with no readable photo), never one title's art
  await expect(page.getByTestId('person-aura')).toHaveClass(/\bon\b/);
  await expect(page.locator('.person-page .title-backdrop')).toHaveCount(0);
  // everything they've done is the default: Nadia (directed by him, not on the NAS) is there; In your library narrows it
  await expect(page.getByTestId('person-scope-all')).toHaveClass(/active/);
  await expect(page.getByTestId('card-m-nadia')).toBeVisible();
  await page.getByTestId('person-scope-lib').click();
  await expect(page).toHaveURL(/lib=1/);
  // a chip cross-fades its change in (nav/pageFade.ts fadeSwap): read the grid once it shows the new filter, not in the press frame
  await expect(page.getByTestId('card-m-nadia')).toHaveCount(0);
  const libCount = await page.getByTestId('person-grid').locator('[data-testid^="card-"]').count();
  await page.getByTestId('role-chip-directing').click();
  const dir = page.getByTestId('person-grid').locator('[data-testid^="card-"]');
  await expect(page).toHaveURL(/role=directing/);
  await expect(dir.first()).toBeVisible();
  await expect.poll(() => dir.count()).toBeLessThan(libCount);
  await expect(page.getByTestId('person-grid')).toContainText('Sundial Street');
  await expect(page.getByTestId('person-grid')).not.toContainText('Cedar & Salt');
  await expect(page).toHaveURL(/role=directing/);
  await shot(page, 'actor-director-directing');
  // Nadia is directed by him but is not on the NAS: not in the library view, back under "Everything"
  await expect(page.getByTestId('card-m-nadia')).toHaveCount(0);
  await page.getByTestId('person-scope-all').click();
  await expect(page.getByTestId('card-m-nadia')).toBeVisible();
  await expect(page).not.toHaveURL(/lib=1/);
  // a fresh open is everything again
  await page.goto('/person/p-idris');
  await expect(page.getByTestId('person-scope-all')).toHaveClass(/active/);
});

test('deep link from a title page: tapping the director opens the person on Directing', async ({ page }) => {
  await signIn(page, desktop);
  await page.goto('/title/movie/m-sundial');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await page.getByTestId('cast-tab-directed').click();
  await expect(page.getByTestId('cast-group-directed')).toBeVisible();
  await page.getByTestId('cast-group-directed').getByTestId('person-p-idris').click();
  await expect(page.getByTestId('person-page')).toBeVisible();
  await expect(page).toHaveURL(/role=directing/);
  await expect(page.getByTestId('role-chip-directing')).toHaveClass(/active/);
  await expect(page.getByTestId('person-grid')).toContainText('Sundial Street');
  await expect(page.getByTestId('person-grid')).not.toContainText('Cedar & Salt');
});

test('composer: Music leads, no acting chips; voice actor: Voice chip; veteran: guest / cameo / self chips apart from acting', async ({ page }) => {
  await signIn(page, desktop);
  await page.goto('/person/p-lior');
  await expect(page.getByTestId('person-roles')).toContainText('Composer');
  await expect(page.getByTestId('role-chip-acting')).toHaveCount(0);
  await expect(page.getByTestId('person-role-chips').locator('.chip').nth(1)).toContainText('Music');
  await shot(page, 'composer');
  await page.goto('/person/p-bram');
  await expect(page.getByTestId('person-roles')).toContainText('Voice actor');
  await expect(page.getByTestId('role-chip-voice')).toBeVisible();
  await page.goto('/person/p-vera');
  for (const k of ['acting', 'guest', 'cameo', 'self']) await expect(page.getByTestId(`role-chip-${k}`)).toBeVisible();
  await page.getByTestId('person-scope-all').click();
  await page.getByTestId('role-chip-guest').click();
  await expect(page.getByTestId('person-grid')).toContainText('Guest');
  await expect(page.getByTestId('person-grid')).toContainText('1 ep');
  await page.getByTestId('role-chip-acting').click();
  await expect(page.getByTestId('person-grid')).toContainText('22 eps'); // the series regular is not buried among guest spots
  await shot(page, 'veteran-acting');
});

test('a person with nothing in the library opens on everything, and says so; sort and filters work', async ({ page }) => {
  await signIn(page, desktop);
  await page.goto('/person/p-quill');
  await expect(page.getByTestId('person-nolib')).toBeVisible();
  await expect(page.getByTestId('person-scope-all')).toHaveClass(/active/);
  await expect(page.getByTestId('person-grid').locator('[data-testid^="card-"]').first()).toBeVisible();
  const first = () => page.getByTestId('person-grid').locator('[data-testid^="card-"]').first().getAttribute('data-testid');
  const newest = await first();
  await expect(page.getByTestId('person-sort')).toContainText('Newest');
  await page.getByTestId('person-sort').click(); // Oldest
  await expect(page.getByTestId('person-sort')).toContainText('Oldest');
  await expect.poll(first).not.toBe(newest);
  await page.getByTestId('person-kind').click(); // Movies
  await expect(page.getByTestId('person-grid')).not.toContainText('Julian');
  await page.getByTestId('person-find').click();
  await page.getByTestId('person-find-input').fill('zzzz');
  await expect(page.getByTestId('person-empty')).toBeVisible();
  await page.getByTestId('person-clear').click();
  await expect(page.getByTestId('person-grid').locator('[data-testid^="card-"]').first()).toBeVisible();
});

test('kids profile: no adult credits, no external bio', async ({ page }) => {
  await signIn(page, VPS[2]!);
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-kids').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/person/p-idris');
  await expect(page.getByTestId('person-page')).toBeVisible();
  await expect(page.getByTestId('person-bio')).toHaveCount(0);
  await page.getByTestId('person-scope-all').click();
  await expect(page.getByTestId('card-m-basalt')).toHaveCount(0); // R-rated
});

test('search: People filter with role chips; people cards show role and known-for', async ({ page }) => {
  await signIn(page, desktop);
  await page.goto('/search?q=lior');
  await expect(page.getByTestId('search-filter')).toBeVisible();
  await page.getByTestId('search-filter-people').click();
  await expect(page).toHaveURL(/in=people/);
  await expect(page.getByTestId('result-person-p-lior')).toContainText('Composer');
  await expect(page.getByTestId('result-person-p-lior')).toContainText('Low Tide'); // known for
  await expect(page.getByTestId('search-role-composer')).toBeVisible();
  await expect(page.getByTestId('search-role-director')).toHaveCount(0); // only roles among the results
  await page.getByTestId('search-role-composer').click();
  await expect(page).toHaveURL(/role=composer/);
  await expect(page.getByTestId('result-person-p-lior')).toBeVisible();
  await shot(page, 'search-people-composers');
  // another name: a director
  await page.goto('/search?q=mara&in=people');
  await expect(page.getByTestId('result-person-p-mara')).toContainText('Director');
  await expect(page.getByTestId('search-role-director')).toBeVisible();
  await page.getByTestId('search-role-director').click();
  await expect(page.getByTestId('result-person-p-mara')).toBeVisible();
  // a role nobody in the results has: the filter says so
  await page.goto('/search?q=mara&in=people&role=composer');
  await expect(page.getByTestId('search-people-none')).toBeVisible();
});

test('D-pad: every chip and the first tile are reachable from the first focus, on TV', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await loadFresh(page, '/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/person/p-idris?layout=tv');
  await expect(page.getByTestId('person-page')).toBeVisible();
  const focusId = () => page.evaluate(() => (document.querySelector('[data-focused="true"]') as HTMLElement | null)?.dataset.testid ?? '');
  const press = async (k: string) => (await settled(page, k)) ?? '';
  // from wherever the page puts focus, walk Down until the scope chips; then Down to the role chips and sweep them with Right
  let at = await focusId();
  for (let i = 0; i < 12 && at !== 'person-scope-all'; i++) at = await press('ArrowDown');
  expect(at).toBe('person-scope-all');
  expect(await press('ArrowRight')).toBe('person-scope-lib');
  at = await press('ArrowDown');
  expect(at.startsWith('role-chip-')).toBe(true);
  const wanted = await page.locator('[data-testid^="role-chip-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  expect(wanted.length).toBeGreaterThanOrEqual(4);
  const swept = [at];
  for (const k of ['ArrowRight', 'ArrowLeft']) {
    for (let i = 0; i < wanted.length + 2; i++) {
      const n = await press(k);
      if (n && !swept.includes(n)) swept.push(n);
    }
  }
  for (const c of wanted) expect(swept, `${c} reached with Right`).toContain(c);
  // Down: sort / filters, Down again: the first filmography tile
  at = await press('ArrowDown');
  if (at.startsWith('role-chip-')) at = await press('ArrowDown');
  expect(['person-sort', 'person-kind', 'person-years', 'person-genre', 'person-find']).toContain(at);
  let tile = '';
  for (let i = 0; i < 3 && !tile.startsWith('card-'); i++) tile = await press('ArrowDown');
  expect(tile.startsWith('card-')).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'tv-actor-director');
});
