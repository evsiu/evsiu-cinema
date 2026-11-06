// The season / holiday row on Home (mock): no heading, tiles centred in the row, each name sized to its tile without clipping or covering the art.
// Synthetic names come from ?seasonFx=<n> (web/src/components/seasonFixtures.ts): Halloween, Thanksgiving (coming up), Christmas,
// Native American Heritage Month, Lunar New Year, Fourth of July Weekend, Black History Month.
import { expect, test, type Page } from '@playwright/test';

test.setTimeout(240_000);

const VPS = [
  { name: 'tv1080', w: 1920, h: 1080, tv: true, floor: 22 },
  { name: 'tv720', w: 1280, h: 720, tv: true, floor: 15 },
  { name: 'tablet820', w: 820, h: 1180, tv: false, floor: 11 },
  { name: 'phone390', w: 390, h: 844, tv: false, floor: 11 },
];

const signedIn = new WeakSet<Page>();
async function open(page: Page, vp: (typeof VPS)[number], n: number) {
  const q = vp.tv ? '&layout=tv' : '';
  await page.setViewportSize({ width: vp.w, height: vp.h });
  if (!signedIn.has(page)) {
    await page.goto(`/profiles?mockSpeed=6${q}`);
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.goto(`/profiles?mockSpeed=6${q}`);
    await page.getByTestId('profile-edison').click();
    await expect(page.getByTestId('home')).toBeVisible();
    signedIn.add(page);
  }
  await page.goto(`/?date=2026-10-20&seasonFx=${n}${q}`);
  await expect(page.getByTestId('season-shelf')).toBeVisible();
  await expect(page.locator('[data-testid="season-shelf"] .brand-tile')).toHaveCount(n);
  await page.evaluate(() => document.querySelector('[data-testid="season-shelf"]')!.scrollIntoView({ block: 'center' }));
  await page.mouse.move(1, 1); // a hovered tile is scaled up: keep the pointer off the row
  await page.waitForTimeout(1800);
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const shelf = document.querySelector('[data-testid="season-shelf"]') as HTMLElement;
    const track = shelf.querySelector('.brand-track') as HTMLElement;
    const tr = track.getBoundingClientRect();
    const cs = getComputedStyle(track);
    const cl = tr.left + parseFloat(cs.paddingLeft);
    const cr = tr.right - parseFloat(cs.paddingRight);
    const tiles = [...shelf.querySelectorAll('.brand-tile')].map((t) => {
      const r = t.getBoundingClientRect();
      const text = t.querySelector('.bt-text') as HTMLElement;
      const title = t.querySelector('.bt-title') as HTMLElement;
      const tt = title.getBoundingClientRect();
      const x = text.getBoundingClientRect();
      return {
        id: t.getAttribute('data-testid')!, left: r.left, right: r.right, w: r.width, h: r.height, top: r.top,
        label: x.height, fs: parseFloat(getComputedStyle(title).fontSize), clip: title.scrollHeight - title.clientHeight, clipW: title.scrollWidth - title.clientWidth,
        inside: tt.left >= r.left - 1 && tt.right <= r.right + 1 && tt.top >= r.top - 1 && tt.bottom <= r.bottom + 1, lines: Math.round(title.clientHeight / (parseFloat(getComputedStyle(title).lineHeight) || 1)),
        titleAttr: t.getAttribute('title'), aria: t.getAttribute('aria-label'), text: title.textContent,
      };
    });
    return { heads: shelf.querySelectorAll('.row-head, h2').length, aria: shelf.getAttribute('aria-label'), cl, cr, fit: track.scrollWidth <= track.clientWidth + 1, scrollLeft: track.scrollLeft, tiles, vw: window.innerWidth };
  });

for (const vp of VPS) {
  test(`${vp.name}: no heading, tiles centred for 1, 2, 3 and 5 names`, async ({ page }) => {
    for (const n of [1, 2, 3, 5]) {
      await open(page, vp, n);
      const m = await measure(page);
      expect(m.heads, 'no heading above the row').toBe(0);
      expect(m.aria).toBe('Seasons and holidays');
      if (m.fit) {
        const left = m.tiles[0]!.left - m.cl;
        const right = m.cr - m.tiles[n - 1]!.right;
        expect(Math.abs(left - right), `${vp.name} n=${n}: drift ${left.toFixed(1)} vs ${right.toFixed(1)}`).toBeLessThanOrEqual(2);
      } else {
        expect(m.scrollLeft, 'an overflowing row starts at its start').toBe(0);
        expect(Math.abs(m.tiles[0]!.left - m.cl)).toBeLessThanOrEqual(2);
      }
      // page centre too: the row's content box is symmetric in the viewport
      if (m.fit) expect(Math.abs((m.tiles[0]!.left + m.tiles[n - 1]!.right) / 2 - m.vw / 2)).toBeLessThanOrEqual(3);
    }
  });

  test(`${vp.name}: names fit - no clipping, label <= 35% of the tile, floors, full name kept`, async ({ page }) => {
    await open(page, vp, 7);
    const m = await measure(page);
    for (const t of m.tiles) {
      expect(t.clip, `${t.text} clipped vertically`).toBeLessThanOrEqual(1);
      expect(t.clipW, `${t.text} clipped sideways`).toBeLessThanOrEqual(1);
      expect(t.inside, `${t.text} inside tile`).toBe(true);
      expect(t.label / t.h, `${t.text} label share`).toBeLessThanOrEqual(0.35 + 0.01);
      expect(t.fs, `${t.text} size floor`).toBeGreaterThanOrEqual(vp.floor - 0.01);
      expect(t.titleAttr).toBe(t.text);
      expect(t.aria).toContain(t.text!);
    }
    const by = (s: string) => m.tiles.find((t) => t.text === s)!;
    expect(by('Halloween').fs).toBeGreaterThan(by('Native American Heritage Month').fs);
    expect(by('Black History Month').fs).toBeGreaterThanOrEqual(by('Native American Heritage Month').fs);
  });

  test(`${vp.name}: D-pad walks every tile of an overflowing row, each reachable on screen`, async ({ page }) => {
    await open(page, vp, 7);
    const ids = (await measure(page)).tiles.map((t) => t.id);
    let found = false;
    for (let i = 0; i < 4 && !found; i++) {
      found = (await page.getByTestId(ids[0]!).getAttribute('data-focused')) === 'true';
      if (!found) await page.keyboard.press('ArrowDown');
    }
    expect(found, 'first season tile gets D-pad focus').toBe(true);
    for (let i = 1; i < ids.length; i++) {
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId(ids[i]!)).toHaveAttribute('data-focused', 'true');
    }
    await page.waitForTimeout(500);
    const r = await page.getByTestId(ids[ids.length - 1]!).boundingBox();
    expect(r!.x + r!.width).toBeLessThanOrEqual(vp.w + 1);
    expect(r!.x).toBeGreaterThanOrEqual(-1);
  });
}
