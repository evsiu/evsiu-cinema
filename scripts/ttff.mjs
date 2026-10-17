// Time to first frame, before → after the round-6 start-path changes, measured in Chromium (Playwright).
//   node scripts/ttff.mjs [--runs 7] [--only mock|live] [--out bench-results/ttff.json]      (needs `npm run build` first)
//   --only re-measures one stack and keeps the other's numbers from the existing --out file
//
// "before" = the round-5 start path: client fastload off (no hls.js preload on the Play dwell / press, no prebuffer
// while the NAS measures, a warm-status round trip even for local files) and, on the live stack, the BFF's serial order
// (ledger → PlaybackInfo → segments; EVSIU_PLAY_SERIAL=1). "after" = round 6.
//
// 1. Mock stack (BFF MODE=mock, MockSource in the browser): Ready movie (HLS through hls.js on Chrome) and Ready
//    episode (direct play), with the simulated cache state forced to RAM-warm, NVMe-warm and cold.
// 2. Live-fake stack (real BFF MODE=live → fake Jellyfin with realistic latencies: PlaybackInfo 160 ms, API 15 ms,
//    stream first byte 3 ms): a direct play through the stream proxy, RAM-warm (title page dwell → BFF hint fills the
//    head store + PlaybackInfo cache) and NVMe-warm (no hint, no PlaybackInfo cache).
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const RUNS = Number(args.runs ?? 7);
const OUT = args.out ?? 'bench-results/ttff.json';
const procs = [];

function up(cmd, argv, env, url) {
  // own process group: npx → tsx → node; killing only npx left the servers running on their ports
  const p = spawn(cmd, argv, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'ignore'], detached: true });
  procs.push(p);
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      try {
        if ((await fetch(url)).ok) return resolve(p);
      } catch {}
      if (Date.now() - t0 > 90_000) return reject(new Error(`${url} did not start`));
      setTimeout(tick, 300);
    };
    tick();
  });
}
const cleanup = () =>
  procs.forEach((p) => {
    try {
      process.kill(-p.pid, 'SIGTERM');
    } catch {
      p.kill();
    }
  });
process.on('exit', cleanup);

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const stats = (xs) => ({ median: median(xs), p25: q(xs, 0.25), p75: q(xs, 0.75), min: Math.min(...xs), max: Math.max(...xs), n: xs.length, runs: xs });

const firstFrame = (page, t0) =>
  page.waitForFunction((t) => {
    const v = window.__evsiuPlayer?.video;
    return v && v.currentTime > 0 && v.readyState >= 2 && !v.paused ? performance.now() - t : false;
  }, t0, { timeout: 45_000, polling: 'raf' }).then((h) => h.jsonValue());

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
let prev = null;
try {
  prev = args.only ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
} catch {}
const results = { at: new Date().toISOString(), runs: RUNS, mock: prev?.mock ?? {}, live: prev?.live ?? {} };
const doMock = args.only !== 'live';
const doLive = args.only !== 'mock';

// ---------- 1. mock stack ----------
const MOCK = 'http://127.0.0.1:4352';
if (doMock) await up('node', ['--disable-warning=ExperimentalWarning', 'server/dist/index.js'], { MODE: 'mock', PORT: '4352', HOST: '127.0.0.1', WEB_DIR: 'dist/web', LOG_LEVEL: 'warn' }, `${MOCK}/healthz`);
async function mockRun(path, cache, fast) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  await ctx.addInitScript(([c, f]) => {
    try {
      if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"');
    } catch {}
    window.__evsiuMockCache = c;
    window.__evsiuFastLoad = f;
  }, [cache, fast]);
  const page = await ctx.newPage();
  await page.goto(`${MOCK}${path}`);
  await page.getByTestId('title-play').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="title-play"][data-focused="true"]'));
  await page.waitForTimeout(900); // dwell on Play (600 ms intent) + settle
  const t0 = await page.evaluate(() => performance.now());
  await page.keyboard.press('Enter');
  const ms = await firstFrame(page, t0);
  await ctx.close();
  return Math.round(ms);
}
for (const [name, path] of doMock ? [['movieHls', '/title/movie/m-tessellate'], ['episodeDirect', '/title/show/s-highcountry']] : []) {
  for (const cache of ['ram', 'nvme', 'cold']) {
    const b = [];
    const a = [];
    for (let i = 0; i < RUNS; i++) {
      // interleaved so drifting machine load hits both arms equally
      b.push(await mockRun(path, cache, false));
      a.push(await mockRun(path, cache, true));
    }
    results.mock[`${name}.${cache}`] = { before: stats(b), after: stats(a) };
    console.log(`mock ${name} ${cache}: before ${median(b)} ms → after ${median(a)} ms`);
  }
}

// ---------- 2. live-fake stacks ----------
const stacks = {
  // round 5's BFF: serial ledger → PlaybackInfo → segments, and the opening range asked for in one piece
  before: { port: 4353, env: { EVSIU_PLAY_SERIAL: '1', FIRST_RANGE_MB: '0' } },
  after: { port: 4354, env: {} },
};
const lat = { FAKE_LAT_PBI: '160', FAKE_LAT_API: '15', FAKE_LAT_STREAM: '3', NODE_ENV: 'test' };
for (const [k, st] of doLive ? Object.entries(stacks) : []) {
  for (const variant of ['ram', 'nvme']) {
    const port = st.port + (variant === 'nvme' ? 10 : 0);
    st[variant] = `http://127.0.0.1:${port}`;
    await up('npx', ['tsx', 'tests/live-fake/run.ts'], {
      ...lat, ...st.env, LIVE_PORT: String(port), HEADSTORE_DIR: mkdtempSync(join(tmpdir(), `evsiu-heads-${k}-${variant}-`)),
      ...(variant === 'nvme' ? { HEADSTORE: 'off', PBINFO_CACHE: 'off' } : {}),
    }, `http://127.0.0.1:${port}/healthz`);
  }
}
async function liveRun(base, variant, fast) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  await ctx.addInitScript((f) => (window.__evsiuFastLoad = f), fast);
  const page = await ctx.newPage();
  await page.goto(`${base}/profiles`);
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await page.getByTestId('home').waitFor();
  if (variant === 'ram') {
    // dwell on the title's Play button: the client hints the BFF (head store + PlaybackInfo for this device)
    await page.goto(`${base}/title/movie/tmdb-movie-900001`);
    await page.getByTestId('title-play').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="title-play"][data-focused="true"]'));
    await page.waitForTimeout(700);
    // the hint needs this device's caps from an earlier play (round 5 behaviour): one play first
    if (!(await page.evaluate(() => window.__evsiuWarmed))) {
      await page.goto(`${base}/play/tmdb-movie-900001?restart=1`);
      await firstFrame(page, await page.evaluate(() => performance.now()));
      await page.goto(`${base}/title/movie/tmdb-movie-900001`);
      await page.getByTestId('title-play').waitFor();
      await page.waitForTimeout(1500);
    }
  } else {
    await page.goto(`${base}/title/movie/tmdb-movie-900001`);
    await page.getByTestId('title-play').waitFor();
  }
  await page.waitForTimeout(400);
  const t0 = await page.evaluate(() => performance.now());
  await page.evaluate((u) => {
    history.pushState({}, '', u);
    dispatchEvent(new PopStateEvent('popstate'));
  }, '/play/tmdb-movie-900001?restart=1');
  const ms = await firstFrame(page, t0);
  const sess = await page.evaluate(() => ({ head: window.__evsiuPlayer?.session?.headCached ?? false }));
  await ctx.close();
  return { ms: Math.round(ms), head: sess.head };
}
for (const variant of doLive ? ['ram', 'nvme'] : []) {
  const b = [];
  const a = [];
  const heads = [];
  for (let i = 0; i < RUNS; i++) {
    b.push((await liveRun(stacks.before[variant], variant, false)).ms);
    const r = await liveRun(stacks.after[variant], variant, true);
    a.push(r.ms);
    heads.push(r.head);
  }
  results.live[variant] = { before: stats(b), after: stats(a), headCachedAfter: heads };
  console.log(`live ${variant}: before ${median(b)} ms → after ${median(a)} ms (head cached ${heads.filter(Boolean).length}/${heads.length})`);
}

await browser.close();
mkdirSync('bench-results', { recursive: true });
writeFileSync(OUT, JSON.stringify(results, null, 2));
console.log(`wrote ${OUT}`);
let failed = false;
if (args.budgets) {
  const { TTFF_BUDGETS } = await import('./bench-budgets.mjs');
  for (const [k, b] of Object.entries(TTFF_BUDGETS)) {
    const [grp, ...rest] = k.split('.');
    const m = results[grp]?.[rest.join('.')]?.after?.median;
    if (typeof m === 'number' && m > b) {
      console.log(`BUDGET FAILED: TTFF ${k} median ${m} ms > ${b} ms`);
      failed = true;
    }
  }
  if (!failed) console.log('TTFF budgets met');
}
cleanup();
process.exit(failed ? 1 : 0);
