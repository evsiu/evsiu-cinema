// Is this change slower than the version it changes? Both builds run on this machine, turn by turn, through the same presses; a press that got
// slower fails the check. Fixed limits did not do this: they sit far above the real times (a machine on CI is slow), so opening a title went from
// 40 to 104 ms and Home from 1.2 to 2.3 MB of pictures on 12 Dec 2026 and nothing said so.
//
//   node scripts/speed-gate.mjs --base <dir> --head <dir> --device phone|tv|desktop [--net away] [--runs 3] [--out file.json]
//
// Both dirs are checkouts with `npm ci && npm run build` done. Every slower press is run again before it counts. A slowdown that is wanted (a
// new animation) is let through by a line in the pull request's description: `Slower on purpose: <what and why>` (passed in as SLOWER_ON_PURPOSE).
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compare, median, WHOLE_WALK } from './speed-gate-rules.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1] ?? ''] : null)).filter(Boolean));
if (!args.base || !args.head) throw new Error('--base and --head are needed');
const DEVICE = args.device ?? 'phone';
const RUNS = Number(args.runs ?? 3);
const PORT = Number(args.port ?? 4600);
const builds = [
  { name: 'base', dir: resolve(args.base), port: PORT },
  { name: 'head', dir: resolve(args.head), port: PORT + 1 },
];
const DEVICES = {
  desktop: { cpu: 1, ctx: { viewport: { width: 1920, height: 1080 } } },
  phone: { cpu: 3, ctx: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36' } },
  tv: { cpu: 4, ctx: { viewport: { width: 960, height: 540 }, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 11; AFTKRT Build/RS8101.1849N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36 evsiuCinemaTV/0.18' } },
};
const device = DEVICES[DEVICE];
if (!device) throw new Error(`--device: one of ${Object.keys(DEVICES).join(', ')}`);
// a phone outside the house: 8 Mbit/s, 80 ms
const NET = args.net === 'away' ? { offline: false, latency: 80, downloadThroughput: 1_000_000, uploadThroughput: 500_000 } : null;

/**
 * Both builds look at the same made-up library. Each checkout has its own, and a change to its pictures counted as a slower app (27 Dec 2026:
 * posters drawn at their real shape were 1.5 MB "more download"). The version before keeps its own when it can't run with the new one.
 */
const WORLD = ['tests/live-fake', 'tests/contract/fakes.ts'];
const copyWorld = (from, to) => WORLD.forEach((f) => cpSync(join(from, f), join(to, f), { recursive: true }));
async function serveBase(b, head) {
  const own = mkdtempSync(join(tmpdir(), 'speed-world-'));
  copyWorld(b.dir, own);
  try {
    copyWorld(head.dir, b.dir);
    await serve(b, 45_000);
  } catch {
    console.log('The version before does not run with the new made-up library: it keeps its own.');
    copyWorld(own, b.dir);
    await serve(b);
  } finally {
    copyWorld(own, b.dir);
    rmSync(own, { recursive: true, force: true });
  }
}

const started = [];
async function serve({ name, dir, port }, ms = 90_000) {
  const p = spawn('npx', ['tsx', 'tests/live-fake/run.ts'], {
    cwd: dir,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, LIVE_PORT: String(port), REAL_IMAGES: '1', NODE_ENV: 'test', STREAM_AVAILABLE_ONLY: '0', FAKE_LAT_API: '15', FAKE_LAT_PBI: '100', FAKE_LAT_STREAM: '3' },
  });
  started.push(p);
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false)) return;
  throw new Error(`${name} (${dir}) did not start`);
}

/** in the page: from the next press until what it opens is on screen (`seen`) and its cross-fade is over (`settled`) */
function watchPresses() {
  const fades = [];
  const start = Document.prototype.startViewTransition;
  if (start)
    Document.prototype.startViewTransition = function (f) {
      const e = { t: performance.now() };
      fades.push(e);
      const v = start.call(this, f);
      const at = (k) => () => (e[k] = performance.now());
      v.ready.then(at('ready'), at('ready'));
      v.finished.then(at('done'), at('done'));
      return v;
    };
  window.__arm = (selector) => {
    const s = (window.__press = { t0: 0, seen: 0, settled: 0 });
    const go = (ev) => {
      if (s.t0) return;
      s.t0 = ev.timeStamp;
      const before = fades.length;
      const look = () => {
        const el = document.querySelector(selector);
        const fade = fades.slice(before).pop();
        if (el && el.getBoundingClientRect().width > 0 && (!fade || fade.ready)) {
          s.seen ||= performance.now() - s.t0;
          if (!fade || fade.done) return void (s.settled = performance.now() - s.t0);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    };
    for (const t of ['keydown', 'pointerdown']) addEventListener(t, go, { capture: true, once: true });
  };
}

async function walk(browser, port, into) {
  const ctx = await browser.newContext({ ...device.ctx, serviceWorkers: 'block' });
  await ctx.addInitScript(watchPresses);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Network.enable');
  let requests = 0;
  let bytes = 0;
  const open = new Set();
  cdp.on('Network.requestWillBeSent', (e) => {
    if (/client-log|\/feel|\/diag/.test(e.request.url)) return;
    requests++;
    open.add(e.requestId);
  });
  // (counted as it arrives: what is stopped half way reports no size at its end. Not the banner's clips, films and the measuring of the line:
  // how much of those comes depends on how long a page stays open)
  const timed = new Set();
  cdp.on('Network.requestWillBeSent', (e) => /\/api\/(preview|probe|stream|yt)\b/.test(e.request.url) && timed.add(e.requestId));
  cdp.on('Network.dataReceived', (e) => (bytes += timed.has(e.requestId) ? 0 : e.encodedDataLength));
  // (what the browser already holds is not asked for: a page's code got ready ahead shows up again as a request that costs nothing)
  const held = new Set();
  const fromCache = (e) => {
    if (open.has(e.requestId) && !held.has(e.requestId)) requests--;
    held.add(e.requestId);
  };
  cdp.on('Network.requestServedFromCache', fromCache);
  cdp.on('Network.responseReceived', (e) => e.response.fromDiskCache && fromCache(e));
  const over = (e) => open.delete(e.requestId);
  cdp.on('Network.loadingFinished', over);
  cdp.on('Network.loadingFailed', over);
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  /** nothing loading and the processor idle for a quarter of a second */
  const quiet = async (max) => {
    let t = await metrics();
    let calm = 0;
    for (const end = Date.now() + max; Date.now() < end && calm < 3; ) {
      await page.waitForTimeout(80);
      const n = await metrics();
      calm = n.TaskDuration - t.TaskDuration < 0.03 && open.size < 2 ? calm + 1 : 0;
      t = n;
    }
  };
  const note = (name, r) => (into[name] ??= []).push(r);
  const step = async (name, selector, press) => {
    const n0 = requests;
    const b0 = bytes;
    const m0 = await metrics();
    try {
      await page.evaluate((s) => window.__arm(s), selector);
      await press();
      await page.waitForFunction(() => window.__press.settled > 0, null, { timeout: 12_000, polling: 50 });
      await quiet(2500);
      const m = await metrics();
      const { seen, settled } = await page.evaluate(() => window.__press);
      note(name, { seen, settled, work: (m.TaskDuration - m0.TaskDuration) * 1000, requests: requests - n0, kb: (bytes - b0) / 1024 });
      return true;
    } catch (e) {
      note(name, { fail: String(e.message).split('\n')[0].slice(0, 120) });
      return false;
    }
  };
  /** a real press on what is there: a finger is down for 80 ms, a mouse button too, the remote's OK at once */
  const press = (selector) => async () => {
    const l = page.locator(selector).filter({ visible: true }).first();
    await l.evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.waitForTimeout(200);
    if (DEVICE === 'desktop') return l.click({ force: true, delay: 80, timeout: 4000 });
    if (DEVICE === 'tv')
      return l.evaluate((e) => {
        for (const t of ['pointerdown', 'pointerup']) e.dispatchEvent(new PointerEvent(t, { bubbles: true }));
        e.click();
      });
    const r = await l.boundingBox();
    const at = [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await page.waitForTimeout(80);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  /** a page opened from inside the app without a control for it on screen */
  const go = (url) => () =>
    page.evaluate((u) => {
      window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      const key = Math.random().toString(36).slice(2, 10);
      history.pushState({ usr: null, key, idx: (history.state?.idx ?? 0) + 1 }, '', u);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    }, url);
  const NEW = '.page:not([data-old]):not([aria-busy="true"])';
  /** what is on screen now does not count as the page that opens */
  const leave = () => page.evaluate(() => document.querySelectorAll('.page').forEach((p) => p.setAttribute('data-old', '')));
  const opens = async (name, how) => {
    await leave();
    return step(name, NEW, how);
  };

  await page.goto(`http://127.0.0.1:${port}/profiles`);
  await page.getByTestId('profile-edison').click();
  await page.waitForTimeout(300);
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await page.waitForSelector('[data-testid=home]');
  await page.waitForTimeout(1500);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: device.cpu });
  if (NET) await cdp.send('Network.emulateNetworkConditions', NET);

  requests = bytes = 0;
  /** the counter starts again with each load of the app */
  let worked = 0;
  // the app opening: with nothing stored, then again
  for (const name of ['app opens, first time', 'app opens again']) {
    if (name.endsWith('first time')) await cdp.send('Network.clearBrowserCache');
    const n0 = requests;
    const b0 = bytes;
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'commit' });
    const at = await page
      .waitForFunction(
        () => {
          const w = window;
          if (document.querySelector('[data-testid=home] .card')) w.__tile ??= performance.now();
          const i = document.querySelector('[data-testid=hero] img');
          if (i?.complete && i.naturalWidth) w.__hero ??= performance.now();
          return w.__tile && w.__hero ? [w.__tile, w.__hero] : null;
        },
        null,
        { polling: 'raf', timeout: 20_000 },
      )
      .then((h) => h.jsonValue(), () => null);
    // (the other tabs get ready 3.5 s after the start; a second more, and the count is the same every time)
    await page.waitForTimeout(8000);
    const m = await metrics();
    if (name.endsWith('first time')) worked = m.TaskDuration * 1000;
    note(name, at ? { seen: at[0], settled: Math.max(...at), work: m.TaskDuration * 1000, requests: requests - n0, kb: (bytes - b0) / 1024 } : { fail: 'Home did not come up' });
  }

  const TABS = { Movies: 'movies', Shows: 'shows', Sports: 'sports', Live: 'live', 'My List': 'mylist', Home: 'home' };
  for (const again of ['', ' again'])
    for (const [label, id] of Object.entries(TABS)) {
      await opens(`${label}${again}`, press(`[data-testid=tab-${id}], [data-testid=ptab-${id}]`));
      await page.waitForTimeout(250);
    }
  await leave();
  await step('a title from Home', '[data-testid=title-page] h1, [data-testid=title-page] .title-name', press('[data-testid=home] .poster-card'));
  await opens('Back to Home', () =>
    page.evaluate(() => {
      window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      history.back();
    }),
  );
  await opens('a show', go('/title/show/tmdb-tv-900101'));
  await opens('a film', go('/title/movie/tmdb-movie-900001'));
  const listed = await page.getByTestId('title-mylist').first().getAttribute('aria-label');
  await step('My List button', `[data-testid=title-mylist]:not([aria-label="${listed}"])`, press('[data-testid=title-mylist]'));
  await opens('Search', go('/search'));
  await step('a search', '[data-testid=search-page] .poster-card, .page .poster-card', async () => {
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await page.getByTestId('search-input').fill('meridian');
  });
  for (const [name, url] of Object.entries({ Browse: '/browse', Collections: '/collections', Settings: '/settings', Downloads: '/downloads', 'a studio tile': '/service/netflix', 'a genre tile': '/genre/scifi', 'a league': '/sports/league/nba', 'a team': '/sports/team/nba/1' })) await opens(name, go(url));
  await opens('the film again', go('/title/movie/tmdb-movie-900001'));
  const all = await metrics();
  note(WHOLE_WALK, { seen: 0, settled: 0, work: worked + all.TaskDuration * 1000, requests, kb: bytes / 1024 });
  await ctx.close();
}

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const taken = { base: {}, head: {} };
let slower = [];
const save = () => args.out && writeFileSync(args.out, JSON.stringify({ device: DEVICE, net: args.net ?? 'home', taken, slower }, null, 1));
try {
  await Promise.all([serveBase(builds[0], builds[1]), serve(builds[1])]);
  let turn = 0;
  const round = async (n) => {
    for (let i = 0; i < n; i++, turn++)
      for (const b of turn % 2 ? [...builds].reverse() : builds) {
        const t = Date.now();
        await walk(browser, b.port, taken[b.name]).catch((e) => console.log(`${b.name}: ${e.message.split('\n')[0]}`));
        console.log(`${DEVICE} ${b.name} run ${turn + 1}: ${Math.round((Date.now() - t) / 1000)} s`);
      }
  };
  await round(RUNS);
  slower = compare(taken.base, taken.head);
  // slower once may be the machine: as many runs again, judged on all of them together
  if (slower.length) {
    console.log(`Slower so far: ${slower.map((s) => `${s.step}, ${s.what} ${s.before} to ${s.after}`).join('; ')}. Measuring again.`);
    save();
    await round(RUNS);
    const again = compare(taken.base, taken.head);
    slower = again.filter((a) => slower.some((s) => s.step === a.step && s.what === a.what));
  }
} finally {
  await browser.close();
  for (const p of started)
    try {
      process.kill(-p.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
}

const cell = (rows, k) => {
  const xs = (rows ?? []).filter((r) => !r.fail).map((r) => r[k]);
  return xs.length ? Math.round(median(xs)) : 'failed';
};
const table = [
  `### Speed, ${DEVICE}${NET ? ' away from home' : ''}: before / after (middle of ${taken.head['app opens again']?.length ?? 0} runs)`,
  '',
  '| Press | On screen, ms | Settled, ms | Work, ms | Requests | KB |',
  '|---|---|---|---|---|---|',
  ...Object.keys(taken.head).map((s) => `| ${s} | ${['seen', 'settled', 'work', 'requests', 'kb'].map((k) => `${cell(taken.base[s], k)} / ${cell(taken.head[s], k)}`).join(' | ')} |`),
  '',
  ...slower.map((s) => `- **${s.step}**: ${s.what} went from ${s.before} to ${s.after}`),
].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
save();
if (!slower.length) console.log('Nothing got slower.');
else {
  const why = (process.env.SLOWER_ON_PURPOSE ?? '').match(/^Slower on purpose:\s*(\S.*)$/im)?.[1];
  console.log(why ? `::warning::Slower, on purpose: ${why}` : '::error::This change makes the app slower (list above). Fix it, or say why it is worth it in the pull request: "Slower on purpose: ..."');
  if (!why) process.exitCode = 1;
}
