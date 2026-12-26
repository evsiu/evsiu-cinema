// The TV's top bar covers nothing: on every page with the bar, the first words and controls start below it (23 Dec 2026: the bar grew for
// full-width TV pages, and the Search page, which had its own fixed offset, slid under it).
import { expect, test } from '@playwright/test';

const PAGES = [
  '/', '/movies', '/shows', '/sports', '/live', '/live/channels', '/live/recordings', '/mylist', '/downloads', '/search', '/settings', '/settings/playback', '/settings/stats',
  '/browse', '/collections', '/collections/anime', '/genre/scifi', '/service/netflix', '/brand/marvel', '/theme/reality', '/person/p-elias', '/title/movie/m-meridian', '/title/show/s-lowtide',
  '/sports/league/nba', '/sports/team/nba/1', '/sports/player/nba/100001', '/sports/f1', '/sports/cricket', '/sports/olympics',
];

// the two page widths the bigger bar is for (Zidoo, Samsung, LG), a Fire TV's 960 px page, and an upright tablet
for (const [w, h, layout] of [[1920, 1080, 'tv'], [1280, 720, 'tv'], [960, 540, 'tv'], [820, 1180, 'web']] as const) {
  test(`${layout === 'tv' ? 'TV' : 'tablet'} top bar covers nothing at ${w}x${h}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/profiles?layout=${layout}&mockSpeed=6`);
    await page.getByTestId('profile-edison').click();
    await expect(page.getByTestId('home')).toBeVisible();
    const bad: string[] = [];
    for (const path of PAGES) {
      await page.goto(`${path}?layout=${layout}&mockSpeed=6`);
      await page.waitForTimeout(1200);
      bad.push(...(await page.evaluate((path) => {
        if (scrollY > 0) scrollTo(0, 0);
        const shown = (e: Element) => (e as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const bars = ['.tabbar', '.tabbar-wrap .brand-seal', '.tabbar-wrap .top-right'].map((s) => document.querySelector(s)).filter((e): e is Element => !!e && shown(e)).map((e) => e.getBoundingClientRect());
        if (!bars.length) return [`${path}: no top bar`];
        const out: string[] = [];
        for (const e of document.querySelectorAll('.page :is(button, a, input, h1, h2, h3, p, span, .search-box, .tabs, .chip, .seg)')) {
          // not counted: the banner's art, a team page's backdrop picture, and Settings' category list (it scrolls by itself under the bar)
          if (e.closest('.tabbar-wrap, .hero, [aria-hidden="true"], .pe-team-face, .set-nav-item') || !shown(e)) continue;
          const r = e.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) continue;
          if (bars.some((b) => r.left < b.right && r.right > b.left && r.top < b.bottom + 1 && r.bottom > b.top)) out.push(`${path}: ${e.tagName.toLowerCase()}.${e.className} "${(e.textContent ?? '').trim().slice(0, 30)}" at ${Math.round(r.top)}-${Math.round(r.bottom)}, bar ends at ${Math.round(bars[0]!.bottom)}`);
        }
        return out.slice(0, 4);
      }, path)));
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });
}
