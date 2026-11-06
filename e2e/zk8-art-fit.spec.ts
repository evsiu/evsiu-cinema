// Art-fit sweep + regression: every <img class="art"> on the main pages, at TV 1920x1080 / 1280x720, tablet and phone, with synthetic pictures of awkward
// shapes (tall, 1:2, square, tiny, 2.39:1, a poster used as a backdrop; each with a "face" 3 % from its top edge, e2e/support/artFit.ts).
// Asserts: nothing is stretched, nothing is requested far above what it is shown at (TV: never above 1920), nothing blurry from a too-small request,
// the hero's focal position keeps heads in (the CSS vars), and a picture that does not fit its slot is letterboxed (object-fit: contain), not cropped to a sliver.
// ART_SHOTS=1 writes pictures to test-results/art-fit/<viewport>-<page>.png (LOOK at them).
import { expect, test } from '@playwright/test';
import { VPS } from './support/sportsLayout';
import { forceShapes, installArtRoutes, measureArt, shapeFor, signInArt, type ImgInfo } from './support/artFit';

const PAGES = [
  { name: 'home', url: '/' },
  { name: 'movies', url: '/movies' },
  { name: 'shows', url: '/shows' },
  { name: 'title-movie', url: '/title/movie/m-meridian' },
  { name: 'title-show', url: '/title/show/s-lowtide' },
  { name: 'search', url: '/search?q=the' },
  { name: 'mylist', url: '/mylist' },
  { name: 'browse', url: '/browse' },
];
const only = (process.env.ART_VP ?? 'tv1080,tv720,tablet,phone').split(',');

// 'mixed': every shape in rotation (the odd ones must be letterboxed, never stretched); 'normal': TMDB-shaped art (16:9 backdrops, 2:3 posters, 16:9 stills) with a head near the top edge
for (const pass of ['mixed', 'normal'] as const)
for (const vp of VPS.filter((v) => only.includes(v.name))) {
  test(`art fit (${pass}) on ${vp.name}: nothing stretched, requested at the right size, heads kept in`, async ({ browser }) => {
    test.setTimeout(300_000);
    forceShapes(pass === 'normal' ? { backdrop: 'bd-16x9', poster: 'poster-2x3', still: 'still-16x9' } : {});
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    const reqs = await installArtRoutes(page);
    await signInArt(page, vp);
    const bad: string[] = [];
    const seen = new Set<string>();
    for (const d of PAGES) {
      await page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, d.url);
      await page.waitForTimeout(2200);
      await page.evaluate(() => window.scrollTo(0, 0));
      if (process.env.ART_SHOTS) await page.screenshot({ path: `test-results/art-fit/${vp.name}-${pass}-${d.name}.png` });
      const infos: ImgInfo[] = await measureArt(page);
      for (const i of infos) {
        const m = /^art:(\w+):(.+)$/.exec(i.src);
        const tag = `${d.name} ${i.where} ${i.src} nat ${i.nat.join('x')} box ${i.box.join('x')} fit ${i.fit}`;
        if (i.stretched) bad.push(`STRETCHED ${tag}`);
        if (!m) continue;
        seen.add(`${m[1]}:${shapeFor(m[1], m[2]).name}`);
        const orig = shapeFor(m[1], m[2]);
        // a cover fit in a tall slot needs the picture as wide as the slot is tall x its own aspect (a phone hero shows a slice of a 16:9 picture)
        const want = Math.max(i.cssW, (i.box[1] * orig.w) / orig.h) * i.dpr;
        // blurry: the picture is smaller than the box it fills although the source had more (the request was too small); allow the 1.1 lift
        if (i.req && i.req < Math.min(want * 0.9, orig.w) - 1 && i.fit === 'cover') bad.push(`SMALL REQUEST ${i.req} < ${Math.round(want)} (source ${orig.w}) ${tag}`);
        // oversized: far more than the box needs (a TV never asks above 1920)
        if (i.req && Math.min(i.req, orig.w) > Math.max(want * 2.6, 480)) // the proxy never enlarges: what is sent is min(request, source)
           bad.push(`OVERSIZED REQUEST ${i.req} for ${Math.round(want)} css px ${tag}`);
        if (vp.tv && i.req && i.req > 1920) bad.push(`TV REQUEST > 1920: ${i.req} ${tag}`);
        // a picture of the wrong shape for its slot must be shown whole over a fill, not cropped to a sliver
        const slotR = i.box[0] / i.box[1];
        const natR = i.nat[0] / i.nat[1];
        if (i.fit === 'cover' && i.box[0] > 40 && (Math.max(slotR / natR, natR / slotR) > 2.2) && !/tiny/.test(orig.name) && !(/hero-art|title-backdrop/.test(i.where) && slotR < 1)) bad.push(`CROPPED TO A SLIVER (slot ${slotR.toFixed(2)} vs picture ${natR.toFixed(2)}) ${tag}`);
      }
      if (d.name === 'home' || d.name === 'movies' || d.name === 'shows') {
        const hero = await page.evaluate(() => {
          const el = document.querySelector<HTMLImageElement>('.hero-img.in');
          const a = document.querySelector<HTMLElement>('[data-testid="hero-art"]');
          if (!el || !a) return null;
          return { pos: getComputedStyle(el).objectPosition, fy: getComputedStyle(a).getPropertyValue('--focal-y').trim() || getComputedStyle(document.documentElement).getPropertyValue('--focal-y').trim(), fit: getComputedStyle(el).objectFit, ar: el.dataset.ar, box: [el.offsetWidth, el.offsetHeight], nat: [el.naturalWidth, el.naturalHeight] };
        });
        if (hero) {
          const y = parseFloat(hero.pos.split(' ')[1]);
          if (hero.ar === 'land' || hero.ar === 'wide') {
            if (!(y <= 25)) bad.push(`HERO focal y ${hero.pos} (want <= 25 %) ${d.name} ${JSON.stringify(hero)}`);
            expect(parseFloat(hero.fy), `--focal-y ${hero.fy}`).toBeLessThanOrEqual(25);
            // the head sits 3 % from the picture's top: with this focal point at least 2 % of the picture height must still show above it ... i.e. the crop at the top is under the head's top edge
            const scale = Math.max(hero.box[0] / hero.nat[0], hero.box[1] / hero.nat[1]);
            const slack = hero.nat[1] * scale - hero.box[1];
            const cropTop = (slack * y) / 100;
            const headTop = hero.nat[1] * scale * 0.03;
            if (cropTop > headTop + 0.5) bad.push(`HERO crops the head: ${cropTop.toFixed(1)}px cut at the top, the head starts ${headTop.toFixed(1)}px down (${d.name})`);
          }
          if (hero.ar === 'portrait' || hero.ar === 'square') expect(hero.fit, 'a poster in the hero is shown whole').toBe(vp.w <= 760 && hero.ar === 'portrait' ? 'cover' : 'contain');
        }
      }
    }
    expect(seen.size, 'the sweep saw several shapes: ' + [...seen].join(', ')).toBeGreaterThanOrEqual(pass === 'mixed' ? 5 : 3);
    expect(reqs.length).toBeGreaterThan(10);
    await ctx.close().catch(() => undefined);
    expect(bad, bad.join('\n')).toEqual([]);
  });
}
