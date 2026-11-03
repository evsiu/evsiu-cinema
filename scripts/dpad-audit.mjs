// D-pad audit harness: for each route (TV layout, mock mode) walks every (or a stratified sample of) focusable, presses
// ← → ↑ ↓ for real, reads where focus went and flags, against the geometry of the page at that moment:
//   skip   : an in-line neighbour (overlapping on the perpendicular axis, in the direction) exists but focus went to a
//            farther in-line element (skipped it)
//   jump   : an in-line neighbour exists but focus went to something not in line with it (another row / column)
//   dead   : an in-line neighbour exists but nothing moved
//   lost   : focus ended on no live focusable (body)
//   asym   : A -> B by dir, but the opposite key from B does not return to A (only counted where B is in line with A)
//   col    : (Up/Down) the right row but not the horizontally closest element of it (remembered column / first child)
//   rowjump: Left/Right changed rows (centre moved more than 60 % of a row height) while an in-line neighbour existed
// usage: node scripts/dpad-audit.mjs --base http://127.0.0.1:4420 --out audit.json [--max 70] [--only /movies,/shows] [--par 4]
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:4420');
const OUT = arg('out', 'dpad-audit.json');
const MAX = Number(arg('max', '70'));
const rawOut = process.argv.includes('--raw');
const ONLY = arg('only', '') ? arg('only', '').split(',') : null;

const ROUTES = [
  ['Home', '/'], ['Movies', '/movies'], ['Shows', '/shows'], ['Browse', '/browse'],
  ['Title movie', '/title/movie/m-meridian'], ['Title show', '/title/show/s-lowtide'],
  ['Search', '/search'], ['Live guide', '/live'], ['Live channels', '/live/channels'], ['Live recordings', '/live/recordings'],
  ['Sports', '/sports'], ['Sports league nba', '/sports/league/nba'], ['Sports league nfl', '/sports/league/nfl'], ['Sports olympics', '/sports/olympics'],
  ['Sports game', '/sports/game/nhl/nhl-2026-10-25-0'], ['Sports team', '/sports/team/nba/BOS'], ['Sports athlete', '/sports/player/nba/100001'], ['Sports F1', '/sports/league/f1'],
  ['My List', '/mylist'], ['Downloads', '/downloads'], ['Settings', '/settings'], ['Profiles', '/profiles'],
  ['Genre', '/genre/scifi'], ['Service', '/service/netflix'], ['Collections', '/collections'], ['Person', '/person/p-1'],
  ['Player', '/play/m-meridian'],
];

const DIRS = ['left', 'right', 'up', 'down'];
const KEY = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };
const OPP = { left: 'right', right: 'left', up: 'down', down: 'up' };

/** runs in the page: every live focusable with its layout rect (untransformed size around the drawn centre) */
const SNAP = () => {
  const out = {};
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const el of document.querySelectorAll('[data-fk]')) {
    if (el.closest('[data-nofocus]') || el.disabled) continue;
    if (!el.classList.contains('focusable')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const ow = el.offsetWidth;
    const oh = el.offsetHeight;
    const scaled = ow > 0 && oh > 0 && (Math.abs(ow - r.width) > 1.5 || Math.abs(oh - r.height) > 1.5);
    const w = scaled ? ow : r.width;
    const h = scaled ? oh : r.height;
    const l = r.left + r.width / 2 - w / 2;
    const t = r.top + r.height / 2 - h / 2;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    let hidden = false;
    for (let n = el; n && n !== document.body; n = n.parentElement) { if (parseFloat(getComputedStyle(n).opacity) === 0) { hidden = true; break; } }
    if (hidden) continue;
    const inRail = !!el.closest('.row-track');
    const onScreen = r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh;
    // "reachable by eye": on screen, or sitting further along a horizontal rail the user is looking at, or in the sidebar
    if (!onScreen && !inRail && !el.closest('.sidebar')) continue;
    out[el.getAttribute('data-fk')] = { l, t, r: l + w, b: t + h, w, h, tid: el.getAttribute('data-testid') || '' };
  }
  return out;
};
const FOCUS = () => {
  const k = window.__evsiuNav.getCurrentFocusKey();
  const ok = k && window.__evsiuNav.doesFocusableExist(k);
  return { k: ok ? k : null };
};

const TOL = 8; // px of gap that still counts as "the same distance"
const beamOf = (A, B, dir) => {
  const horiz = dir === 'left' || dir === 'right';
  const ov = horiz ? Math.min(A.b, B.b) - Math.max(A.t, B.t) : Math.min(A.r, B.r) - Math.max(A.l, B.l);
  const thin = horiz ? Math.min(A.h, B.h) : Math.min(A.w, B.w);
  return ov >= Math.max(1, Math.min(thin * 0.3, 12));
};
/** gap along the direction, or null when B is not in the direction at all */
const gapOf = (A, B, dir) => {
  const acx = (A.l + A.r) / 2, acy = (A.t + A.b) / 2, bcx = (B.l + B.r) / 2, bcy = (B.t + B.b) / 2;
  if (dir === 'right') return bcx > acx + 2 && B.l >= A.l - 1 ? Math.max(0, B.l - A.r) : null;
  if (dir === 'left') return bcx < acx - 2 && B.r <= A.r + 1 ? Math.max(0, A.l - B.r) : null;
  if (dir === 'down') return bcy > acy + 2 && B.t >= A.t - 1 ? Math.max(0, B.t - A.b) : null;
  return bcy < acy - 2 && B.b <= A.b + 1 ? Math.max(0, A.t - B.b) : null;
};
const onScreenX = (B, vw) => (B.l + B.r) / 2 >= 0 && (B.l + B.r) / 2 <= vw;

/** judge one press against the page geometry. rec = { key, dir, snap, to } */
export function classify(rec, vw = 1920) {
  const { key, dir, snap, to } = rec;
  const A = snap[key];
  const flags = [];
  if (!A) return flags;
  const vertical = dir === 'up' || dir === 'down';
  const inl = [];
  for (const [k, B] of Object.entries(snap)) {
    if (k === key) continue;
    if (vertical && !onScreenX(B, vw)) continue;
    const g = gapOf(A, B, dir);
    if (g !== null && beamOf(A, B, dir)) inl.push({ k, g, B });
  }
  inl.sort((x, y) => x.g - y.g);
  const near = inl[0];
  if (!to) return ['lost'];
  if (to === key) return near ? ['dead'] : [];
  const T = snap[to];
  if (!T) return [];
  const gT = gapOf(A, T, dir);
  const tBeam = gT !== null && beamOf(A, T, dir);
  if (near) {
    if (gT === null) flags.push('jump'); // not even in the direction
    else if (tBeam && gT > near.g + TOL) flags.push('skip'); // passed over a nearer in-line neighbour
    else if (!tBeam && !vertical) flags.push('jump'); // Left / Right left the row
    else if (!tBeam && vertical && gT > near.g - TOL) flags.push('jump'); // Up / Down to an unaligned element that is not nearer
    if (!vertical && !tBeam) {
      const dy = Math.abs((T.t + T.b) / 2 - (A.t + A.b) / 2);
      if (dy > Math.max(A.h, T.h) * 0.6) flags.push('rowjump');
    }
  }
  if (vertical && gT !== null) {
    // the right row but the wrong column: an element of the same row is clearly closer across
    const acx = (A.l + A.r) / 2;
    const tcx = (T.l + T.r) / 2;
    for (const [k, B] of Object.entries(snap)) {
      if (k === key || k === to || !onScreenX(B, vw)) continue;
      const g = gapOf(A, B, dir);
      if (g === null || Math.abs(g - gT) > TOL) continue;
      if (beamOf(A, B, dir) || !tBeam) {
        const bcx = (B.l + B.r) / 2;
        if (Math.abs(bcx - acx) < Math.abs(tcx - acx) - 40 && (beamOf(A, B, dir) || !tBeam)) { flags.push('col'); break; }
      }
    }
  }
  return flags;
}

async function press(page, dir) {
  const before = await page.evaluate(FOCUS);
  await page.keyboard.press(KEY[dir]);
  let after = before;
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(16);
    after = await page.evaluate(FOCUS);
    if (after.k !== before.k) break;
  }
  if (after.k !== before.k) await page.waitForTimeout(70); // scroll / reveal settles
  return after;
}

async function auditRoute(browser, name, path) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const res = { name, path, focusables: 0, sampled: 0, moves: 0, skip: 0, jump: 0, dead: 0, lost: 0, asym: 0, rowjump: 0, col: 0, examples: [], raw: [], error: null };
  try {
    await page.goto(`${BASE}/profiles?mockSpeed=6&layout=tv`);
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${BASE}/profiles?mockSpeed=6&layout=tv`);
    await page.getByTestId('profile-edison').click();
    await page.waitForSelector('[data-testid=home]', { timeout: 20000 });
    await page.goto(`${BASE}${path}${path.includes('?') ? '&' : '?'}mockSpeed=6&layout=tv`);
    await page.waitForTimeout(2500);
    const keys0 = Object.keys(await page.evaluate(SNAP));
    res.focusables = keys0.length;
    if (!keys0.length) { res.error = 'no focusables'; return res; }
    const step = Math.max(1, keys0.length / MAX);
    const picks = [];
    for (let i = 0; i < keys0.length && picks.length < MAX; i += step) picks.push(keys0[Math.floor(i)]);
    for (const key of picks) {
      // start from a clean focus (the router remembers the last arrow move for "straight back"; a programmatic focus forgets it)
      await page.evaluate((k) => window.__evsiuNav.setFocus(k), picks.find((x) => x !== key));
      await page.waitForTimeout(40);
      await page.evaluate((k) => window.__evsiuNav.setFocus(k), key);
      await page.waitForTimeout(120);
      if ((await page.evaluate(FOCUS)).k !== key) continue; // could not focus it (not a leaf / gone)
      res.sampled++;
      for (const dir of DIRS) {
        if ((await page.evaluate(FOCUS)).k !== key) {
          await page.evaluate((k) => window.__evsiuNav.setFocus(k), key);
          await page.waitForTimeout(120);
        }
        const snap = await page.evaluate(SNAP);
        const A = snap[key];
        if (!A) continue;
        const after = await press(page, dir);
        const T = after.k;
        const rec = { key, dir, snap, to: T };
        if (rawOut) {
          // compact: only what classify() needs
          const lite = {};
          for (const [k, v] of Object.entries(snap)) lite[k] = { l: Math.round(v.l), t: Math.round(v.t), r: Math.round(v.r), b: Math.round(v.b), w: Math.round(v.w), h: Math.round(v.h) };
          res.raw.push({ key, dir, to: T, tid: A.tid, snap: lite });
        }
        for (const f of classify(rec)) {
          res[f]++;
          if (res.examples.length < 80) res.examples.push(`${f} ${key}(${A.tid}) ${dir} -> ${T}`);
        }
        if (T && T !== key) {
          res.moves++;
          if (snap[T] && beamOf(A, snap[T], dir) && gapOf(A, snap[T], dir) !== null) {
            const back = await press(page, OPP[dir]);
            if (back.k !== key) { res.asym++; if (res.examples.length < 80) res.examples.push(`asym ${key}(${A.tid}) ${dir} -> ${T} back-> ${back.k}`); }
          }
        }
      }
    }
  } catch (e) {
    res.error = String(e).slice(0, 200);
  } finally {
    await ctx.close();
  }
  return res;
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const routes = ROUTES.filter(([, p]) => !ONLY || ONLY.includes(p));
const results = [];
const queue = [...routes];
await Promise.all(Array.from({ length: Number(arg('par', '4')) }, async () => {
  for (let r = queue.shift(); r; r = queue.shift()) {
    const t0 = Date.now();
    const out = await auditRoute(browser, r[0], r[1]);
    results.push(out);
    console.log(`${out.name.padEnd(18)} foc=${String(out.focusables).padStart(4)} smp=${String(out.sampled).padStart(3)} mv=${String(out.moves).padStart(3)} skip=${out.skip} jump=${out.jump} dead=${out.dead} lost=${out.lost} asym=${out.asym} rowjump=${out.rowjump} col=${out.col} ${out.error ?? ''} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
}));
await browser.close();
results.sort((a, b) => ROUTES.findIndex((r) => r[0] === a.name) - ROUTES.findIndex((r) => r[0] === b.name));
writeFileSync(OUT, JSON.stringify(results, null, 1));
