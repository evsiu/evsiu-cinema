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

/**
 * A code-split chunk failed to load: almost always a page opened before an update asking for a chunk the new build no
 * longer has. Reload the same URL once (into the new build) instead of leaving the route broken; a second failure
 * within a minute is a real network problem and is left to the page's error state.
 */
export function recoverFromStaleChunk(): boolean {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return false;
  const KEY = 'evsiu.cinema.chunkReloadAt';
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  // never in the middle of a film
  if (document.querySelector('[data-testid="video-player"]')) return false;
  location.reload();
  return true;
}

if (typeof window !== 'undefined') window.addEventListener('vite:preloadError', (e) => {
  if (recoverFromStaleChunk()) e.preventDefault();
});
