// Nothing above or on the play bar touches anything else (23 Dec, Edison on the Zidoo: "overlapping and way too close"):
// the scrub preview clears the whole bar, the playhead clears the times, a long chapter name ends in "…" and stays on one line.
import { expect, test } from '@playwright/test';

const LONG = 'Chapter 14: The Very Long Night Before the Last Flight Out of the City';
const SIZES = [
  { name: 'TV', w: 1920, h: 1080, q: '?layout=tv&' },
  { name: 'desktop', w: 1440, h: 900, q: '?' },
  { name: 'phone', w: 390, h: 844, q: '?' },
  { name: 'phone on its side', w: 844, h: 390, q: '?' },
];

for (const s of SIZES) {
  test(`the play bar's labels never overlap: ${s.name}`, async ({ page }) => {
    await page.setViewportSize({ width: s.w, height: s.h });
    // the mock film gets one very long chapter name and full-size preview pictures
    await page.route('**/assets/*.js', async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replaceAll('Act one', LONG).replace(/width: ?160, ?height: ?90, ?tileCols/g, 'width:320,height:180,tileCols');
      await route.fulfill({ response: res, body });
    });
    await page.goto(`/profiles${s.q}mockSpeed=6`);
    await page.getByTestId('profile-edison').click();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.goto(`/play/m-glasshouse${s.q}restart=1`);
    await page.waitForFunction(() => ((window as unknown as { __evsiuPlayer?: { video?: HTMLVideoElement } }).__evsiuPlayer?.video?.currentTime ?? 0) > 1);
    await page.mouse.move(s.w / 2, s.h / 3);
    await page.mouse.move(s.w / 2 + 5, s.h / 3);
    const track = page.locator('.vp-track');
    await expect(page.locator('.vp.show')).toBeVisible();
    const t = (await track.boundingBox())!;
    const y = t.y + t.height / 2;
    await page.mouse.move(t.x + 2, y);
    await page.mouse.down();
    for (const f of [0.002, 0.4, 0.998]) {
      await page.mouse.move(t.x + t.width * f, y);
      await page.waitForTimeout(400); // the playhead grows in, the Skip card fades
      const m = await page.evaluate(() => {
        const box = (sel: string) => {
          const r = document.querySelector(`.vp ${sel}`)!.getBoundingClientRect();
          return { l: r.left, r: r.right, t: r.top, b: r.bottom };
        };
        return { w: innerWidth, bar: box('.vp-bottom'), trick: box('.vp-trick'), head: box('.vp-head'), title: box('.vp-ttl'), cur: box('.vp-times > span:first-child'), chap: box('.vp-chapter-name'), rem: box('.vp-times > span:last-child') };
      });
      expect(m.bar.t - m.trick.b, `preview above the bar at ${f}`).toBeGreaterThanOrEqual(8);
      expect(m.trick.t, `preview on screen at ${f}`).toBeGreaterThanOrEqual(0);
      expect(m.trick.l).toBeGreaterThanOrEqual(0);
      expect(m.trick.r).toBeLessThanOrEqual(m.w);
      expect(m.head.t - m.title.b, `playhead under the title at ${f}`).toBeGreaterThanOrEqual(4);
      expect(m.cur.t - m.head.b, `playhead over the times at ${f}`).toBeGreaterThanOrEqual(4);
      expect(m.chap.l - m.cur.r).toBeGreaterThanOrEqual(8);
      expect(m.rem.l - m.chap.r).toBeGreaterThanOrEqual(8);
      expect(m.chap.b - m.chap.t, 'one line').toBeLessThan((m.cur.b - m.cur.t) * 1.6);
    }
    await page.mouse.up();
  });
}
