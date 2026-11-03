// Per-page tile picture audit (mock build by default). Walks every kind of tile page - Home, Movies, Shows, the collections hub and some
// curated collections, brand and service pages, Live, Sports - scrolls each rail end to end, and asserts that every tile that comes into view
// resolves to a poster / still / logo (no blank, stuck-loading or broken picture), and that the live previews on the page obey the preview
// policy of shared/live/previewDevice.ts for the device the browser is (desktop, reduced motion, no HLS engine).
//
// Against the NAS (nothing is started or built):  EVSIU_URL=http://nas:8080 EVSIU_PROFILE_TESTID=profile-<id> npm run audit:tiles:browser
// Pure rules: shared/catalog/tile-visual-audit.ts (tests/unit/tile-visual-audit.test.ts). Data-level audit: npm run audit:tiles:pages.
import { expect, test, type Page } from '@playwright/test';
import { previewPolicy } from '../shared/live/previewDevice';
import { auditPreviewState, auditProbes, type TileProbe } from '../shared/catalog/tile-visual-audit';
import { previewEnvOf, previewStateInPage, walkPage } from './support/tileProbe';

const PROFILE = process.env.EVSIU_PROFILE_TESTID ?? 'profile-edison';
const STRICT = process.env.TILE_AUDIT_STRICT === '1';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId(PROFILE).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const full = (page: Page) => page.evaluate(() => document.documentElement.classList.remove('glass-lite'));

function report(name: string, probes: TileProbe[]): string {
  const bad = auditProbes(probes, { strictPlaceholders: STRICT });
  return bad.map((f) => `${name} rail ${f.rail} #${f.index} "${f.label}": ${f.problems.join('; ')}`).join('\n');
}

/** pages that must show at least this many tiles in the mock catalogue (so a walker that sees nothing cannot pass) */
const MIN_TILES: Record<string, number> = { home: 12, movies: 12, shows: 12, 'brand disney': 4, 'service netflix': 8 };

const PAGES: [string, string][] = [
  ['home', '/'],
  ['movies', '/movies'],
  ['shows', '/shows'],
  ['collections hub', '/collections'],
  ['brand disney', '/brand/disney'],
  ['brand marvel', '/brand/marvel'],
  ['service netflix', '/service/netflix'],
  ['browse', '/browse'],
  ['live', '/live'],
  ['sports', '/sports'],
];

test.describe('every visible tile resolves to a picture', () => {
  for (const [name, route] of PAGES) {
    test(`${name} (${route})`, async ({ page }) => {
      test.setTimeout(150_000);
      await signIn(page);
      await page.goto(route);
      await full(page);
      const probes = await walkPage(page, name);
      // a page may legitimately have no tiles (Live without favourites, an empty brand): the audit is about the ones that are there
      const msg = report(name, probes);
      expect(probes.length, `${name} showed too few tiles to audit`).toBeGreaterThanOrEqual(MIN_TILES[name] ?? 0);
      expect(msg, `${probes.length} tiles seen on ${route}\n${msg}`).toBe('');
    });
  }

  test('curated collections from the hub', async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await page.goto('/collections');
    await page.waitForTimeout(1500);
    const hrefs = await page.evaluate(() => Array.from(new Set(Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/collections/"]')).map((a) => a.getAttribute('href') ?? ''))).filter(Boolean).slice(0, 4));
    const problems: string[] = [];
    for (const h of hrefs) {
      await page.goto(h);
      await full(page);
      const probes = await walkPage(page, h, { maxStops: 6 });
      const msg = report(h, probes);
      if (msg) problems.push(msg);
    }
    expect(problems.join('\n')).toBe('');
  });
});

// ---- the live previews on a page against the device's preview policy ----
async function checkPolicy(page: Page, route: string, o: { reducedMotion?: boolean } = {}) {
  if (o.reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page);
  await page.goto(route);
  await page.waitForTimeout(3000);
  const env = await previewEnvOf(page);
  const policy = previewPolicy(env);
  const state = await page.evaluate(previewStateInPage);
  return { policy, state, problems: auditPreviewState(state, policy) };
}

test.describe('preview policy', () => {
  for (const route of ['/live', '/sports']) {
    test(`desktop: previews on ${route} stay inside the budget`, async ({ page }) => {
      const { policy, problems } = await checkPolicy(page, route);
      expect(problems, JSON.stringify(policy)).toEqual([]);
    });
  }

  test.describe('reduced motion keeps every tile on its still', () => {
    test('/live', async ({ page }) => {
      const { policy, state, problems } = await checkPolicy(page, '/live', { reducedMotion: true });
      expect(policy.mode).toBe('still');
      expect(policy.reason).toBe('reduced-motion');
      expect(state.playing).toBe(0);
      expect(problems).toEqual([]);
    });
  });

  test.describe('a browser with no HLS engine keeps stills', () => {
    test('/live', async ({ page }) => {
      await page.addInitScript(() => {
        delete (window as unknown as { MediaSource?: unknown }).MediaSource;
        delete (window as unknown as { ManagedMediaSource?: unknown }).ManagedMediaSource;
        HTMLMediaElement.prototype.canPlayType = () => '';
      });
      const { policy, state, problems } = await checkPolicy(page, '/live');
      expect(policy.mode).toBe('still');
      expect(policy.reason).toBe('no-playback-engine');
      expect(state.playing).toBe(0);
      expect(problems).toEqual([]);
    });
  });
});
