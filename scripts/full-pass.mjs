// The full pass: opens every page, tab, sub-tab, tile and button of a running evsiu Media at every device size, the way a person would, and
// writes down what is wrong: a tile that opens nothing or the wrong page, an empty or endless page, a missing picture, words cut off,
// something sticking out of the screen, a script error, a slow page. Made for the LIVE server (its data is what the tests with made-up
// titles can't show: 24 Dec 2026, the Crunchyroll tile) and it changes nothing there: every request that would save, play, fetch or delete
// is stopped in the browser.
//
//   node scripts/full-pass.mjs http://<server>:<port> [--out dir] [--size phone,ipad,desk,tv] [--channel msedge] [--profile edison] [--pin 1234] [--only /movies]
//
// The findings are printed and saved with a picture each (out/<size>/…png, out/findings.json).
import { chromium, webkit, firefox } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const BASE = args[0]?.replace(/\/$/, '');
if (!/^https?:/.test(BASE ?? '')) throw new Error('usage: node scripts/full-pass.mjs http://server:port');
const OUT = opt('out', 'test-results/full-pass');
const engine = { webkit, firefox }[opt('engine', '')] ?? chromium;
const PER_ROW = Number(opt('per-row', 2)); // titles opened per row of titles (every brand, genre, collection and theme tile is opened)
const SIZES = {
  phone: { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: engine === chromium, q: '' },
  ipad: { viewport: { width: 1194, height: 834 }, hasTouch: true, q: '' },
  desk: { viewport: { width: 1440, height: 900 }, q: '' },
  tv: { viewport: { width: 1920, height: 1080 }, q: 'layout=tv' },
};
const PAGES = ['/', '/movies', '/shows', '/sports', '/live', '/live/channels', '/live/recordings', '/mylist', '/downloads', '/search', '/browse', '/collections', '/multiview', '/remote',
  '/settings', '/settings/playback', '/settings/appearance', '/settings/about', '/settings/install', '/settings/stats', '/settings/server'];
/** requests that only read; everything else is answered here and never reaches the server */
const SAFE_POST = /\/api\/login$/;
const findings = [];
const timings = [];
let shots = 0;

const sizes = opt('size', Object.keys(SIZES).join(',')).split(',');
mkdirSync(OUT, { recursive: true });
const browser = await engine.launch({ ...(opt('channel') ? { channel: opt('channel') } : {}), ...(opt('exe') ? { executablePath: opt('exe') } : {}), args: engine === chromium ? ['--no-sandbox'] : [] });

for (const size of sizes) {
  const { q, ...ctx } = SIZES[size];
  const context = await browser.newContext({ ...ctx, serviceWorkers: 'block', baseURL: BASE });
  const page = await context.newPage();
  let at = '';
  const seen = new Set();
  const note = async (kind, detail, shot = true) => {
    const key = `${kind}|${at}|${detail.replace(/\d+/g, "#")}`; // (one of a kind per page)
    if (seen.has(key)) return;
    seen.add(key);
    const f = { size, page: at, kind, detail };
    if (shot && shots < 400) {
      f.shot = `${size}-${++shots}.png`;
      await page.screenshot({ path: join(OUT, f.shot) }).catch(() => delete f.shot);
    }
    findings.push(f);
    console.log(`[${size}] ${at}: ${kind}: ${detail}${f.shot ? ` (${f.shot})` : ''}`);
  };
  page.on('pageerror', (e) => { if (!/^ResizeObserver loop/.test(e.message)) void note('script error', e.message.slice(0, 200), false); });
  page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') && r.status() >= 500) void note(`server answered ${r.status()}`, `${r.request().method()} ${u.pathname}`, false); });
  const blocked = [];
  await context.route('**/api/**', (r) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    // (two reads do something: status with heal=1 can ask for a title again, voice/pending takes a waiting Alexa command)
    if ((req.method() === 'GET' && !/\/api\/(stream|livehls|status|voice)\//.test(path)) || SAFE_POST.test(path)) return r.continue();
    blocked.push(`${req.method()} ${path}`);
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });

  const withQ = (p) => (q ? `${p}${p.includes('?') ? '&' : '?'}${q}` : p);
  await page.goto(withQ('/profiles'));
  await page.getByTestId(`profile-${opt('profile', 'edison')}`).click({ timeout: 30_000 });
  const pin = page.getByTestId('pin-password');
  if (await pin.waitFor({ timeout: 1500 }).then(() => true, () => false)) { await pin.fill(opt('pin', '1234')); await page.keyboard.press('Enter'); }
  await page.getByTestId('home').waitFor({ timeout: 60_000 });

  /** waits until the page is really there; says so when it never is */
  const settled = async (limit = 15_000) => {
    const t0 = Date.now();
    let quiet = 0;
    while (Date.now() - t0 < limit) {
      const s = await page.evaluate(() => {
        const p = document.querySelector('.page') ?? document.querySelector('main');
        const imgs = Array.from(document.querySelectorAll('.page img')).filter((i) => { const b = i.getBoundingClientRect(); return b.width > 8 && b.top < innerHeight && b.bottom > 0 && b.left < innerWidth && b.right > 0; });
        return { up: !!p && p.getAttribute('aria-busy') !== 'true' && p.innerText.trim().length > 20, waiting: imgs.filter((i) => !i.complete).length };
      }).catch(() => ({ up: false, waiting: 1 }));
      quiet = s.up && !s.waiting ? quiet + 1 : 0;
      if (quiet >= 3) return Date.now() - t0 - 200;
      await page.waitForTimeout(100);
    }
    return null;
  };

  /** what looks wrong on the screen as it stands */
  const look = async () => {
    const bad = await page.evaluate((phone) => {
      const out = [];
      const name = (e) => (e.getAttribute('data-testid') || (typeof e.className === 'string' && e.className.split(/\s+/).slice(0, 2).join('.')) || e.tagName).slice(0, 60);
      const W = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > W + 1) out.push(['wider than the screen', `${document.documentElement.scrollWidth - W}px`]);
      const root = document.querySelector('.page') ?? document.body;
      const text = root.innerText;
      const odd = /(undefined|\bNaN\b|\[object|\bnull\b|Invalid Date)/.exec(text);
      if (odd) out.push(['odd words', text.slice(Math.max(0, odd.index - 30), odd.index + 40).replace(/\s+/g, ' ')]);
      const wrong = /(couldn.t (load|open|reach|get)|something went wrong|didn.t load|can.t reach|try again)/i.exec(text);
      if (wrong) out.push(['an error is shown', text.slice(Math.max(0, wrong.index - 40), wrong.index + 80).replace(/\s+/g, ' ')]);
      const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 2 && b.height > 2 && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < W && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > 0.05; };
      const scrolls = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(e).overflowX)) return true; return false; };
      /** the real tap area: a small button often has an invisible larger box around it */
      const finger = (e, b) => [[-15, 0], [15, 0], [0, -15], [0, 15]].every(([dx, dy]) => { const h = document.elementFromPoint(b.left + b.width / 2 + dx, b.top + b.height / 2 + dy); return !!h && (e === h || e.contains(h)); });
      for (const i of root.querySelectorAll('img')) if (vis(i) && i.complete && !i.naturalWidth && i.getAttribute('src')) out.push(['a picture is missing', `${name(i)} in ${name(i.closest('[data-testid]') ?? i.parentElement)}`]);
      const cards = Array.from(root.querySelectorAll('[data-testid^="card-"], [data-testid^="brand-tile-"], .channel-tile')).filter(vis);
      const bare = cards.filter((c) => !c.querySelector('img, canvas, svg, video') && !c.innerText.trim() && getComputedStyle(c).backgroundImage === 'none');
      if (bare.length) out.push(['empty tiles', `${bare.length}: ${bare.slice(0, 3).map(name).join(', ')}`]);
      for (const e of root.querySelectorAll('button, a, h1, h2, h3, .btn, .chip, [role="tab"], [role="button"]')) {
        if (!vis(e)) continue;
        const b = e.getBoundingClientRect();
        if ((b.right > W + 2 || b.left < -2) && !scrolls(e.parentElement)) out.push(['sticks out of the screen', name(e)]);
        const s = getComputedStyle(e);
        if (e.children.length === 0 && e.textContent.trim() && s.overflow !== 'visible' && s.textOverflow !== 'ellipsis' && !s.webkitLineClamp.match(/\d/) && e.scrollWidth > e.clientWidth + 2) out.push(['words cut off', `${name(e)} "${e.textContent.trim().slice(0, 40)}"`]);
        if (phone && e.matches('button, a, [role="button"], .btn') && (b.height < 28 || b.width < 28) && !e.closest('p') && !finger(e, b)) out.push(['small to tap', `${name(e)} ${Math.round(b.width)}x${Math.round(b.height)}`]);
      }
      // two controls on top of each other
      const ctl = Array.from(root.querySelectorAll('button, a, .btn, [role="tab"]')).filter(vis).slice(0, 150);
      for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) {
        const a = ctl[i], c = ctl[j];
        if (a.contains(c) || c.contains(a)) continue;
        const x = a.getBoundingClientRect(), y = c.getBoundingClientRect();
        const w = Math.min(x.right, y.right) - Math.max(x.left, y.left), h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
        if (w > 6 && h > 6 && w * h > 0.3 * Math.min(x.width * x.height, y.width * y.height)) out.push(['one control on another', `${name(a)} and ${name(c)}`]);
      }
      return out;
    }, size === 'phone').catch(() => []);
    for (const [k, d] of bad.slice(0, 12)) await note(k, d);
  };

  const go = async (path) => {
    at = path;
    await page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, withQ(path));
  };
  const open = async (path) => {
    const same = new URL(page.url()).pathname === path;
    await go(path);
    const ms = await settled();
    if (!same) timings.push({ size, page: path, ms });
    if (ms === null) await note('never finished loading', await page.evaluate(() => (document.querySelector('.page') ?? document.body).innerText.trim().slice(0, 80).replace(/\s+/g, ' ')));
    else if (ms > 3000) await note('slow', `${ms} ms`, false);
  };
  /** down the whole page, looking at every screen */
  const scrollThrough = async (max = 25) => {
    for (let i = 0; i < max; i++) {
      await look();
      const more = await page.evaluate(() => { const y = scrollY; scrollBy(0, innerHeight * 0.85); return scrollY > y + 4; });
      if (!more) break;
      await settled(6000);
    }
  };

  /** the tiles on this page: every brand, genre, collection and theme; a few titles of each row */
  const tiles = () => page.evaluate((per) => {
    const out = [];
    const rows = new Map();
    for (const e of document.querySelectorAll('.page [data-testid]')) {
      const id = e.getAttribute('data-testid');
      const b = e.getBoundingClientRect();
      if (b.width < 20 || b.height < 20) continue;
      const name = (e.getAttribute('aria-label') || e.innerText || '').trim().split('\n')[0].slice(0, 80);
      if (/lanes/.test(id)) continue; // the row itself
      if (/^(brand-tile|genre|collection|theme|service|season-tile|tile|subtile|league|person|company|studio)-/.test(id)) out.push({ id, name });
      else if (/^card-/.test(id)) {
        const row = e.closest('[data-row-id]')?.getAttribute('data-row-id') ?? 'page';
        const n = rows.get(row) ?? 0;
        if (n < per) { rows.set(row, n + 1); out.push({ id, name, row }); }
      }
    }
    return out;
  }, PER_ROW);
  const opened = new Set();
  const words = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !/^(the|and|movie|movies|show|shows|open|more|with|for|season|collection|new)$/.test(w));

  const openTile = async (from, t) => {
    const key = `${t.id}`;
    if (opened.has(key)) return;
    opened.add(key);
    at = `${from} > ${t.name || t.id}`;
    const loc = page.locator(`${t.row && t.row !== 'page' ? `[data-row-id="${t.row}"] ` : '.page '}[data-testid="${t.id}"]`).first();
    if (!(await loc.count())) return;
    await loc.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(() => undefined);
    const url = page.url();
    const t0 = Date.now();
    const ok = await loc.click({ timeout: 5000 }).then(() => true, async (e) => { await note('can’t be pressed', String(e.message).split('\n').slice(0, 2).join(' ').slice(0, 160)); return false; });
    if (!ok) return;
    const moved = await page.waitForFunction((u) => location.href !== u, url, { timeout: 4000 }).then(() => true, () => false);
    if (!moved) {
      if (!(await page.locator('.modal, .sheet, [role="dialog"], .toast').count())) await note('pressing it does nothing', t.id);
      await page.keyboard.press('Escape');
      return;
    }
    const path = new URL(page.url()).pathname;
    const ms = path.startsWith('/play') ? 0 : await settled(); // (a play is stopped before the server: only that it opens counts)
    timings.push({ size, page: path, ms, from });
    if (ms === null) await note('opened, but never finished loading', path);
    else if (Date.now() - t0 > 4000) await note('opens slowly', `${path} ${Date.now() - t0} ms`, false);
    if (!path.startsWith('/play')) {
      const there = await page.evaluate(() => ({ head: `${document.querySelector('.page h1')?.innerText ?? ''} ${Array.from(document.querySelectorAll('.page h1 img, .page [class*="logo"], .page [class*="mark"]')).map((i) => i.getAttribute('alt') || i.getAttribute('aria-label') || '').join(' ')} ${document.title}`, n: document.querySelectorAll('.page [data-testid^="card-"], .page [data-testid^="season-"], .page .channel-tile').length, text: (document.querySelector('.page') ?? document.body).innerText.trim().slice(0, 3000) }));
      const want = words(t.name);
      const have = `${there.head} ${there.text}`.toLowerCase().normalize('NFKD');
      if (want.length && !want.some((w) => have.includes(w))) await note('another page than the tile says', `${path}: "${there.head.trim().slice(0, 60)}"`);
      if (/^\/(brand|genre|collections?|theme|service)\//.test(path) && there.n < 3) await note('nearly empty page', `${path}: ${there.n} titles`);
      await look();
    }
    await page.goBack().catch(() => undefined);
    await page.waitForFunction((u) => location.href === u, url, { timeout: 5000 }).catch(() => note('Back does not return', page.url()));
    await settled(8000);
  };

  /** tabs inside a page, one after another */
  const tabs = async (from) => {
    const ids = await page.evaluate(() => Array.from(document.querySelectorAll('.page [role="tab"], .page .seg-item, .page .subtab, .page .rail .chip')).filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getAttribute('data-testid')).filter(Boolean));
    for (const id of [...new Set(ids)].slice(0, 40)) {
      at = `${from} tab ${id}`;
      const tab = page.locator(`.page [data-testid="${id}"]`).first();
      if (!(await tab.isVisible().catch(() => false))) continue;
      const t0 = Date.now();
      if (!(await tab.click({ timeout: 4000 }).then(() => true, () => false))) { await note('tab can’t be pressed', id); continue; }
      const ms = await settled(10_000);
      if (ms === null) await note('tab never finished loading', id);
      else if (Date.now() - t0 > 3000) await note('slow tab', `${Date.now() - t0} ms`, false);
      await look();
    }
  };

  const only = opt('only');
  for (const path of only ? only.split(',') : PAGES) {
    try {
      await open(path);
      await scrollThrough();
      await page.evaluate(() => scrollTo(0, 0));
      if (!path.startsWith('/settings') && path !== '/remote') {
        // rows are drawn as they come near, so the list is read again further down
        for (let i = 0; i < 25; i++) {
          at = path;
          for (const t of await tiles()) await openTile(path, t);
          const more = await page.evaluate(() => { const y = scrollY; scrollBy(0, innerHeight * 0.85); return scrollY > y + 4; });
          if (!more) break;
          await settled(4000);
        }
      }
      if (new URL(page.url()).pathname !== path) await open(path);
      await page.evaluate(() => scrollTo(0, 0));
      await tabs(path);
    } catch (e) {
      await note('the pass itself stopped here', String(e.message).split('\n')[0].slice(0, 200));
      await page.goto(withQ('/')).catch(() => undefined);
      await settled();
    }
    console.log(`[${size}] ${path} done, ${findings.length} findings, ${opened.size} tiles opened`);
    writeFileSync(join(OUT, 'findings.json'), JSON.stringify({ base: 'live', findings, timings }, null, 1));
  }
  console.log(`[${size}] stopped before the server: ${[...new Set(blocked)].slice(0, 20).join(', ')}`);
  await context.close();
}
await browser.close();
const by = {};
for (const f of findings) (by[f.kind] ??= []).push(f);
console.log('\n' + Object.entries(by).sort((a, b) => b[1].length - a[1].length).map(([k, l]) => `${l.length} ${k}`).join('\n'));
