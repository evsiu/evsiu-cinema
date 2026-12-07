// Round 45: phone & tablet polish. The same SPA runs in browsers and in the Android app on phones and tablets, so this walks every top-level
// page and the key flows on realistic device profiles (touch, DPR, notch / home-indicator insets) and asserts the things that regress silently:
//   • no horizontal page scroll, nothing poking out of the right edge outside a scroller;
//   • every control a finger can reach is at least 44 CSS px on its smaller side (a ::after that stretches the hit box counts);
//   • the fixed bars (top bar, Back, bottom tab bar, mini player) never overlap each other, never sit in the notch / home-indicator zones,
//     and the mini player clears the bottom tab bar;
// The TV layout is not measured here (layout-tv is covered by r34-layout, r36-rail-scroll, r16-spacing, r43-position-restore).
import { devices, expect, test, type CDPSession, type Page } from '@playwright/test';
import { waitForPlayback } from './support/player';
import { measure, type AuditResult } from './support/phoneAudit';

type Insets = { top: number; bottom: number; left: number; right: number };
interface Prof { name: string; desc: Record<string, unknown>; insets: Insets; phone: boolean }
const strip = (d: Record<string, any>) => { const { defaultBrowserType: _d, ...rest } = d; return rest; };
const PROFILES: Prof[] = [
  { name: 'iPhone 13 portrait', desc: strip(devices['iPhone 13']), insets: { top: 47, bottom: 34, left: 0, right: 0 }, phone: true },
  { name: 'iPhone 13 landscape', desc: strip(devices['iPhone 13 landscape']), insets: { top: 0, bottom: 21, left: 47, right: 47 }, phone: true },
  { name: 'iPhone 15 portrait', desc: strip(devices['iPhone 15']), insets: { top: 59, bottom: 34, left: 0, right: 0 }, phone: true },
  { name: 'iPhone 15 landscape', desc: strip(devices['iPhone 15 landscape']), insets: { top: 0, bottom: 21, left: 59, right: 59 }, phone: true },
  { name: 'Pixel 7 portrait', desc: strip(devices['Pixel 7']), insets: { top: 0, bottom: 0, left: 0, right: 0 }, phone: true },
  { name: 'Android 360x640', desc: { ...strip(devices['Pixel 7']), viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 } }, insets: { top: 0, bottom: 0, left: 0, right: 0 }, phone: true },
  { name: 'iPad 10th portrait', desc: strip(devices['iPad (gen 11)']), insets: { top: 24, bottom: 20, left: 0, right: 0 }, phone: false },
  { name: 'iPad 10th landscape', desc: strip(devices['iPad (gen 11) landscape']), insets: { top: 24, bottom: 20, left: 0, right: 0 }, phone: false },
  { name: 'Galaxy Tab S9', desc: strip(devices['Galaxy Tab S9']), insets: { top: 0, bottom: 0, left: 0, right: 0 }, phone: false },
];

const PAGES = [
  '/', '/movies', '/shows', '/browse', '/search', '/title/show/s-lowtide', '/title/movie/m-meridian', '/live', '/live/channels',
  '/sports', '/sports/league/nba', '/sports/team/nba/BOS', '/sports/game/nhl/nhl-2026-10-25-0', '/settings', '/profiles', '/collections',
  '/brand/disney', '/brand/season', '/service/netflix', '/downloads', '/mylist',
];

async function setInsets(page: Page, i: Insets): Promise<CDPSession | null> {
  if (process.env.NO_INSETS) return null;
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: i.top, bottom: i.bottom, left: i.left, right: i.right } } as never);
    return cdp;
  } catch {
    return null; // an engine without the override: the layout is still measured, just without a notch
  }
}

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the fixed bars against the notch / home-indicator zones */
async function barsInSafeArea(page: Page, ins: Insets): Promise<string[]> {
  return page.evaluate((s) => {
    const out: string[] = [];
    const vw = window.innerWidth, vh = window.innerHeight;
    // the top bar is a full-width transparent strip; what must clear the notch is what it holds
    const sels = ['[data-testid=tabbar] .brand', '[data-testid=tabbar] .top-right', '.phonebar', '.route-back', '[data-testid=mini-player]'];
    for (const sel of sels) {
      const e = document.querySelector<HTMLElement>(sel);
      if (!e) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || getComputedStyle(e).display === 'none') continue;
      if (getComputedStyle(e).position !== 'fixed' && !e.closest('[data-testid=tabbar]')) continue;
      if (r.bottom > vh - s.bottom + 0.5) out.push(`${sel} bottom ${Math.round(r.bottom)} > ${vh - s.bottom}`);
      if (r.top < s.top - 0.5) out.push(`${sel} top ${Math.round(r.top)} < ${s.top}`);
      if (r.left < s.left - 0.5) out.push(`${sel} left ${Math.round(r.left)} < ${s.left}`);
      if (r.right > vw - s.right + 0.5) out.push(`${sel} right ${Math.round(r.right)} > ${vw - s.right}`);
    }
    return out;
  }, ins);
}

/** measure at the top of the page and after scrolling through it (a control far down is only reachable once it is on screen) */
async function walk(page: Page): Promise<AuditResult> {
  const total: AuditResult = await measure(page);
  const h = await page.evaluate(() => ({ sh: document.documentElement.scrollHeight, vh: window.innerHeight }));
  const steps = Math.min(5, Math.ceil(h.sh / (h.vh * 0.85)) - 1);
  for (let i = 1; i <= steps; i++) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(i * h.vh * 0.85));
    await page.waitForTimeout(250);
    const r = await measure(page);
    total.small = Array.from(new Set([...total.small, ...r.small]));
    total.overlaps = Array.from(new Set([...total.overlaps, ...r.overlaps]));
    total.wide = Array.from(new Set([...total.wide, ...r.wide]));
    total.overflowX = Math.max(total.overflowX, r.overflowX);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return total;
}

for (const prof of PROFILES) {
  test.describe(prof.name, () => {
    test.use(prof.desc);

    test('every page: no sideways scroll, 44 px taps, fixed bars clear of each other and of the notch', async ({ page }) => {
      test.setTimeout(300_000);
      await setInsets(page, prof.insets);
      await signIn(page);
      const bad: string[] = [];
      for (const route of PAGES) {
        await page.goto(`${route}${route.includes('?') ? '&' : '?'}mockSpeed=6&date=2026-10-20`);
        await page.waitForTimeout(1300);
        const r = await walk(page);
        const tag = `${route}:`;
        if (r.overflowX > 1) bad.push(`${tag} page scrolls sideways by ${r.overflowX}px`);
        for (const w of r.wide) bad.push(`${tag} pokes out of the right edge: ${w}`);
        for (const s of r.small) bad.push(`${tag} tap target under 44px: ${s}`);
        for (const o of r.overlaps) bad.push(`${tag} fixed bars overlap: ${o}`);
        for (const z of await barsInSafeArea(page, prof.insets)) bad.push(`${tag} ${z}`);
      }
      expect(bad, bad.join('\n')).toEqual([]);
    });

    test('mini player: docked clear of the bottom tab bar and of the safe area, buttons are 44 px', async ({ page }) => {
      test.setTimeout(120_000);
      await setInsets(page, prof.insets);
      await signIn(page);
      await page.goto('/search?mockSpeed=6');
      // the page must be up first: a Search page still mounting writes its own URL (replaceState) over the push below
      await expect(page.getByTestId('search-page')).toBeVisible();
      await page.evaluate(() => { history.pushState({}, '', '/play/s-orbit?episode=s-orbit-s2e6&restart=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
      await waitForPlayback(page, 0.3);
      await page.goBack();
      await expect(page.getByTestId('mini-player')).toBeVisible();
      await page.waitForTimeout(500); // the dock's entry animation
      const r = await measure(page);
      const bad = [...r.overlaps.map((o) => `overlap: ${o}`), ...r.small.filter((s) => /mini/.test(s)).map((s) => `small: ${s}`), ...(await barsInSafeArea(page, prof.insets))];
      if (r.overflowX > 1) bad.push(`page scrolls sideways by ${r.overflowX}px`);
      expect(bad, bad.join('\n')).toEqual([]);
      await page.getByTestId('mini-close').click({ force: true });
    });
  });
}
