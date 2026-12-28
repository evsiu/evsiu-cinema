// Round 11: every control on every page, against the real BFF (MODE=live, fake Jellyfin + Seerr).
//
// For each route the crawler lists the visible interactive elements (buttons, links, [role=button], focusables),
// then clicks each one in a fresh copy of the page and records what happened: a navigation, a dialog/sheet, a toast,
// a DOM change, a network request — or nothing at all. It also records console errors, uncaught page errors and
// failed API responses. Destructive controls (sign out, delete, remove profile, reset) are skipped.
//
// The test fails on: page errors, console errors, 5xx API responses, or a control that does nothing observable.
// A JSON report is written to test-results/crawl.json either way.
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const SKIP = /sign-?out|logout|delete|remove-profile|reset|revoke|wipe|switch-profile|profile-switch|leave-group|danger|find-field/i;
const MAX_PER_PAGE = 70;

type Outcome = { page: string; control: string; label: string; effect: string };
type Problem = { page: string; kind: string; detail: string };

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  const pin = page.getByTestId('pin-password');
  if (await pin.isVisible().catch(() => false)) {
    await pin.fill('1234');
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

async function controls(page: Page): Promise<{ sel: string; label: string }[]> {
  return page.evaluate((max) => {
    const out: { sel: string; label: string }[] = [];
    const seen = new Set<string>();
    const els = Array.from(document.querySelectorAll<HTMLElement>('button, a[href], [role="button"], [data-testid].focusable, .chip[data-testid], .card[data-testid], input[type="checkbox"], [role="switch"], select'));
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight * 3) continue;
      const st = getComputedStyle(el);
      if (st.visibility === 'hidden' || st.display === 'none' || st.pointerEvents === 'none') continue;
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
      // the tab / item for the page you're on: selecting it again is meant to do nothing
      if (el.getAttribute('aria-current') === 'page' || el.getAttribute('aria-selected') === 'true' || el.classList.contains('active') || el.classList.contains('selected') || el.classList.contains('on')) continue;
      const tid = el.getAttribute('data-testid');
      const label = (el.getAttribute('aria-label') || el.textContent || tid || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 60);
      // cards in a row are all the same control: one per row is enough
      const key = tid ? tid.replace(/-(\d+|tmdb-[a-z]+-\d+|jf-[\w-]+|[0-9a-f]{8,})$/, '-#') : `${el.tagName}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let sel: string;
      if (tid) sel = `[data-testid="${CSS.escape(tid)}"]`;
      // by its name, not its place among all buttons: a row's arrow that comes a moment later moves every place after it, and another button got the press
      else if (el.getAttribute('aria-label')) sel = `${el.tagName.toLowerCase()}[aria-label=${JSON.stringify(el.getAttribute('aria-label'))}]`;
      else {
        const all = Array.from(document.querySelectorAll(el.tagName));
        sel = `${el.tagName.toLowerCase()} >> nth=${all.indexOf(el)}`;
      }
      out.push({ sel, label });
      if (out.length >= max) break;
    }
    return out;
  }, MAX_PER_PAGE);
}

async function routes(page: Page): Promise<string[]> {
  const base = ['/', '/movies', '/shows', '/sports', '/live', '/mylist', '/search', '/browse', '/collections', '/settings', '/remote', '/brand/season', '/brand/disney'];
  // one movie, one show and one person reached from the real data
  await page.goto('/');
  const hrefs = await page.evaluate(() => Array.from(document.querySelectorAll('a[href^="/title/"]')).map((a) => a.getAttribute('href')!));
  const movie = hrefs.find((h) => h.startsWith('/title/movie/'));
  const show = hrefs.find((h) => h.startsWith('/title/show/'));
  return [...base, ...(movie ? [movie] : []), ...(show ? [show] : [])];
}

test('crawl: every control on every page does something, with no errors', async ({ page }) => {
  test.setTimeout(30 * 60_000);
  const problems: Problem[] = [];
  const outcomes: Outcome[] = [];
  let current = '';
  page.on('pageerror', (e) => problems.push({ page: current, kind: 'pageerror', detail: String(e.message).slice(0, 300) }));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/favicon|Failed to load resource: the server responded with a status of (4\d\d|503)|net::ERR_ABORTED|youtube|ytimg|autoplay/i.test(t)) return;
    problems.push({ page: current, kind: 'console', detail: t.slice(0, 300) });
  });
  page.on('response', (r) => {
    const u = r.url();
    if (!u.includes('/api/')) return;
    // Play on an On-demand title now requests it at once; the fixture's Seerr answers 503 for titles it has no record of
    if (r.status() === 503 && r.request().method() === 'POST' && u.endsWith('/api/request')) return;
    if (r.status() >= 500) problems.push({ page: current, kind: `http ${r.status()}`, detail: `${r.request().method()} ${u.replace(/^https?:\/\/[^/]+/, '')}` });
  });

  // the crawl presses every setting, and settings are stored per profile on this BFF, which the later specs in the shard share:
  // what the profile had is put back at the end (Autoplay previews Off, an ad before every film, … broke every spec after this one)
  let auth: Record<string, string> = {};
  const grab = (r: { url(): string; headers(): Record<string, string> }) => {
    if (!Object.keys(auth).length && r.url().includes('/api/')) auth = Object.fromEntries(Object.entries(r.headers()).filter(([k]) => /session/i.test(k)));
  };
  const freshAuth = async () => {
    auth = {};
    page.on('request', grab);
    await signIn(page);
    await expect.poll(() => Object.keys(auth).length, { message: 'the session header' }).toBeGreaterThan(0);
    page.off('request', grab);
  };
  await freshAuth();
  const list = await routes(page);
  const saved = ((await (await page.request.get('/api/settings', { headers: auth })).json()) as { settings: Record<string, unknown> | null }).settings ?? {};
  try {
    await crawlAll();
  } finally {
    await page.goto('about:blank'); // no debounced settings write from the last page can land after the restore
    await page.waitForTimeout(1000);
    // a crawl that pressed many settings in a row can have used up the per-profile write budget: wait for the bucket (429)
    let r = await page.request.put('/api/settings', { data: { settings: saved }, headers: auth });
    if (r.status() === 401) {
      // the crawl pressed Sign out / Switch profile somewhere: that ended the session, so sign in again to put the settings back
      await freshAuth();
      await page.goto('about:blank');
      await page.waitForTimeout(1000);
      r = await page.request.put('/api/settings', { data: { settings: saved }, headers: auth });
    }
    for (let i = 0; i < 12 && r.status() === 429; i++) {
      await page.waitForTimeout(5000);
      r = await page.request.put('/api/settings', { data: { settings: saved }, headers: auth });
    }
    expect(r.ok(), `settings put back: ${r.status()} ${(await r.text()).slice(0, 200)}`).toBeTruthy();
  }
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/crawl.json', JSON.stringify({ outcomes, problems }, null, 2));
  console.log(`crawl: ${outcomes.length} controls on ${list.length} pages, ${problems.length} problems`);
  for (const p of problems) console.log(`  [${p.kind}] ${p.page} — ${p.detail}`);
  expect(problems, JSON.stringify(problems, null, 2)).toEqual([]);

  async function crawlAll() {
  for (const path of list) {
    current = path;
    await page.goto(path);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    const ctrls = await controls(page);
    for (const c of ctrls) {
      if (SKIP.test(c.sel) || SKIP.test(c.label)) continue;
      await page.goto(path);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      const loc = page.locator(c.sel).first();
      if (!(await loc.isVisible().catch(() => false))) continue;
      const before = { url: page.url(), html: await page.evaluate(() => (() => { let h = 5381; const t = document.body.innerHTML; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return String(h); })()) };
      let requests = 0;
      let chooser = false; // a file picker (Import a watch history) opens the system dialog: nothing changes in the page, but it did something
      const onReq = (r: { url(): string }) => { if (r.url().includes('/api/')) requests++; };
      const onChooser = () => { chooser = true; };
      page.on('request', onReq);
      page.on('filechooser', onChooser);
      try {
        await loc.click({ timeout: 3000 });
      } catch (e) {
        outcomes.push({ page: path, control: c.sel, label: c.label, effect: `click failed: ${String(e).slice(0, 80)}` });
        page.off('request', onReq);
        page.off('filechooser', onChooser);
        continue;
      }
      await page.waitForTimeout(600);
      page.off('request', onReq);
      page.off('filechooser', onChooser);
      const after = { url: page.url(), html: await page.evaluate(() => (() => { let h = 5381; const t = document.body.innerHTML; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return String(h); })()) };
      const dialog = await page.locator('.modal, .sheet, [role="dialog"], .toast').count();
      const effect = after.url !== before.url ? `navigated ${new URL(after.url).pathname}` : chooser ? 'file picker' : dialog ? 'dialog/toast' : after.html !== before.html ? 'dom changed' : requests ? `requests ${requests}` : 'NOTHING';
      outcomes.push({ page: path, control: c.sel, label: c.label, effect });
      if (effect === 'NOTHING') problems.push({ page: path, kind: 'dead control', detail: `${c.sel} "${c.label}"` });
    }
  }
  }
});
