// Boot diagnostics for TVs (no devtools there): uncaught errors, unhandled rejections and long main-thread stalls are posted to the
// BFF log, and a launch that never reached a painted Home is logged (it no longer hides tiles). Never throws, never blocks.
import { crumb, installCrumbs, sendClientLog } from './crumbs';
import { renderer } from './glass';

declare const __BUILD_TIME__: string | undefined; // injected by vite (web/vite.config.ts); not defined under vitest
const KEY_PENDING = 'evsiu-boot-pending';
const KEY_LITE = 'evsiu-lite';

function post(what: string, detail: Record<string, unknown> = {}): void {
  sendClientLog(what, detail); // breadcrumbs attached, rate-limited (app/crumbs.ts)
}
export const report = post;

/** lite pages: set by the watchdog (or the user), or automatically when the last launch never painted */
export function isLite(): boolean {
  try {
    const v = localStorage.getItem(KEY_LITE);
    if (v === '1') return true; // chosen by the user ("Use the lighter page"): stays until they turn it off
    // set automatically after a launch that never painted: only for two hours. A launch that was simply closed early (or went
    // straight to Live) used to leave the app on the bare page, with no season or brand shelf, until someone found the setting.
    const m = v ? /^auto:(\d+)$/.exec(v) : null;
    if (m && Date.now() - Number(m[1]) < 2 * 3600_000) return true;
    if (m) localStorage.removeItem(KEY_LITE);
    return false;
  } catch { return false; }
}
/**
 * "lite" trims decoration only (ornaments, animation, blur). It never removes a content tile: the streaming shelf, seasonal layers
 * and collection lanes always render. A flag left by an older build (which DID hide them) is cleared once, when the build changes.
 */
export function liteStaleFor(storedBuild: string | null, build: string): boolean { return storedBuild !== build; }
export function recoverLite(build: string): boolean {
  try {
    if (!liteStaleFor(localStorage.getItem('evsiu-lite-build'), build)) return false;
    localStorage.setItem('evsiu-lite-build', build);
    const had = localStorage.getItem(KEY_LITE) !== null;
    localStorage.removeItem(KEY_LITE);
    return had;
  } catch { return false; }
}
export function setLite(on: boolean): void {
  try { if (on) localStorage.setItem(KEY_LITE, '1'); else localStorage.removeItem(KEY_LITE); } catch { /* ignore */ }
}

/**
 * Did the previous launch hang before painting? The pending flag holds the time the first unproven launch started. A launch that was only
 * a few seconds old when the next one began (a deep link followed by another page load, a quick relaunch) has not had time to prove
 * anything, so it must not flip the app into lite mode (that hid the season and brand shelf for two hours). "1" is the old format.
 */
export const BOOT_PROOF_MS = 12_000;
export function bootPendingVerdict(raw: string | null, now: number): { neverPainted: boolean; next: string } {
  if (!raw) return { neverPainted: false, next: String(now) };
  const since = raw === '1' ? 0 : Number(raw);
  if (!Number.isFinite(since)) return { neverPainted: true, next: String(now) };
  if (now - since >= BOOT_PROOF_MS) return { neverPainted: true, next: String(now) };
  return { neverPainted: false, next: String(since) }; // still unproven: keep the original start time
}

export function startDiagnostics(): void {
  if (typeof window === 'undefined') return;
  installCrumbs();
  try {
    if (recoverLite(typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : 'dev')) post('boot:lite-flag-cleared', {});
    if (isLite()) document.documentElement.setAttribute('data-lite', '1');
    const verdict = bootPendingVerdict(localStorage.getItem(KEY_PENDING) ?? sessionStorage.getItem(KEY_PENDING), Date.now());
    if (verdict.neverPainted) {
      // the previous launch started but never painted Home: reported to the log only; it no longer changes the page (it used to hide the tiles for two hours)
      post('boot:previous-launch-never-painted', { lite: false });
    }
    localStorage.setItem(KEY_PENDING, verdict.next);
    // a launch that is still running and drawing frames 10 s later worked, whichever page it opened on (Live, a title …)
    setTimeout(() => requestAnimationFrame(() => { try { localStorage.removeItem(KEY_PENDING); } catch { /* ignore */ } }), 10_000);
  } catch { /* ignore */ }
  window.addEventListener('error', (e) => post('js-error', { msg: String(e.message).slice(0, 200), src: String(e.filename ?? '').split('/').pop(), line: e.lineno, col: e.colno }));
  window.addEventListener('unhandledrejection', (e) => post('js-rejection', { msg: String((e.reason as Error)?.message ?? e.reason).slice(0, 200) }));
  try {
    new PerformanceObserver((list) => {
      for (const en of list.getEntries()) if (en.duration >= 1500) post('longtask', { ms: Math.round(en.duration), at: Math.round(en.startTime) });
    }).observe({ entryTypes: ['longtask'] });
  } catch { /* longtask unsupported */ }
}

let bootPainted = false;
/** Home (or any first catalog page) is on screen: this launch worked. Reported to the BFF once per launch: Home mounts again every
 *  time Back returns to it, and each visit used to post another "boot:painted" (seen in the NAS log at 25 and 33 minutes into a session) */
export function markPainted(page: string): void {
  crumb('painted', page);
  if (bootPainted) return;
  bootPainted = true;
  try { localStorage.removeItem(KEY_PENDING); } catch { /* ignore */ }
  // the glass look in force and why (lite on a desktop is almost always a browser with hardware acceleration off): one line answers "why is it matte".
  // Asking for the GPU name creates a WebGL context (tens of ms on a Fire Stick): it waits until the page is idle, never the first frames of Home
  const send = () => {
    let glass: Record<string, unknown> = {};
    try {
      const h = document.documentElement;
      glass = { glass: h.dataset.glass, glassWhy: h.dataset.glassWhy ?? null, gpu: renderer().slice(0, 80) };
    } catch { /* no document */ }
    post(`boot:painted:${page}`, { lite: isLite(), ...glass });
  };
  const ric = (globalThis as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  setTimeout(() => (ric ? ric(send, { timeout: 10_000 }) : send()), 3000);
}
