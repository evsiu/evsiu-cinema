// D-pad crawler (docs/notes/dpad-audit-2026-11-06.md): drives one route with the remote's keys on the TV layout and reports what a person with a
// Fire TV remote would hit. Two passes:
//   graph  : from the default focus, a breadth-first walk over the focus graph (setFocus + nextFocusKey, the same function an arrow press
//            uses; controls with their own arrow handler are walked with real key events) -> reachable set, edges, dead ends
//   walk   : real key presses (Android key codes set on the event) -> lost focus, stuck, double moves, lag, scroll-into-view
// Everything measured is returned as plain data (Defect[]) so a spec can assert on it and the doc table can be generated from it.
import type { Page } from '@playwright/test';

export type DefectKind =
  | 'lost'           // focus ended on no live focusable (document.activeElement = body and no engine focus)
  | 'hidden'         // focused element is display:none / visibility:hidden / opacity 0 / zero-size
  | 'offscreen'      // focused element is not (fully) inside the viewport once the reveal has settled
  | 'unsafe'         // focused element is inside the viewport but within `SAFE` px of an edge (TV safe zone), reported separately
  | 'unreachable'    // a live focusable that no key path from the default focus reaches
  | 'dead'           // a direction does nothing although a focusable lies that way (an obvious neighbour)
  | 'stuck'          // a real key press changed nothing although the graph says it should have moved
  | 'double'         // one press moved focus to something other than the graph's pick (two items per press / a different target)
  | 'noinitial'      // the page has focusables but none is focused after it settled
  | 'escape'         // focus left a trapped overlay (boundary) with a direction key
  | 'tiny'           // focus ring target smaller than 24 px on one axis
  | 'autokey'        // a focusable without a focus key of its own (the engine's `sn:focusable-item-N`): position restore cannot put focus back on it
  | 'pointeronly'    // a visible button / link / role=button that is not a D-pad target (no focus key, not inside one): a remote cannot press it
  | 'lag';           // a key press took longer than LAG_MS to show a new focus

export interface Defect { kind: DefectKind; at: string; dir?: string; to?: string; note: string }

export interface CrawlResult {
  route: string;
  initial: string | null;
  nodes: number;
  reachable: number;
  total: number;
  defects: Defect[];
  /** the focus path of the real-key walk */
  path: string[];
  msPerPress: { p50: number; p95: number; max: number };
  truncated: boolean;
  /** the focus graph: key -> [left, right, up, down] targets */
  edges: Record<string, (string | null)[]>;
}

export const SAFE = 96;
export const LAG_MS = 450;

type NavApi = {
  setFocus: (k: string) => void;
  getCurrentFocusKey: () => string | null;
  doesFocusableExist: (k: string) => boolean;
  nextFocusKey: (k: string, d: 'left' | 'right' | 'up' | 'down', commit?: boolean) => string | null;
  hasOwnArrow?: (k: string) => boolean;
};
declare global { interface Window { __evsiuNav: NavApi } }

/** sign in as the mock profile on the TV layout and open `path` */
export async function openRoute(page: Page, path: string, opts: { q?: string } = {}): Promise<void> {
  const q = opts.q ?? 'mockSpeed=6&layout=tv&fx=off';
  await page.goto(`/profiles?${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?${q}`);
  await page.getByTestId('profile-edison').click();
  await page.waitForSelector('[data-testid="home"]', { timeout: 20000 });
  if (path !== '/') {
    await page.goto(path + (path.includes('?') ? '&' : '?') + q);
    await page.waitForFunction(() => document.querySelectorAll('[data-fk]').length > 0, null, { timeout: 20000 }).catch(() => undefined);
  }
  await page.evaluate(() => document.documentElement.classList.add('kbd'));
  // wait until the page has stopped adding focusables (staged mounts): the count unchanged for 700 ms, at most 8 s
  await page.evaluate(() => new Promise<void>((res) => {
    let last = -1; let since = performance.now(); const t0 = since;
    const tick = () => {
      const n = document.querySelectorAll('[data-fk]').length;
      if (n !== last) { last = n; since = performance.now(); }
      if (performance.now() - since > 700 || performance.now() - t0 > 8000) res(); else setTimeout(tick, 120);
    };
    tick();
  }));
  await settle(page, 300);
}

export async function settle(page: Page, ms = 250): Promise<void> {
  await page.evaluate((m) => new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(res, m)))), ms);
}

/** Android remote keys as the WebView hands them to a page: Up 38, Down 40, Left 37, Right 39 (DPAD_* 19..22 are Android's own codes) */
export const KEYS = {
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  select: { key: 'Enter', code: 'Enter', keyCode: 13 },
  back: { key: 'Escape', code: 'Escape', keyCode: 27 },
} as const;

/** dispatch a key (down then up) with an explicit keyCode, the way the native shell / voice bridge does */
export async function sendKey(page: Page, k: { key: string; code?: string; keyCode: number }, hold = 0): Promise<void> {
  await page.evaluate(async ({ k, hold }) => {
    const mk = (type: string, repeat = false) => {
      const e = new KeyboardEvent(type, { key: k.key, code: k.code ?? k.key, bubbles: true, cancelable: true, repeat });
      Object.defineProperty(e, 'keyCode', { get: () => k.keyCode });
      Object.defineProperty(e, 'which', { get: () => k.keyCode });
      return e;
    };
    (document.activeElement ?? document.body).dispatchEvent(mk('keydown'));
    if (hold) await new Promise((r) => setTimeout(r, hold));
    (document.activeElement ?? document.body).dispatchEvent(mk('keyup'));
  }, { k, hold });
}

/** what is focused, from both the engine and the DOM */
export function snapshotFocus(page: Page) {
  return page.evaluate(() => {
    const k = window.__evsiuNav.getCurrentFocusKey();
    const el = k ? document.querySelector<HTMLElement>(`[data-fk="${CSS.escape(k)}"]`) : null;
    return { k, live: !!(k && window.__evsiuNav.doesFocusableExist(k) && el), tag: document.activeElement?.tagName ?? '' };
  });
}

/** the whole crawl for the current page */
export async function crawl(page: Page, route: string, o: { maxNodes?: number; walk?: number; budgetMs?: number; reopen?: () => Promise<void> } = {}): Promise<CrawlResult> {
  const maxNodes = o.maxNodes ?? 220;
  const walkN = o.walk ?? 60;
  const budgetMs = o.budgetMs ?? 70000;
  const defects: Defect[] = [];
  const add = (d: Defect) => { if (!defects.some((x) => x.kind === d.kind && x.at === d.at && x.dir === d.dir)) defects.push(d); };

  const T0 = Date.now();
  const dbg = (m: string) => { if (process.env.DPAD_DEBUG) console.log(`[crawl ${route}] ${Date.now() - T0} ms ${m}`); };
  const init = await snapshotFocus(page);
  dbg('initial focus ' + init.k);
  const total0 = await page.evaluate(() => document.querySelectorAll('[data-fk]:not([data-nofocus] *):not([data-nofocus])').length);
  if (!init.live && total0 > 0) add({ kind: 'noinitial', at: '-', note: `${total0} focusables, none focused` });
  const start = init.k;
  void total0;

  // pointer-only controls: interactive elements the remote cannot reach
  const po = await page.evaluate(() => {
    const out: string[] = [];
    document.querySelectorAll<HTMLElement>('button, a[href], [role=button], [role=tab], select, input:not([type=hidden])').forEach((el) => {
      if (el.closest('[data-fk]') || el.hasAttribute('data-fk')) return;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none') return;
      for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) if (parseFloat(getComputedStyle(n).opacity) === 0 || n.getAttribute('aria-hidden') === 'true') return;
      if (el.closest('.visually-hidden')) return;
      out.push(`${el.tagName.toLowerCase()}.${(el.className && String(el.className).split(' ')[0]) || ''}${el.getAttribute('data-testid') ? '[' + el.getAttribute('data-testid') + ']' : ''} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}"`);
    });
    return out;
  });
  for (const x of po) add({ kind: 'pointeronly', at: x, note: 'not a D-pad target' });

  // ---- pass 1: the graph (one in-page async walk: setFocus -> settle -> nextFocusKey x4; checks each node as drawn) ----
  const g = await page.evaluate(async ({ start, maxNodes, budgetMs, SAFE }) => {
    const nav = window.__evsiuNav;
    const t0 = performance.now();
    const raf2 = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const live = (): string[] => {
      const out: string[] = [];
      document.querySelectorAll<HTMLElement>('[data-fk]').forEach((el) => {
        if (el.closest('[data-nofocus]') || (el as HTMLButtonElement).disabled) return;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none') return;
        out.push(el.getAttribute('data-fk') as string);
      });
      return out;
    };
    const rectOf = (k: string) => {
      const el = document.querySelector<HTMLElement>(`[data-fk="${CSS.escape(k)}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { el, r };
    };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const seen = new Map<string, { dirs: Record<string, string | null> }>();
    const pointed = new Set<string>(); // every key some move lands on (it may have unmounted again by the time the walk gets to it)
    const nodeDefects: { kind: string; at: string; dir?: string; to?: string; note: string }[] = [];
    const queue: string[] = start ? [start] : live().slice(0, 1);
    let truncated = false;
    let full = 0;
    const DIRS = ['left', 'right', 'up', 'down'] as const;
    // the walk runs in rounds: a page that mounts in stages, or a sticky row whose neighbours depend on how far the page is scrolled,
    // can point somewhere new only when asked again later; those keys are walked in the next round
    for (let round = 0; round < 4 && queue.length && !truncated; round++) {
    while (queue.length) {
      if (full >= maxNodes || performance.now() - t0 > budgetMs) { truncated = true; break; }
      const k = queue.pop() as string; // newest first: the node just pointed to is still mounted (a windowed grid unmounts the rows it scrolled away from)
      (window as unknown as { __crawl?: unknown }).__crawl = { n: seen.size, k, q: queue.length, t: Math.round(performance.now() - t0) };
      if (seen.has(k)) continue;
      if (!nav.doesFocusableExist(k)) continue;
      // a long rail: cards past the third are only chained by Right / Left (no focus, no checks) except every sixth, so a 40-card rail costs ~8 full visits
      const cardEl = document.querySelector<HTMLElement>(`[data-fk="${CSS.escape(k)}"]`);
      const trackEl = cardEl?.closest('.row-track');
      if (cardEl && trackEl) {
        const idx = Array.prototype.indexOf.call(trackEl.querySelectorAll('[data-fk]'), cardEl);
        if (idx > 2 && idx % 6 !== 0) {
          const lite: Record<string, string | null> = {};
          for (const d of ['right', 'left'] as const) {
            const to = nav.nextFocusKey(k, d, false);
            lite[d] = to;
            if (to) pointed.add(to);
            if (to && !seen.has(to) && !queue.includes(to)) queue.push(to);
          }
          // the last mounted card of a rail that grows as focus nears its end: it is visited for real (focus makes the next chunk mount)
          if (lite.right) { seen.set(k, { dirs: lite }); continue; }
        }
      }
      full++;
      nav.setFocus(k);
      await raf2();
      await new Promise((r) => setTimeout(r, 20));
      const cur = nav.getCurrentFocusKey();
      const info = rectOf(k);
      if (cur !== k) { nodeDefects.push({ kind: 'lost', at: k, note: `setFocus(${k}) left focus on ${cur}` }); }
      if (info) {
        const { el, r } = info;
        const cs = getComputedStyle(el);
        let op = 1;
        for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) op = Math.min(op, parseFloat(getComputedStyle(n).opacity));
        if (cs.visibility === 'hidden' || cs.display === 'none' || op === 0 || r.width < 1 || r.height < 1) nodeDefects.push({ kind: 'hidden', at: k, note: `vis=${cs.visibility} disp=${cs.display} op=${op} ${Math.round(r.width)}x${Math.round(r.height)}` });
        else {
          // a rail card is clipped by its track: judge against the page viewport (the reveal must bring it in) and against the scroll box
          if (r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) nodeDefects.push({ kind: 'offscreen', at: k, note: `rect ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} vs ${vw}x${vh}` });
          else if (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > vh + 1) {
            // partly out of the screen: ok for a tall element that is bigger than the screen, otherwise a reveal miss
            const tall = r.height > vh * 0.9 || r.width > vw * 0.95;
            if (!tall) nodeDefects.push({ kind: 'offscreen', at: k, note: `partly off: ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.right)},${Math.round(r.bottom)} vs ${vw}x${vh}` });
          } else if (r.left < SAFE / 2 && !el.closest('[data-top], .tabbar-wrap, .sidebar')) {
            nodeDefects.push({ kind: 'unsafe', at: k, note: `left ${Math.round(r.left)} < ${SAFE / 2}` });
          } else if (r.bottom > vh - SAFE / 3 && r.height < vh * 0.5) {
            nodeDefects.push({ kind: 'unsafe', at: k, note: `bottom ${Math.round(r.bottom)} > ${Math.round(vh - SAFE / 3)}` });
          }
          if ((r.width < 24 || r.height < 24) && !el.closest('.sk')) nodeDefects.push({ kind: 'tiny', at: k, note: `${Math.round(r.width)}x${Math.round(r.height)}` });
        }
      }
      const rec: Record<string, string | null> = {};
      for (const d of DIRS) {
        let to = nav.nextFocusKey(k, d, true);
        // the last mounted card of a rail grows the rail on an idle callback after focus lands: give it a moment before calling the end a dead end
        if (!to && d === 'right' && document.querySelector(`[data-fk="${CSS.escape(k)}"]`)?.closest('.row-track')) {
          await new Promise((r) => setTimeout(r, 350));
          to = nav.nextFocusKey(k, d, true);
        }
        rec[d] = to;
        if (to) pointed.add(to);
        if (to && !seen.has(to) && !queue.includes(to)) queue.push(to);
        // an obvious neighbour that the move did not find: something live lies strictly in that half-plane, in view, in the same boundary
        if (!to) {
          const me = rectOf(k);
          if (me) {
            const scope = me.el.closest('[data-boundary]') ?? document;
            let found: string | null = null;
            scope.querySelectorAll<HTMLElement>('[data-fk]').forEach((el) => {
              if (found || el === me.el || el.closest('[data-nofocus]') || (el as HTMLButtonElement).disabled) return;
              const r = el.getBoundingClientRect();
              if (r.width < 1 || r.height < 1) return;
              const cs = getComputedStyle(el);
              if (cs.visibility === 'hidden' || cs.display === 'none') return;
              const cx = (r.left + r.right) / 2;
              const cy = (r.top + r.bottom) / 2;
              const mx = (me.r.left + me.r.right) / 2;
              const my = (me.r.top + me.r.bottom) / 2;
              const inView = cx > 0 && cx < vw;
              const beamV = Math.min(r.right, me.r.right) - Math.max(r.left, me.r.left) > 8;
              const beamH = Math.min(r.bottom, me.r.bottom) - Math.max(r.top, me.r.top) > 8;
              if (d === 'down' && r.top >= me.r.bottom - 1 && cy > my && inView) found = el.getAttribute('data-fk');
              else if (d === 'up' && r.bottom <= me.r.top + 1 && cy < my && inView) found = el.getAttribute('data-fk');
              else if (d === 'right' && r.left >= me.r.right - 1 && cx > mx && beamH) found = el.getAttribute('data-fk');
              else if (d === 'left' && r.right <= me.r.left + 1 && cx < mx && beamH) found = el.getAttribute('data-fk');
              void beamV;
            });
            // Left / Right at a rail's end never hop to another row (documented); Up from content to the top bar is the first-row rule
            if (found && (d === 'up' || d === 'down')) nodeDefects.push({ kind: 'dead', at: k, dir: d, to: found, note: `${d} finds nothing but ${found} lies that way` });
            else if (found && !me.el.closest('.row-track')) nodeDefects.push({ kind: 'dead', at: k, dir: d, to: found, note: `${d} finds nothing but ${found} is in line` });
          }
        }
      }
      seen.set(k, { dirs: rec });
    }
    // pages that mount in stages (Settings groups, lazy lanes) add rows after the first nodes were walked: every visited node is asked again, read-only
    for (const k of seen.keys()) {
      if (!nav.doesFocusableExist(k)) continue;
      for (const d of DIRS) {
        const to = nav.nextFocusKey(k, d, false);
        if (to) pointed.add(to);
        if (to && !seen.has(to) && !queue.includes(to)) queue.push(to);
      }
    }
    }
    const all = live();
    return { pointed: [...pointed], seen: [...seen.entries()].map(([k, v]) => ({ k, ...v })), all, nodeDefects, truncated };
  }, { start, maxNodes, budgetMs, SAFE });

  dbg(`graph done ${g.seen.length} nodes`);
  for (const d of g.nodeDefects) add(d as Defect);
  const reached = new Set([...g.seen.map((s) => s.k), ...g.pointed]);
  const auto = g.all.filter((k) => k.startsWith('sn:'));
  if (auto.length) add({ kind: 'autokey', at: `${auto.length} focusables`, note: auto.slice(0, 3).join(', ') });
  for (const k of g.all) if (!reached.has(k) && !g.truncated) add({ kind: 'unreachable', at: k, note: 'no key path from the default focus' });

  // ---- pass 2: real key presses (cycle through the directions; each press is compared with what the graph says) ----
  // a fresh page for the walk: the graph pass left rails scrolled sideways and the page scrolled down
  if (o.reopen) { await o.reopen(); await settle(page, 400); }
  const path: string[] = [];
  const times: number[] = [];
  const graph = new Map(g.seen.map((s) => [s.k, s.dirs]));
  const seq = ['down', 'down', 'right', 'right', 'down', 'up', 'left', 'down', 'right', 'up', 'up', 'left', 'left', 'down', 'down', 'down', 'right', 'right', 'right', 'up', 'left', 'up', 'up', 'up', 'down', 'right'] as const;
  if (start && (await page.evaluate((k) => window.__evsiuNav.doesFocusableExist(k), start))) {
    await page.evaluate((k) => window.__evsiuNav.setFocus(k), start);
    await settle(page, 200);
    // the whole walk runs in the page (one round trip): press, wait for the move (or 500 ms), compare with the graph
    const steps = await page.evaluate(async ({ walkN, seq }) => {
      const nav = window.__evsiuNav;
      const out: { dir: string; before: string | null; after: string | null; live: boolean; expect: string | null; own: boolean; dt: number }[] = [];
      for (let i = 0; i < walkN; i++) {
        const dir = seq[i % seq.length];
        const before = nav.getCurrentFocusKey();
        if (!before) break;
        const expect = nav.nextFocusKey(before, dir as 'left', false);
        const own = !!nav.hasOwnArrow?.(before);
        const kc = { left: 37, up: 38, right: 39, down: 40 }[dir] as number;
        const name = { left: 'ArrowLeft', up: 'ArrowUp', right: 'ArrowRight', down: 'ArrowDown' }[dir] as string;
        const mk = (type: string) => { const e = new KeyboardEvent(type, { key: name, code: name, bubbles: true, cancelable: true }); Object.defineProperty(e, 'keyCode', { get: () => kc }); return e; };
        const t0 = performance.now();
        (document.activeElement ?? document.body).dispatchEvent(mk('keydown'));
        (document.activeElement ?? document.body).dispatchEvent(mk('keyup'));
        let after = nav.getCurrentFocusKey();
        while (after === before && performance.now() - t0 < 500) { await new Promise((r) => setTimeout(r, 25)); after = nav.getCurrentFocusKey(); }
        const dt = Math.round(performance.now() - t0);
        const live = !!(after && nav.doesFocusableExist(after) && document.querySelector(`[data-fk="${CSS.escape(after)}"]`));
        out.push({ dir, before, after, live, expect, own, dt });
        if (!live) break;
        await new Promise((r) => setTimeout(r, after !== before ? 160 : 40));
      }
      return out;
    }, { walkN, seq: [...seq] });
    for (const st of steps) {
      path.push(`${st.dir[0].toUpperCase()}:${st.after ?? '-'}`);
      if (!st.live) { add({ kind: 'lost', at: st.before ?? '-', dir: st.dir, note: `focus is ${st.after} (not a live focusable) after ${st.dir}` }); break; }
      if (st.after === st.before && st.expect && !st.own) add({ kind: 'stuck', at: st.before ?? '-', dir: st.dir, to: st.expect, note: `${st.dir} should reach ${st.expect}` });
      else if (st.after !== st.before) {
        times.push(st.dt);
        if (st.expect && st.after !== st.expect && !st.own) add({ kind: 'double', at: st.before ?? '-', dir: st.dir, to: st.after ?? '', note: `${st.dir} went to ${st.after}, the graph said ${st.expect}` });
        if (st.dt > LAG_MS) add({ kind: 'lag', at: st.before ?? '-', dir: st.dir, note: `${st.dt} ms` });
      }
    }
  }
  dbg('walk done');
  times.sort((a, b) => a - b);
  const q = (p: number) => (times.length ? times[Math.min(times.length - 1, Math.floor(times.length * p))] : 0);
  void graph;
  return {
    route, initial: start, nodes: g.seen.length, reachable: reached.size, total: g.all.length,
    edges: Object.fromEntries(g.seen.map((s) => [s.k, ['left', 'right', 'up', 'down'].map((d) => s.dirs[d] ?? null)])),
    defects, path, msPerPress: { p50: q(0.5), p95: q(0.95), max: times.length ? times[times.length - 1] : 0 }, truncated: g.truncated,
  };
}
