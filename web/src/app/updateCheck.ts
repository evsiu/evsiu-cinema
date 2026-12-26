// Seamless updates for a long-lived SPA tab or TV app: when the server ships a new build (a different hashed entry
// script in index.html), reload at the next quiet moment — a route change while nothing is playing — instead of
// running stale code until someone thinks to refresh. Packaged/file:// shells (Tizen, webOS) are left alone.
import { whenServerAnswers } from './reach';
import type { BuildReport, ConfigResponse } from '../../../shared/api';
declare const __BUILD_TIME__: string | undefined; // injected by vite (web/vite.config.ts); not defined under vitest
declare const __BUILD_SHA__: string | undefined;
declare const __APP_VERSION__: string | undefined;
declare const __SHELL_CACHE__: string | undefined;
/** the service worker's cache for this build's shell (web/vite.config.ts names it; sw.js gets the same name at build time) */
export const SHELL_CACHE = typeof __SHELL_CACHE__ === 'string' ? __SHELL_CACHE__ : 'evsiu-shell-dev';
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

const STARTUP_KEY = 'evsiu.cinema.startupReloadFor';
/**
 * Start-up self-check: this page opened on an older shell than the server runs (a cached shell from the service worker or
 * a WebView restored from memory: the "old design on Fire TV" report). Reload into the live build at once, once per served
 * build, unless something is already playing. Returns whether a reload was started.
 */
export function startupReload(served: { sha: string; time: string }, busy: boolean, store: Pick<Storage, 'getItem' | 'setItem'> | null, reload: () => void): boolean {
  if (busy || !store) return false;
  const id = `${served.sha}@${served.time}`;
  try {
    if (store.getItem(STARTUP_KEY) === id) return false; // already tried for this build: never loop
    store.setItem(STARTUP_KEY, id);
  } catch {
    return false;
  }
  console.info(`[evsiu] start-up: this shell is ${loadedBuild.sha}, the server runs ${served.sha}; reloading into it`);
  reload();
  return true;
}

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
  let startup = true;
  // a press or a click since this page opened: from then on a reload may only happen where it cannot swallow one (see below)
  let acted = false;
  const act = () => void (acted = true);
  window.addEventListener('pointerdown', act, { capture: true, once: true });
  window.addEventListener('keydown', act, { capture: true, once: true });
  const check = async () => {
    if (pending) return;
    const first = startup;
    startup = false;
    let liveEntry: string | undefined;
    try {
      const html = await (await fetch('/', { cache: 'no-store', credentials: 'same-origin' })).text();
      liveEntry = html.match(ENTRY_RE)?.[0];
    } catch {
      /* offline: try later */
    }
    // the same question asked of the server's own version report (build.json): a rebuilt bundle that kept its entry name still counts
    const b = await fetchServerBuild();
    const differs = (!!liveEntry && liveEntry !== mine) || buildDiffers(loadedBuild, b?.web);
    if (!differs) return;
    let store: Storage | null = null;
    try {
      store = sessionStorage;
    } catch {
      /* storage blocked */
    }
    // the start-up reload only while nobody has touched the page yet: a reload a moment after a click throws that click away
    if (first && !acted && startupReload(b?.web ?? { sha: liveEntry ?? '?', time: '' }, opts.isBusy?.() ?? false, store, () => location.reload())) return;
    flag();
  };
  const maybeReload = () => {
    if (pending && !(opts.isBusy?.() ?? false)) location.reload();
  };
  setInterval(() => void check(), opts.everyMs ?? 10 * 60_000);
  // Coming back to the tab is NOT a quiet moment: the person came back to press something, and a reload right then threw that press
  // away (9 Dec, desktop: back to the tab, a click on a Live channel, and the page reloaded under it). Coming back only asks the server;
  // the reload waits for a page change (the press has already picked where to go, and the reload lands there) or for the tab to be hidden.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
    else maybeReload();
  });
  // route changes (pushState/popstate) are quiet moments: the reload opens the URL the press asked for
  window.addEventListener('popstate', maybeReload);
  const push = history.pushState.bind(history);
  history.pushState = (...args: Parameters<History['pushState']>) => {
    push(...args);
    queueMicrotask(maybeReload);
  };
  void check();
}

/**
 * The page is on its way out (another address, a refresh). Safari and Firefox cancel the scripts still loading then, which looks just
 * like a missing chunk: a reload at that moment took the person back to the page they were leaving. The mark ends by itself, because
 * a link that turns out to be a download leaves the page where it is.
 */
let leavingUntil = 0;
const LEAVING_MS = 10_000;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => void (leavingUntil = Date.now() + LEAVING_MS));
  // back from the browser's page cache only: a page that finishes loading fires this too, also when it is already on its way out
  window.addEventListener('pageshow', (e) => { if (e.persisted) leavingUntil = 0; });
}

/**
 * A code-split chunk failed to load: almost always a page opened before an update asking for a chunk the new build no
 * longer has. Reload the same URL once (into the new build) instead of leaving the route broken; a second failure
 * within a minute is a real network problem and is left to the page's error state.
 */
export function recoverFromStaleChunk(): boolean {
  if (Date.now() < leavingUntil) return false;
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
  const playing = () => !!document.querySelector('[data-testid="video-player"]');
  if (playing()) return false;
  // a reload while the server is down or hangs ends on the browser's own error page, which never comes back by itself: wait for the server
  void whenServerAnswers().then(() => {
    if (playing()) return;
    try {
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      /* storage blocked: the mark above stands */
    }
    console.info('[evsiu] a script did not load; reloading');
    location.reload();
  });
  return true;
}

if (typeof window !== 'undefined') window.addEventListener('vite:preloadError', (e) => {
  if (recoverFromStaleChunk()) e.preventDefault();
});
