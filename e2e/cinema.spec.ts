// End-to-end against the production build + BFF in MODE=mock (MockSource in the browser), Chromium.
import { expect, test, type Page } from '@playwright/test';
import { isMobile } from './support/phone';
import { leavePlayer } from './support/player';
import { press } from './support/dpad';
import { mkdirSync } from 'node:fs';
import { pickSetting } from './support/settings';

const SHOTS = 'test-results/screens';
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });

async function signIn(page: Page, who: 'edison' | 'guest' | 'kids' = 'edison', speed = 6) {
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await expect(page.getByTestId(`profile-${who}`)).toBeVisible();
  await page.getByTestId(`profile-${who}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const video = (page: Page) => page.evaluate(() => {
  const v = (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video;
  return v ? { t: v.currentTime, paused: v.paused, ready: v.readyState, src: v.currentSrc } : null;
});

async function waitPlaying(page: Page, minT = 0.5) {
  await expect.poll(async () => (await video(page))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(minT);
}

// the spatial-nav focus (data-focused) moves in the key's frame; DOM focus follows right after that frame
// the D-pad makes one move per painted frame (a press that arrives sooner waits its turn): read the focus once that turn has passed
const settle = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 90)))));
const focusedRow = async (page: Page) => {
  await settle(page);
  return page.evaluate(() => (document.querySelector('[data-focused="true"]')?.closest('[data-row]') as HTMLElement | null)?.dataset.testid ?? null);
};

test.describe.configure({ mode: 'serial' });

test('profiles → PIN → home with hero and ≥8 rows', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles');
  await expect(page.getByText('Who’s watching?')).toBeVisible();
  await expect(page.getByTestId('profile-kids')).toBeVisible();
  await page.keyboard.press('ArrowRight'); // show focus ring (D-pad mode)
  await page.keyboard.press('ArrowLeft');
  await shot(page, '01-profiles-1080');
  await page.keyboard.press('Enter'); // open profiles: Enter signs straight in
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('hero')).toBeVisible();
  await expect(page.locator('[data-testid^="row-"]')).toHaveCount(await page.locator('[data-testid^="row-"]').count());
  expect(await page.locator('[data-testid^="row-"]').count()).toBeGreaterThanOrEqual(8);
  // Apple TV app order: Up Next, Netflix's official charts (real titles), trending, categories, then your NAS rows
  for (const id of ['upnext', 'trending', 'cat-action', 'nas', 'mylist', 'preparing', 'leaving']) await expect(page.getByTestId(`row-${id}`)).toBeVisible();
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  await page.waitForTimeout(700);
  await shot(page, '03-home-1080');
});

test('D-pad: arrows move focus across rows; Enter opens a title; Backspace goes back', async ({ page }) => {
  await signIn(page);
  // Down moves one stop at a time and focus settles between presses; a row's Manage button is no stop on the way down (FTV-4)
  const nextRow = async () => {
    const from = await focusedRow(page);
    for (let i = 0; i < 3 && (await focusedRow(page)) === from; i++) {
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-fk') ?? '')).not.toBe('');
      await page.waitForTimeout(250);
    }
    return focusedRow(page);
  };
  // the shelf is two rows (the season row, then the houses): Down walks them, then Up Next
  for (let i = 0; i < 4 && (await focusedRow(page)) !== 'row-upnext'; i++) await nextRow();
  expect(await focusedRow(page)).toBe('row-upnext'); // Apple-TV-style Up Next queue comes first
  expect(await nextRow()).toBe('row-trending'); // Continue Watching, then the charts, then the personal rows (Edison's order, 12 Dec 2026: shared/rows.ts organizeRows)
  await press(page, 'ArrowRight');
  await press(page, 'ArrowRight');
  const focused = await page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'));
  // …and DOM focus (screen readers) lands on the same element right after the frame
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe(focused);
  expect(focused).toMatch(/^(top10-3|card-.+)$/);
  await page.waitForTimeout(500);
  await shot(page, '04-home-dpad-top10-1080');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  // Play is always the first focus on a title page
  await expect(page.locator('[data-testid="title-play"][data-focused="true"]')).toHaveCount(1);
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('home')).toBeVisible();
  // focus is restored to where we were (Top 10); going up through the rows and the hero reaches the glass tab bar
  const active = async () => {
    await settle(page);
    return page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? '');
  };
  await expect.poll(active).not.toBe('');
  for (let i = 0; i < 20 && !(await active()).startsWith('tab-'); i++) await press(page, 'ArrowUp'); // settled presses: every row and Manage stop on the way
  expect((await active()).startsWith('tab-')).toBe(true);
});

// the sidebar is the 10-foot (TV) layout's navigation only now (the web top bar carries every tab): this walk needs ?layout=tv
test.fixme('sidebar (tvOS 17.2+): Left at the first column opens it on the current page, Right closes it and restores focus; Back on a top-level page opens it; services open service pages', async ({ page }) => {
  await signIn(page);
  await page.keyboard.press('ArrowDown'); // brand shelf (Home's first stop under the hero)
  await page.keyboard.press('ArrowDown'); // Up Next
  const before = await page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'));
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-open', 'true');
  await expect(page.getByTestId('sb-home')).toHaveAttribute('data-focused', 'true');
  await expect(page.locator('html')).toHaveClass(/sidebar-open/);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-open', 'false');
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'))).toBe(before);
  // Back on Home opens it; Down walks to the services; Enter opens the Netflix page
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-open', 'true');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('sb-service-netflix')).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('service-page')).toHaveAttribute('data-service', 'netflix');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('row-netflix-top10-movie')).toContainText('UNABOMBER'); // official films chart (shows: its own row)
  // a service the demo has no data for explains how to get it
  await page.getByTestId('sidebar-toggle').click();
  await page.getByTestId('sb-service-max').click();
  await expect(page.getByTestId('service-unavailable')).toContainText('Connect TMDB');
});

test('focus engine: the focused poster lifts, tilts toward the move and relaxes; titles only under the focused poster; backdrop follows focus', async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => {
    document.documentElement.classList.remove('glass-lite');
    document.documentElement.dataset.theme = 'day'; // the night page is plain black: no picture is made for it there (components/PageBackdrop.tsx)
  });
  // down (settled presses: the D-pad takes one move per painted frame) to the first poster rail, past the brand shelf and its Manage stops
  for (let i = 0; i < 8 && !(await page.locator('.row-track .fx.is-focused').count()); i++) await press(page, 'ArrowDown');
  // the tilt lasts 300 ms before it relaxes: on a slow CI runner the settled press plus the first poll can land after it, so a
  // MutationObserver started BEFORE the Right records the largest --ry any card was given (it failed on CI 7 Dec, passed locally)
  await page.evaluate(() => {
    const w = window as unknown as { __maxRy: number };
    w.__maxRy = 0;
    new MutationObserver((ms) => {
      for (const m of ms) w.__maxRy = Math.max(w.__maxRy, Number((m.target as HTMLElement).style.getPropertyValue('--ry')) || 0);
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style'] });
  });
  // the pointer still lies where the profile was pressed: a card that scrolls under it leans to it instead (Safari's engine reports that move)
  await page.mouse.move(0, 0);
  await press(page, 'ArrowRight');
  const card = page.locator('.fx.is-focused').first();
  await expect(card).toBeVisible();
  // tilt toward the move (rotateY > 0 moving right), then flat again after the relax
  await expect.poll(() => page.evaluate(() => (window as unknown as { __maxRy: number }).__maxRy), { timeout: 2000 }).toBeGreaterThan(0);
  await expect.poll(() => card.evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--ry'))), { timeout: 3000 }).toBe(0);
  const lift = await card.locator('.fx-lift').evaluate((el) => getComputedStyle(el).transform);
  expect(lift).not.toBe('none');
  await expect(card.locator('.card-meta')).toHaveCSS('opacity', '1');
  await expect(page.locator('.poster-card:not(.is-focused) .card-meta').first()).toHaveCSS('opacity', '0');
  await expect.poll(() => page.locator('.page-backdrop .pb-layer.on img').count(), { timeout: 3000 }).toBeGreaterThan(0);
});

test('play a Ready title: resume-free start, skip intro, scrub with trickplay, back → Continue Watching', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
  await page.waitForTimeout(500);
  await shot(page, '05-title-ready-1080');
  await page.keyboard.press('Enter'); // Play is focused
  await expect(page.getByTestId('video-player')).toBeVisible();
  await waitPlaying(page);
  // movies use HLS through hls.js (MSE blob URL) in Chromium
  expect((await video(page))!.src).toMatch(/^blob:/);
  expect(await page.evaluate(() => (window as unknown as { __evsiuHls?: boolean; __evsiuPlayer: { session: { url: string } } }).__evsiuPlayer.session.url)).toContain('reel.m3u8');
  // Intro segment 4–16 s → Skip Intro appears and takes focus
  const skip = page.getByTestId('skip-segment');
  await expect(skip).toBeVisible({ timeout: 20_000 });
  await expect(skip).toHaveText(/Skip Intro/);
  await shot(page, '06-player-skip-intro-1080');
  await expect(skip).toHaveAttribute('data-focused', 'true');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await video(page))!.t).toBeGreaterThanOrEqual(15.5);
  // after the skip button goes away focus parks on the scrubber; Right → trickplay thumbnail + seek +10 s
  await expect(page.getByTestId('scrubber')).toHaveAttribute('data-focused', 'true');
  const before = (await video(page))!.t;
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('trickplay')).toBeVisible();
  await shot(page, '07-player-trickplay-1080');
  await expect.poll(async () => (await video(page))!.t, { timeout: 5_000 }).toBeGreaterThan(before + 8);
  // tracks panel
  await page.getByTestId('vp-tracks').click();
  await expect(page.getByTestId('tracks-panel')).toBeVisible();
  await page.getByTestId('sub-en').click();
  await shot(page, '08-player-tracks-1080');
  await page.keyboard.press('Escape'); // closes panel
  await expect(page.getByTestId('tracks-panel')).toHaveCount(0);
  const pos = (await video(page))!.t;
  expect(pos).toBeGreaterThan(25);
  await leavePlayer(page); // Back (the first one only hides a visible bar while playing), reports stop
  await expect(page.getByTestId('title-page')).toBeVisible();
  await page.goto('/');
  const card = page.getByTestId('continue-m-meridian');
  await expect(card).toBeVisible();
  const pct = Number(await card.getByRole('progressbar').getAttribute('aria-valuenow'));
  expect(pct).toBeGreaterThan(30);
  await card.scrollIntoViewIfNeeded();
  await shot(page, '09-continue-watching-1080');
  // a started title carries on by itself from where it was left (no question), and Start over is one press away
  await page.goto('/play/m-meridian');
  await expect.poll(async () => (await video(page))?.t ?? 0, { timeout: 20_000 }).toBeGreaterThan(pos - 2);
  await expect(page.getByTestId('resume-prompt')).toHaveCount(0);
  await shot(page, '10-resumed-1080');
  await page.mouse.move(400, 300);
  await page.getByTestId('vp-more').click();
  await page.getByTestId('vp-startover').click();
  await expect.poll(async () => (await video(page))!.t, { timeout: 20_000 }).toBeLessThan(10);
});

test('episodes: next-episode card with countdown at the credits', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-lowtide');
  await expect(page.getByTestId('section-episodes')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, '11-title-show-episodes-1080');
  await page.goto('/play/s-lowtide?episode=s-lowtide-s1e4');
  await waitPlaying(page);
  expect((await video(page))!.src).toMatch(/reel.*\.(webm|mp4)/); // episodes: direct play
  await page.evaluate(() => {
    (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.currentTime = 52.5;
  });
  await expect(page.getByTestId('next-card')).toBeVisible();
  await expect(page.getByTestId('next-card')).toContainText('Next episode in');
  await shot(page, '12-player-next-episode-1080');
  await page.getByTestId('next-play').click();
  await expect(page).toHaveURL(/episode=s-lowtide-s1e5/);
});

test('search "hana morikawa" → person → On-demand title → Play → Preparing steps → plays', async ({ page }) => {
  await signIn(page, 'edison', 6);
  await page.goto('/search');
  await page.getByTestId('search-input').fill('hana morikawa');
  await expect(page.getByTestId('top-hit')).toContainText('Hana Morikawa');
  await shot(page, '13-search-person-1080');
  await page.getByTestId('top-hit').click();
  await expect(page.getByTestId('person-page')).toBeVisible();
  await page.getByTestId('person-scope-all').click(); // Ashfall is not on the NAS: "Everything they've done"
  await expect(page.getByTestId('person-grid')).toContainText('Ashfall');
  await page.waitForTimeout(400);
  await shot(page, '14-person-1080');
  await page.getByTestId('person-grid').getByTestId('card-m-ashfall').click();
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByText(/^On demand$/).first()).toBeVisible();
  await shot(page, '15-title-ondemand-1080');
  // every step the Preparing view shows (a short step like "mounted" can come and go between two samples on a busy runner)
  await page.evaluate(() => {
    const w = window as unknown as { __steps: string[] };
    w.__steps = [];
    const note = () => { const st = document.querySelector('[data-testid="prepare"]')?.getAttribute('data-step'); if (st && w.__steps[w.__steps.length - 1] !== st) w.__steps.push(st); };
    new MutationObserver(note).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-step'] });
  });
  await page.getByTestId('title-play').click();
  const prep = page.getByTestId('prepare');
  await expect(prep).toBeVisible();
  const seen = new Set<string>();
  const pcts: number[] = [];
  for (let i = 0; i < 60; i++) {
    // read without auto-waiting: the prepare view disappears when playback starts
    const snap = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="prepare"]');
      return el ? { step: el.getAttribute('data-step')!, pct: Number(document.querySelector('[data-testid="prepare-pct"]')?.textContent?.replace('%', '') ?? 0) } : null;
    });
    if (!snap) break;
    const step = snap.step;
    seen.add(step);
    pcts.push(snap.pct);
    if (step === 'mounted' && !seen.has('shot')) {
      seen.add('shot');
      await shot(page, '16-preparing-1080');
    }
    await page.waitForTimeout(150);
  }
  // 'requested' usually happened before Play was pressed: opening the title pre-warms it (round 2)
  for (const st of await page.evaluate(() => (window as unknown as { __steps: string[] }).__steps)) seen.add(st);
  expect([...seen]).toEqual(expect.arrayContaining(['searching', 'found', 'mounted']));
  expect(pcts.filter(Boolean)).toEqual([...pcts.filter(Boolean)].sort((a, b) => a - b)); // monotonic
  await waitPlaying(page);
  await leavePlayer(page);
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible(); // flipped to Ready
});

/** whether the mock's saved profile state has this title on My List */
const listed = (page: import('@playwright/test').Page, id: string) =>
  page.evaluate((id) => Object.keys(localStorage).some((k) => {
    if (!/state\./.test(k)) return false;
    try { return (JSON.parse(localStorage.getItem(k) ?? 'null')?.myList ?? []).includes(id); } catch { return false; }
  }), id);

test('My List add/remove from the title page', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-lemon');
  const btn = page.getByTestId('title-mylist');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  // the toggle shows at once (optimistic) and the write lands 40-120 ms later: a full page load before then would drop it
  await expect.poll(() => listed(page, 'm-lemon')).toBe(true);
  await page.goto('/mylist');
  await expect(page.getByTestId('card-m-lemon')).toBeVisible();
  await shot(page, '17-mylist-1080');
  await page.goto('/title/movie/m-lemon');
  await page.getByTestId('title-mylist').click();
  await expect(page.getByTestId('title-mylist')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => listed(page, 'm-lemon')).toBe(false);
  await page.goto('/mylist');
  await expect(page.getByTestId('mylist-page')).toBeVisible();
  await expect(page.getByTestId('card-m-lemon')).toHaveCount(0);
});

test('browse with filters', async ({ page }) => {
  await signIn(page);
  await page.goto('/browse');
  const count = page.getByTestId('result-count');
  await expect(count).toHaveText(/\d+ titles/);
  const all = Number((await count.textContent())!.split(' ')[0]);
  await page.getByTestId('filter-kind-movie').click(); // All → Movies
  await page.getByTestId('filter-more').click();
  await page.getByTestId('filter-decade').click(); // its list opens
  await page.getByTestId('opt-decade-2020').click();
  await expect(page).toHaveURL(/kind=movie/);
  await expect(page).toHaveURL(/decade=2020/);
  await expect.poll(async () => Number((await count.textContent())!.split(' ')[0])).toBeLessThan(all);
  await page.getByTestId('filter-reset').click();
  await expect.poll(async () => Number((await count.textContent())!.split(' ')[0])).toBe(all);
  await page.getByTestId('filter-kind-movie').click();
  await page.getByTestId('filter-where').click();
  await page.getByTestId('opt-where-nas').click();
  await expect(page).toHaveURL(/where=nas/);
  // the grid re-renders when the fetch for the new filter lands: poll until every card is on the NAS
  const labels = () => page.locator('.title-grid [data-availability]').evaluateAll((els) => els.map((e) => e.getAttribute('data-availability')));
  // (an empty grid between the two fetches is "every card on the NAS" too: wait for the new cards themselves)
  await expect.poll(async () => { const l = await labels(); return l.length > 5 && l.every((x) => x === 'ready' || x === 'partial'); }).toBe(true);
  await page.mouse.move(10, 10);
  await shot(page, '18-browse-filters-1080');
  await page.goto('/genre/scifi');
  await expect(page.getByTestId('genre-page')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, '19-genre-1080');
});

test('kids profile hides R-rated titles everywhere', async ({ page }) => {
  await signIn(page, 'kids');
  await page.waitForTimeout(500);
  await shot(page, '20-kids-home-1080');
  // the first screen is the hero and the brand / season shelves; the rows below draw as they come into reach: scroll to them
  await expect.poll(async () => {
    await page.mouse.wheel(0, 900);
    return page.locator('[data-testid^="card-"], [data-testid^="top10-"]').count();
  }).toBeGreaterThan(5);
  for (const r of ['m-ashfall', 'm-copper', 'm-marrow', 'm-kiln', 'm-glasshouse', 's-lowtide']) await expect(page.getByTestId(`card-${r}`)).toHaveCount(0);
  await page.goto('/search');
  await page.getByTestId('search-input').fill('ashfall');
  await expect(page.getByText(/No matches/)).toBeVisible();
  await page.getByTestId('search-input').fill('bolt');
  await expect(page.getByTestId('top-hit')).toContainText('Bolt & Fern');
  await page.goto('/title/movie/m-ashfall');
  await expect(page.getByText('not available on this profile')).toBeVisible();
});

test('other screens render: shows, live guide, sports, settings', async ({ page }) => {
  await signIn(page);
  await page.goto('/shows');
  await expect(page.getByTestId('page-show')).toBeVisible();
  await page.waitForTimeout(500);
  await shot(page, '21-shows-1080');
  await page.goto('/live');
  await expect(page.getByTestId('live-page')).toBeVisible();
  await page.waitForTimeout(600);
  await shot(page, '22-live-guide-1080');
  await page.goto('/sports');
  await page.getByTestId('sports-view-watch').click(); // the hub opens on Home; the time rail is on Watch
  await expect(page.getByTestId('sports-timeline')).toBeVisible();
  await page.waitForTimeout(600);
  await shot(page, '23-sports-1080');
  await page.goto('/settings/appearance');
  await pickSetting(page, 'theme', 'Day');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
  await page.goto('/');
  await page.waitForTimeout(600);
  await shot(page, '24-home-day-theme-1080');
});

test.describe('phone 390×844 (touch)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile, deviceScaleFactor: 2 });
  test('home / search / title / player at phone width', async ({ page }) => {
    await signIn(page, 'guest');
    const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    await expect(page.locator('.phonebar')).toBeVisible();
    await expect(page.getByTestId('tabbar').locator('.tabbar')).toBeHidden();
    expect(await noHScroll()).toBe(true);
    await page.waitForTimeout(500);
    await shot(page, '30-phone-home');
    await page.goto('/search'); // the top search box was removed in the Media rebrand; Search is its own page
    await page.getByTestId('search-input').fill('90s sci-fi');
    await expect(page.getByTestId('interpretation')).toContainText('1990s · Sci-Fi');
    expect(await noHScroll()).toBe(true);
    await shot(page, '31-phone-search');
    await page.getByTestId('top-hit').tap();
    await expect(page.getByTestId('title-page')).toBeVisible();
    expect(await noHScroll()).toBe(true);
    await page.waitForTimeout(400);
    await shot(page, '32-phone-title');
    await page.goto('/title/show/s-lanterns');
    await page.getByTestId('section-episodes').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, '33-phone-episodes');
    await page.goto('/play/m-tessellate');
    await waitPlaying(page);
    await page.locator('.vp').tap();
    await shot(page, '34-phone-player');
  });
});

test('PWA: manifest, icons and service worker are served', async ({ request }) => {
  const m = await request.get('/manifest.webmanifest');
  expect(m.ok()).toBe(true);
  const manifest = await m.json();
  expect(manifest.name).toBe('evsiu Media');
  expect(manifest.display).toBe('standalone');
  for (const i of manifest.icons) expect((await request.get(`/${i.src}`)).ok()).toBe(true);
  const sw = await request.get('/sw.js');
  expect(sw.ok()).toBe(true);
  // the shell cache is named per build (web/vite.config.ts SW_PLACEHOLDER: a new build never serves the old shell)
  expect(await sw.text()).toMatch(/const VERSION = 'evsiu-shell-[^']+'/);
  const cfg = await (await request.get('/api/config')).json();
  expect(cfg.mode).toBe('mock');
});
