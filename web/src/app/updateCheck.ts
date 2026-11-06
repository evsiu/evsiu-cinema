// Seamless updates for a long-lived SPA tab or TV app: when the server ships a new build (a different hashed entry
// script in index.html), reload at the next quiet moment — a route change while nothing is playing — instead of
// running stale code until someone thinks to refresh. Packaged/file:// shells (Tizen, webOS) are left alone.
import type { BuildReport, ConfigResponse } from '../../../shared/api';
declare const __BUILD_TIME__: string | undefined; // injected by vite (web/vite.config.ts); not defined under vitest
declare const __BUILD_SHA__: string | undefined;
declare const __APP_VERSION__: string | undefined;
const ENTRY_RE = /assets\/index-[A-Za-z0-9_-]+\.js/;

/** this bundle's own build (vite define): 'dev' under the dev server and vitest */
export const loadedBuild = {
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
  sha: typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'dev',
  time: typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '',
};

/** what the server says it runs (GET /api/config -> build); null when there is no BFF to ask (packaged shells, offline) */
export async function fetchServerBuild(): Promise<BuildReport | null> {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return null;
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}api/config`, { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) return null;
    return ((await r.json()) as ConfigResponse).build ?? null;
  } catch {
    return null;
  }
}

/** the server serves a different web build than the one this page loaded (both must be known: a build without a commit never claims a difference) */
export function buildDiffers(loaded: { sha: string; time: string }, served: { sha: string; time: string } | null | undefined): boolean {
  if (!served) return false;
  if (loaded.sha === 'dev' || loaded.sha === 'packaged') return false;
  if (loaded.sha !== 'unknown' && served.sha !== 'unknown') return loaded.sha !== served.sha;
  return !!loaded.time && !!served.time && loaded.time !== served.time;
}

export const UPDATE_EVENT = 'evsiu:update-available';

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
  const flag = () => {
    if (pending) return;
    pending = true;
    // the app shows a small "update available, reload" toast (App.tsx); the reload itself still waits for a quiet moment
    window.dispatchEvent(new Event(UPDATE_EVENT));
    console.info('[evsiu] a newer build is on the server; reloading at the next page change');
  };
  const check = async () => {
    if (pending) return;
    try {
      const html = await (await fetch('/', { cache: 'no-store', credentials: 'same-origin' })).text();
      const live = html.match(ENTRY_RE)?.[0];
      if (live && live !== mine) return flag();
    } catch {
      /* offline: try later */
    }
    // the same question asked of the server's own version report (build.json): a rebuilt bundle that kept its entry name still counts
    const b = await fetchServerBuild();
    if (buildDiffers(loadedBuild, b?.web)) flag();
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
