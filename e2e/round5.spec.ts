// Round 5 (mock project): profiles (add / edit / invite redemption), art-glass avatars, the progress ledger's
// On-demand resume, Live TV (guide → tune → zap → record → recordings) and admin security. Also writes the
// r5-*.png screenshots at 1920×1080.
import { expect, test, type Page } from '@playwright/test';
import { isMobile } from './support/phone';
import { mkdirSync } from 'node:fs';
import { press } from './support/dpad';
import { loadFresh } from './support/reload';

const SHOTS = 'test-results/screens';
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });
test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const video = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test('add profile (admin): name, poster avatar picked with the D-pad, kids limit, limits → appears on Who’s watching; edit and delete exports the history', async ({ page }) => {
  await signIn(page);
  await loadFresh(page, '/profiles?layout=tv'); // the 10-foot layout: D-pad name keyboard
  await expect(page.getByTestId('profile-add')).toBeVisible();
  await page.getByTestId('profile-add').click();
  await expect(page.getByTestId('profile-editor')).toBeVisible();
  // the TV keyboard has focus first; type with it, then finish with the text field
  await expect(page.getByTestId('nk-A')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('ArrowRight'); // B
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('name-input')).toHaveValue('B');
  await page.getByTestId('name-input').fill('Juniper');
  await expect(page.getByTestId('name-input')).toHaveValue('Juniper'); // (the ring settling on "B" once took the caret back)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // the picker (round 11): TMDB posters by series — on the TV one category at a time; D-pad moves between them, Enter
  // selects (upload is offered on phones / web, not on the TV)
  await expect(page.getByTestId('avatar-upload')).toHaveCount(0);
  expect(await page.getByTestId('avatar-picker').locator('.avatar-choice').count()).toBeGreaterThanOrEqual(15);
  await page.getByTestId('avatar-tab-adventurer').click();
  await page.getByTestId('avatar-d-adventurer-biscuit').click();
  await expect(page.getByTestId('avatar-d-adventurer-biscuit')).toHaveClass(/selected/);
  // D-pad from the name keyboard down into the picker, one tile right, Enter
  const focusedId = () => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? '');
  const isTile = (t: string) => /^avatar-(?!tab-|search|upload|remove)/.test(t);
  const seen: string[] = [];
  // settled presses: the D-pad governor takes one move per painted frame and drops a press that waited too long
  for (let i = 0; i < 12 && !isTile(await focusedId()); i++) { seen.push(await focusedId()); await press(page, 'ArrowDown'); }
  console.log('focus path', seen.join(' > '), '=>', await focusedId());
  expect(await focusedId(), 'D-pad reaches a tile').toMatch(/^avatar-/);
  expect(isTile(await focusedId())).toBe(true);
  await press(page, 'ArrowRight');
  const picked = await focusedId();
  expect(isTile(picked)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(picked)).toHaveClass(/selected/);
  await page.getByTestId('pe-kids-PG').click();
  await page.getByTestId('pe-streams-1').click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await shot(page, 'r5-add-profile');
  await page.getByTestId('pe-save').click();
  await expect(page.getByTestId('profile-juniper')).toBeVisible();
  await expect(page.getByTestId('profile-juniper')).toHaveAttribute('aria-label', /kids, up to PG/); // the picker shows names only; the limit is in the label
  await shot(page, 'r5-profiles');
  // edit → rename; delete → the watch history downloads
  await page.getByTestId('profiles-manage').click();
  await expect(page.getByTestId('manage-profiles')).toBeVisible();
  await page.getByTestId('manage-juniper').click();
  await expect(page.getByTestId('profile-editor')).toBeVisible();
  await expect(page.getByTestId('name-input')).toHaveValue('Juniper');
  await page.getByTestId('pe-delete').click();
  const dl = page.waitForEvent('download');
  await page.getByTestId('pe-delete-confirm').click();
  expect((await dl).suggestedFilename()).toBe('evsiu-progress-Juniper.json');
  await expect(page.getByTestId('manage-profiles')).toBeVisible();
  await expect(page.getByTestId('manage-juniper')).toHaveCount(0);
});

test('invite: admin creates a one-time code (QR + link) → the link opens one screen (name + picture) → Start watching signs in → home; the code is then used up', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/family');
  await page.getByTestId('invite-open').click();
  await page.getByTestId('invite-label').fill('Grandma');
  await page.getByTestId('invite-create').click();
  await expect(page.getByTestId('invite-made')).toBeVisible();
  const code = (await page.getByTestId('invite-code-shown').textContent())!.trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await expect(page.getByTestId('invite-url')).toContainText(`/invite/${code}`);
  await page.getByTestId('invite-close').click();
  await expect(page.getByTestId('invite-list')).toContainText('Grandma');
  // the guest's device: no profile selected; the link opens straight on one screen (name + picture), Start watching signs in
  await loadFresh(page, '/profiles');
  await expect(page.getByTestId('profiles-manage')).toBeVisible();
  await expect(page.getByText('Invite code')).toHaveCount(0); // no code entry on Who's watching any more
  await page.goto(`/invite/${code.toLowerCase()}`);
  await expect(page.getByTestId('invite-page')).toBeVisible();
  await expect(page.getByTestId('invite-start')).toBeDisabled();
  await page.getByTestId('name-input').fill('Rosa');
  await expect(page.getByTestId('avatar-picker')).toBeVisible();
  await page.getByTestId('avatar-tab-adventurer').click();
  await page.getByTestId('avatar-d-adventurer-pepper').click();
  await shot(page, 'r5-invite');
  await page.getByTestId('invite-start').click();
  await expect(page.getByTestId('home')).toBeVisible();
  // once only
  await page.goto(`/invite/${code}`);
  await expect(page.getByTestId('invite-reason')).toContainText(/used|expired|no longer/i);
  await loadFresh(page, '/profiles');
  await expect(page.getByTestId('profile-rosa')).toBeVisible();
});

test('progress ledger: Continue Watching keeps titles that left the NAS, with the resume point', async ({ page }) => {
  await signIn(page);
  const card = page.getByTestId('row-upnext').getByTestId('continue-s-ceiling');
  await expect(card).toBeVisible();
  await expect(card).toContainText(/Resume/);
  await page.evaluate(() => window.scrollBy(0, 420));
  await page.waitForTimeout(400);
  await shot(page, 'r5-continue-watching-ondemand');
});

test('Live TV: 24 h guide (virtualized, now line) → programme sheet → record → Recordings; tune → live bar → channel up/down', async ({ page }) => {
  await signIn(page);
  await page.goto('/live');
  await expect(page.getByTestId('guide-grid')).toBeVisible();
  await expect(page.locator('.guide2-now')).toHaveCount(1);
  // virtualized: far fewer row elements than channels
  const rendered = await page.locator('.guide2-row').count();
  expect(rendered).toBeGreaterThan(5);
  expect(rendered).toBeLessThan(28);
  await shot(page, 'r5-guide');
  // D-pad: Down moves the guide focus to the next channel row
  await page.getByTestId('guide-grid').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.guide2-ch.row-on')).toHaveCount(1);
  // record what is on now on the first channel
  const airing = page.locator('.guide2-row').first().locator('.gp.airing');
  const progId = ((await airing.getAttribute('data-testid')) ?? '').replace(/^prog-/, '');
  await airing.click(); // an airing programme plays at once; Record is on the live bar
  await expect(page.getByTestId('live-bar')).toBeVisible();
  await page.getByTestId('live-record').click();
  await page.goBack();
  await expect(page.getByTestId('guide-grid')).toBeVisible();
  await page.getByTestId('live-tab-recordings').click();
  await expect(page.getByTestId('recordings')).toBeVisible();
  await expect(page.locator('[data-testid^="rec-"]').first()).toBeVisible();
  // tune the racing channel (a sports event is linked to it)
  await page.getByTestId('live-tab-guide').click();
  await page.locator('.gp.airing.sports').first().click();
  await expect(page.getByTestId('live-bar')).toBeVisible();
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(0.3);
  const before = await page.getByTestId('live-now').textContent();
  await shot(page, 'r5-live-player');
  const url = page.url();
  await page.keyboard.press('PageDown'); // ChannelDown on the remote
  await expect.poll(() => page.url()).not.toBe(url);
  await expect(page.getByTestId('live-bar')).toBeVisible();
  await expect.poll(() => page.getByTestId('live-now').textContent()).not.toBe(before);
});

test('admin security: two-factor enrol with the demo code; the activity log records it; the keep-while-watching list opens', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/family');
  await expect(page.getByTestId('2fa-state')).toContainText('Off');
  await page.getByTestId('2fa-toggle').click();
  await expect(page.getByTestId('totp-setup')).toBeVisible();
  await page.getByTestId('code-input').fill('246810');
  await expect(page.getByTestId('2fa-state')).toContainText('On');
  await page.getByTestId('audit-open').click();
  await expect(page.getByTestId('audit-log')).toBeVisible();
  await expect(page.getByTestId('audit-log')).toContainText(/2fa|two-factor/i);
  // storage: the titles kept while someone is watching
  await page.goto('/settings/server');
  await page.getByTestId('protected-open').click();
  await page.getByTestId('code-input').fill('246810'); // two-factor is on now, and the page was reloaded
  await expect(page.getByTestId('protected-list')).toBeVisible();
});

test.describe('phone 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile });
  test('round-5 screens fit the width (no page-wide horizontal scroll); the programme sheet stays on screen', async ({ page }) => {
    await signIn(page);
    for (const path of ['/live', '/live/recordings', '/live/channels', '/profiles/new', '/profiles/manage', '/settings', '/settings/picture', '/invite']) {
      await page.goto(path);
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
    }
    await page.goto('/live');
    await page.locator('.gp:not(.airing)').first().click(); // a programme on now plays; a later one opens its sheet
    const box = (await page.locator('.program-sheet').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});

test('a name field entered right after a D-pad press keeps the caret', async ({ page }) => {
  await signIn(page);
  await loadFresh(page, '/profiles?layout=tv');
  await page.getByTestId('profile-add').click();
  await expect(page.getByTestId('nk-A')).toHaveAttribute('data-focused', 'true');
  // the ring moves, and the field is entered before that move's own focus has landed (it waits for a painted frame)
  const active = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="name-input"]')!;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
    const moved = await new Promise<boolean>((done) => {
      const seen = new MutationObserver(() => {
        if (!document.querySelector('[data-testid="nk-B"][data-focused="true"]')) return;
        seen.disconnect();
        input.focus();
        done(true);
      });
      seen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-focused'] });
      setTimeout(() => done(false), 3000);
    });
    await new Promise((r) => setTimeout(r, 300));
    return { moved, at: (document.activeElement as HTMLElement | null)?.dataset.testid };
  });
  expect(active).toEqual({ moved: true, at: 'name-input' });
});
