// Boot diagnostics for TVs (no devtools there): uncaught errors, unhandled rejections and long main-thread stalls are posted to the
// BFF log, and a launch that never reached a painted Home marks the NEXT launch as "lite" (no brand shelf, seasonal layers or collection
// lanes) so a heavy page can never leave the app stuck on its skeleton. Never throws, never blocks.
const KEY_PENDING = 'evsiu-boot-pending';
const KEY_LITE = 'evsiu-lite';
let sent = 0;

function post(what: string, detail: Record<string, unknown> = {}): void {
  if (sent >= 12) return;
  sent++;
  try {
    void fetch('/api/client-log', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', keepalive: true, body: JSON.stringify({ what, t: Math.round(performance.now()), ...detail, ua: navigator.userAgent.slice(0, 120) }) }).catch(() => undefined);
  } catch { /* ignore */ }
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
export function setLite(on: boolean): void {
  try { if (on) localStorage.setItem(KEY_LITE, '1'); else localStorage.removeItem(KEY_LITE); } catch { /* ignore */ }
}

export function startDiagnostics(): void {
  if (typeof window === 'undefined') return;
  try {
    if (sessionStorage.getItem(KEY_PENDING) === '1' || localStorage.getItem(KEY_PENDING) === '1') {
      // the previous launch started but never painted Home: lite from now on until the user turns it off in Settings
      if (localStorage.getItem(KEY_LITE) !== '1') localStorage.setItem(KEY_LITE, `auto:${Date.now()}`);
      post('boot:previous-launch-never-painted', { lite: true });
    }
    localStorage.setItem(KEY_PENDING, '1');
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

/** Home (or any first catalog page) is on screen: this launch worked */
export function markPainted(page: string): void {
  try { localStorage.removeItem(KEY_PENDING); } catch { /* ignore */ }
  post(`boot:painted:${page}`, { lite: isLite() });
}
