// Every button that is meant to be Liquid Glass stays glass in every state (Edison, 11 Dec 2026: "the + button is sometimes not liquid glass",
// "the info button too is sometimes matte ... we cant have this happen for any of the buttons anywhere", "like the ones that are supposed to be liquid glass").
// Three ways they went matte, each locked in here:
//  - selected / focused with a mouse: the D-pad focus plate (a blue-grey gradient, no rim) was used outside D-pad mode, so the banner + on Movies and
//    Shows (opened focused) and the info button after coming back from a title page were grey discs;
//  - a button the page focuses in code matches :focus-visible, which drew the same plate (Settings opened with "Change picture" grey);
//  - hovered / focused must not swap the material either (same rim, a backdrop filter, at most a slightly brighter tint);
//  - a fading page or a masked row: a lens under an ancestor with opacity < 1 / filter / mask is painted solid black (glass/manager.ts underBackdropRoot).
// Scope: web layout, mouse mode (no html.kbd). The TV / D-pad focus plate is the deliberate Apple TV focus look and is not checked here.
import { expect, test, type Page } from '@playwright/test';

/** the buttons the app means to be glass (glass/manager.ts GLASS_SEL, the button groups); selected chips (.on) and the solid primary button are not glass on purpose */
const GLASS_BUTTONS = '.btn:not(.btn-primary):not(.btn-solid), .chip:not(.on), .icon-btn.glass, .route-back, .page-find.glass';
const PAGES = ['/', '/movies', '/shows', '/title/movie/m-meridian', '/title/show/s-lowtide', '/browse', '/search', '/live', '/settings', '/collections'];

async function signIn(page: Page) {
  // a desktop with plenty of cores: Auto glass picks the full (lens) tier, as on Edison's PC
  await page.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 16 }));
  await page.goto('/profiles?mockSpeed=6&layout=web&glass=full');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web&glass=full');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the alpha of an rgba() fill (hover may lift the thin tint a little, 0.05 -> 0.16; the D-pad plate replaced it with an opaque gradient and no rim) */
const tint = (c: string) => { const m = c.match(/[\d.]+/g) || []; return m.length === 4 ? +m[3] : m.length ? 1 : 0; };
type Look = { name: string; bg: string; rim: boolean; bdf: string };
/** the material of every on-screen glass button, keyed by a probe index */
const looks = (page: Page) => page.evaluate((sel) => {
  const out: Record<string, Look> = {};
  for (const e of document.querySelectorAll<HTMLElement>('[data-probe]')) {
    const s = getComputedStyle(e);
    out[e.dataset.probe!] = { name: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30), bg: s.backgroundColor, rim: s.backgroundImage.includes('url('), bdf: s.backdropFilter };
  }
  void sel;
  return out;
}, GLASS_BUTTONS);

test.describe('glass buttons stay glass', () => {
  test.setTimeout(240_000);

  test('rest, hover and mouse focus share one material on every main page', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);
    const bad: string[] = [];
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForTimeout(2500);
      await page.mouse.move(2, 898);
      const n = await page.evaluate((sel) => {
        document.querySelectorAll('[data-probe]').forEach((e) => e.removeAttribute('data-probe'));
        const els = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 16 && r.height > 16 && r.top >= 0 && r.bottom <= innerHeight && !e.hasAttribute('data-gl-nested') && e.hasAttribute('data-gl');
        });
        els.forEach((e, i) => e.setAttribute('data-probe', String(i)));
        return els.length;
      }, GLASS_BUTTONS);
      expect(n, `${path}: glass buttons on screen`).toBeGreaterThan(0);
      // the page may open with one of them focused (the Movies banner + did): rest = nothing focused
      await page.evaluate(() => document.querySelectorAll('[data-probe].is-focused').forEach((e) => e.classList.remove('is-focused')));
      await page.waitForTimeout(150);
      const rest = await looks(page);
      for (const [i, l] of Object.entries(rest)) if (!l.rim || l.bdf === 'none') bad.push(`${path} ${l.name} at rest: rim ${l.rim} backdrop ${l.bdf}`);
      for (let i = 0; i < n; i++) {
        const el = page.locator(`[data-probe="${i}"]`);
        for (const state of ['hover', 'focused'] as const) {
          if (state === 'hover') await el.hover({ timeout: 2000 }).catch(() => {});
          else await el.evaluate((e) => e.classList.add('is-focused'));
          await page.waitForTimeout(200);
          const l = (await looks(page))[i];
          const r = rest[i];
          if (l && r && (tint(l.bg) > tint(r.bg) + 0.2 || l.rim !== r.rim || l.bdf === 'none')) bad.push(`${path} ${r.name} ${state}: ${r.bg} rim ${r.rim} -> ${l.bg} rim ${l.rim} backdrop ${l.bdf}`);
        }
        await el.evaluate((e) => e.classList.remove('is-focused'));
        await page.mouse.move(2, 898);
      }
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  test('Movies and Shows open on Play, not on the banner +', async ({ page }) => {
    await signIn(page);
    for (const path of ['/movies', '/shows']) {
      await page.goto(path);
      await expect.poll(() => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid'))).toBe('hero-play');
    }
  });

  test('no lens button sits under a fading or masked ancestor (it would paint black)', async ({ page }) => {
    await signIn(page);
    const hits: string[] = [];
    await page.exposeFunction('__glassHit', (s: string) => hits.push(s));
    await page.addInitScript(() => {
      const tick = () => {
        for (const el of document.querySelectorAll<HTMLElement>('[data-gl="lens"]')) {
          for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
            const s = getComputedStyle(a);
            if (parseFloat(s.opacity) < 1 || s.filter !== 'none' || (s.maskImage && s.maskImage !== 'none')) {
              (window as unknown as { __glassHit: (s: string) => void }).__glassHit(`${location.pathname} ${el.getAttribute('aria-label') || el.textContent?.trim()} under ${a.className}`);
              break;
            }
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    for (const path of ['/', '/movies', '/title/movie/m-meridian', '/browse', '/search']) {
      await page.goto(path);
      await page.waitForTimeout(2500);
    }
    // in-app: open a title and come back (page-in fades both ways)
    await page.goto('/');
    await page.waitForTimeout(1500);
    await page.getByTestId('hero-info').click();
    await page.waitForTimeout(1500);
    await page.goBack();
    await page.waitForTimeout(1500);
    expect([...new Set(hits)], [...new Set(hits)].join('\n')).toEqual([]);
  });
});
