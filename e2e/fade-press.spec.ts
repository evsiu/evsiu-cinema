// A press while one page fades into the next counts (24 Dec 2026). The browser lays a picture of the page over the page for that moment and gives
// it every click and tap, so a second tab pressed quickly did nothing at all, in every browser (web/src/nav/fadePress.ts).
import { expect, test, type Page } from '@playwright/test';

async function home(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=web&fx=full');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.waitForTimeout(1000); // (the way in from the profiles is a fade too)
  // slower than real, so the press surely lands inside it
  await page.addStyleTag({ content: '::view-transition-old(root), ::view-transition-new(root) { animation-duration: 1500ms !important; }' });
}
const middle = async (page: Page, id: string) => {
  const b = (await page.getByTestId(id).first().boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};
/** the transition's picture is over the page now */
const fading = (page: Page) => page.waitForFunction(() => document.getAnimations().some((a) => /view-transition/.test((a.effect as KeyframeEffect | null)?.pseudoElement ?? '')), null, { polling: 'raf', timeout: 10_000 });

test('a second tab pressed while the first one fades in opens', async ({ page }) => {
  await home(page);
  test.skip(!(await page.evaluate(() => 'startViewTransition' in document)), 'no page fade in this browser');
  const movies = await middle(page, 'tab-movies');
  const shows = await middle(page, 'tab-shows');
  await page.mouse.click(...movies);
  await fading(page);
  await page.mouse.click(...shows);
  await expect(page).toHaveURL(/\/shows$/, { timeout: 3000 });
  await expect(page.locator('[data-testid="tab-shows"].active')).toBeVisible();
  // and the ordinary press after it
  await page.mouse.click(...movies);
  await expect(page).toHaveURL(/\/movies$/);
});

test('a press meant for the old page never opens what the new page has in that spot', async ({ page }) => {
  await home(page);
  test.skip(!(await page.evaluate(() => 'startViewTransition' in document)), 'no page fade in this browser');
  await page.getByTestId('tab-movies').first().click();
  await fading(page);
  // the middle of the screen: a poster of Movies by now
  await page.mouse.click(900, 700);
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/movies$/);
});

// 25 Dec 2026: an arrow pressed within a few milliseconds of a page putting its focus down left two controls lit for good (an actor's first
// poster stayed lit while the cursor walked on down the page). The two moves below come one after the other, before the page can draw the first.
test('focus that moves on before the page has drawn it leaves only one control lit', async ({ page }) => {
  await home(page);
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  await page.evaluate(async () => {
    const nav = (window as unknown as { __evsiuNav: { setFocus: (k: string) => void; getCurrentFocusKey: () => string } }).__evsiuNav;
    const go = async (key: string) => {
      nav.setFocus(key);
      for (let i = 0; i < 50 && nav.getCurrentFocusKey() !== key; i++) await Promise.resolve(); // (microtasks only: no frame in between)
      if (nav.getCurrentFocusKey() !== key) throw new Error(`the focus never reached ${key}`);
    };
    await go('HERO-info');
    await go('HERO-play');
  });
  const lit = () => page.locator('[data-focused="true"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-fk')));
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await expect.poll(lit).toEqual(['HERO-play']);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await lit()).length).toBe(1);
});
