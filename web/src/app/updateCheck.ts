// Seamless updates for a long-lived SPA tab or TV app: when the server ships a new build (a different hashed entry
// script in index.html), reload at the next quiet moment — a route change while nothing is playing — instead of
// running stale code until someone thinks to refresh. Packaged/file:// shells (Tizen, webOS) are left alone.
const ENTRY_RE = /assets\/index-[A-Za-z0-9_-]+\.js/;

function currentEntry(): string | null {
  for (const s of Array.from(document.scripts)) {
    const m = s.src.match(ENTRY_RE);
    if (m) return m[0];
  }
  return null;
}

export function startUpdateCheck(opts: { everyMs?: number; isBusy?: () => boolean } = {}): void {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  const mine = currentEntry();
  if (!mine) return; // dev server (no hashed entry)
  let pending = false;
  const check = async () => {
    if (pending) return;
    try {
      const html = await (await fetch('/', { cache: 'no-store', credentials: 'same-origin' })).text();
      const live = html.match(ENTRY_RE)?.[0];
      if (live && live !== mine) pending = true;
    } catch {
      /* offline: try later */
    }
  };
  const maybeReload = () => {
    if (pending && !(opts.isBusy?.() ?? false)) location.reload();
  };
  setInterval(() => void check(), opts.everyMs ?? 10 * 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check().then(maybeReload);
  });
  // route changes (pushState/popstate) are quiet moments
  window.addEventListener('popstate', maybeReload);
  const push = history.pushState.bind(history);
  history.pushState = (...args: Parameters<History['pushState']>) => {
    push(...args);
    queueMicrotask(maybeReload);
  };
  void check();
}
