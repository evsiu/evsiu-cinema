// The banner's rules (web/src/components/heroRules.ts), watched frame by frame over two rotations with trailers playing: every
// sample shows exactly one title, its picture is really drawn (or its trailer is), its logo / name is there, one dot is lit, and
// a trailer is never on screen for a title other than the one shown. (Edison, 12 Dec 2026: "sometimes it glitches on what it shows")
import { expect, test } from '@playwright/test';

test('banner: every frame shows one whole title (picture or trailer, name, dot) through rotations and trailers', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.mouse.move(1900, 1070); // the pointer off the banner, no keys: it rotates by itself
  await expect(page.locator('.hero-img.in')).toHaveCount(1);
  await page.evaluate(() => {
    const w = window as unknown as { __heroSamples: unknown[] };
    w.__heroSamples = [];
    const tick = () => {
      const hero = document.querySelector('[data-testid="hero"]');
      const ins = hero ? [...hero.querySelectorAll<HTMLImageElement>('.hero-img.in')] : [];
      const img = ins[0];
      const logo = hero?.querySelector<HTMLImageElement>('.hero-logo img');
      const name = logo ? logo.alt : hero?.querySelector('.hero-title')?.textContent ?? '';
      const pv = hero?.querySelector('[data-testid="hero-preview"]');
      const pvOn = !!pv && pv.classList.contains('tp-on') && Number(getComputedStyle(pv).opacity) > 0.5;
      const pvVideo = pv?.querySelector('video') as HTMLVideoElement | null;
      w.__heroSamples.push({
        at: Math.round(performance.now()),
        hero: !!hero,
        ins: ins.length,
        op: img ? getComputedStyle(img).opacity : '-', pvCls: pv?.className ?? '', pvOp: pv ? getComputedStyle(pv).opacity : '-',
        drawn: !!img && img.complete && img.naturalWidth > 0 && Number(getComputedStyle(img).opacity) > 0.2,
        src: img?.getAttribute('src') ?? '',
        name: (name ?? '').trim(),
        dots: hero ? hero.querySelectorAll('.hero-dots button.on').length : -1,
        pvOn,
        pvFrame: !!pvVideo && pvVideo.readyState >= 2,
      });
    };
    setInterval(tick, 150);
  });
  // two rotations (each: a slide of at least 9 s, a trailer that holds it at most 24 s)
  const changes = async () => ((await page.evaluate(() => (window as unknown as { __heroSamples: { name: string }[] }).__heroSamples)) ?? []).filter((s, k, a) => k > 0 && a[k - 1]!.name !== s.name).length;
  await expect.poll(changes, { timeout: 120_000, intervals: [2000] }).toBeGreaterThanOrEqual(2);
  const samples = await page.evaluate(() => (window as unknown as { __heroSamples: { at: number; hero: boolean; ins: number; drawn: boolean; src: string; name: string; dots: number; pvOn: boolean; pvFrame: boolean }[] }).__heroSamples);
  expect(samples.length).toBeGreaterThan(100);
  const bad = samples.filter((s) => !s.hero || s.ins !== 1 || !s.name || s.dots !== 1);
  expect(bad, 'a frame without exactly one titled slide and one lit dot').toEqual([]);
  // the picture is drawn, or the trailer is on with a frame. A crossfade's new picture starts at opacity 0 (the old one fades out under it,
  // so the screen is not blank): its first ~half second may still read 0 while the fade's first frame is decoded and painted (a loaded CI
  // runner took two samples, 300 ms, to start it)
  const changedAt = (k: number) => { let j = k; while (j > 0 && samples[j - 1]!.src === samples[k]!.src) j--; return j > 0 ? samples[j]!.at : -1e9; };
  const blank = samples.filter((s, k) => !s.drawn && !(s.pvOn && s.pvFrame) && s.at - changedAt(k) > 450);
  if (blank.length) console.log('BLANK', JSON.stringify(blank.slice(0, 6)), 'of', samples.length, 'first at', blank[0]!.at, 'start', samples[0]!.at, JSON.stringify(samples.filter((s) => Math.abs(s.at - blank[0]!.at) < 700)));
  expect(blank, 'a frame with neither the picture nor the trailer').toEqual([]);
  // a trailer on screen right after the title changed would be the old title's trailer
  const stale = samples.filter((s, k) => k > 0 && s.pvOn && samples[k - 1]!.name !== s.name);
  expect(stale, "the previous title's trailer over a new title").toEqual([]);
  // and some samples really had a trailer playing (the test covers the trailer, not just the pictures)
  expect(samples.some((s) => s.pvOn && s.pvFrame)).toBe(true);
});
