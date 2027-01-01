import { perfSnapshot, startPerfMetrics } from './app/perfmetrics';
import '@fontsource/jost/latin-300.css';
import '@fontsource/jost/latin-400.css';
import '@fontsource/jost/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/segmented.css'; // segmented controls + rail chips: every page, not only the ones that load sports.css
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, prefetchChunks } from './App';
import { warmTypeahead } from './data/typeahead';
import { linkSampler } from './data/link';
import { afterLead } from './art/lead';
import { AppProvider, createSource } from './app/context';
import { Reconnecting } from './app/Reconnecting';
import { wakeDrawing } from './app/wake';
import type { BootWaiting } from './app/boot';
import { LiveSource } from './data/live/LiveSource';
import type { CinemaSource } from '../../shared/types';
import { initSpatialNav } from './nav/spatial';
import { initHold } from './nav/holdKeys';
import { startUpdateCheck } from './app/updateCheck';
import { startDiagnostics } from './app/diag';
import { detectCaps } from './quality/detect';
import { applyGlassMode } from './app/glass';
import { registerCssProps } from './app/cssProps';
import { applyFast } from './app/fast';
import { applyFx, loadFxPref } from './app/fx';
import { startMotionRest } from './app/motionRest';
import { applyLayout, glassOverride } from './app/layout';
import { maybeStartFlexGapFallback } from './app/flexGapDetect';
import './styles/apple.css';
import './styles/round8.css';
import './styles/round9.css';
import './styles/round10.css';
import './styles/unreleased.css';
import './styles/avatars.css';
import './styles/brands.css';
import './styles/liquid.css';
import './styles/glass.css';
import './styles/responsive.css';
import './styles/tv.css';
import './styles/prepare.css';
import './styles/downloads.css';
import './styles/title-menu.css';
import './styles/player-glass.css';
import './styles/play-dock.css';
import './styles/phone-touch.css';
import './styles/fx.css';
import './styles/resume-ring.css';
import './styles/layout-floors.css';
import './styles/subtile.css';
import './styles/studio.css';
import './styles/sports-studio.css';
import './styles/sports-studio-league.css';
import './styles/sports-studio-pages.css';
import './styles/look-glass.css';
import './styles/manage.css';
import './styles/appletv.css';
import './styles/seasonal-tiles.css';
import './styles/art-fit.css'; // focal points + letterboxing of art that does not fit its slot
import './styles/tv-perf.css';
import './styles/zl-black-glass.css'; // black pages, one glass material, metal Play ring, tidy Info, no hero seam
import './styles/hue.css'; // hints of colour: content hue as light over the unchanged Liquid Glass (fx/titleHue.ts)
import './styles/glass-lit.css'; // the highlight (tab, sub-tab, button you are on) is lit glass on every device
import './styles/glass-baked.css'; // the Zidoo's 4K menus: the same glass, drawn once instead of every frame
import './styles/top-bar.css'; // the top bar, the phone bar and Back: one frosted glass on every device
import './styles/tv-scale.css'; // TVs: how many pictures fit in a row, and the size of the big name and its buttons
import './glass/boot'; // Liquid Glass: per-element lens + rim (Chromium), frost + rim elsewhere; inert on glass-lite

startDiagnostics();
import('./nav/railWatch').then((m) => m.installRailWatch()).catch(() => undefined);
registerCssProps();
initSpatialNav();
initHold();
applyLayout();
maybeStartFlexGapFallback(); // Chromium < 84 (Zidoo WebView 83): flex gap as margins
applyFast();
applyFx(loadFxPref());
startMotionRest();

// Samsung Tizen: media/colour keys are only delivered to the app after registration (Back/arrows/Enter are always on).
type TizenInput = { tvinputdevice?: { registerKey: (k: string) => void } };
const tizen = (window as unknown as { tizen?: TizenInput }).tizen;
if (tizen?.tvinputdevice) {
  for (const k of ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaFastForward', 'MediaRewind', 'ColorF0Red', 'Info', 'ChannelUp', 'ChannelDown', 'MediaRecord']) {
    try {
      tizen.tvinputdevice.registerKey(k);
    } catch {
      /* key not supported on this model */
    }
  }
}

function start(source: CinemaSource) {
  applyGlassMode(glassOverride() ?? source.getSettings().glass);
  (window as unknown as { __evsiu: unknown }).__evsiu = { mode: source.mode, build: __BUILD_TIME__, perf: perfSnapshot, queue: () => (source as unknown as { pendingPrepares?: () => string[] }).pendingPrepares?.() ?? [] };
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppProvider source={source}>
        <App />
      </AppProvider>
    </StrictMode>,
  );
  wakeDrawing();
  // positions the device held (offline, app killed) go to the server now, when the network returns and when the app comes to the front
  const flush = () => { void (source as unknown as { flushPositions?: () => Promise<void> }).flushPositions?.().catch(() => undefined); };
  setTimeout(flush, 2500);
  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
  // downloads that stopped half-way carry on, ended ones are deleted (only on a device that has saved something)
  setTimeout(() => {
    try {
      if (localStorage.getItem('evsiu.dl') === '1' && import.meta.env.VITE_DEMO !== '1') void import('./downloads/keeper').then((m) => m.keepDownloads(source)).catch(() => undefined);
    } catch {
      /* storage blocked */
    }
  }, 4000);
  // a new server build reloads at the next route change (never mid-playback)
  startUpdateCheck({ isBusy: () => location.pathname.startsWith('/play') || location.hash.startsWith('#/play') });
  // the app times itself on every device (plays, skips, pages, buttons): own chunk, after the page
  setTimeout(() => void import('./app/feel').then((m) => m.startFeel(source instanceof LiveSource ? (b) => source.sendFeel(b) : null)).catch(() => undefined), 1500);
  // passive client-link sampling from real traffic starts right away (no speed test on app start)
  linkSampler.start();
  // after the home page settles: prefetch the code-split chunks and build the typeahead index
  const idle = (fn: () => void) => ((window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 0)))(fn, { timeout: 4000 });
  setTimeout(() => afterLead(() => idle(() => {
    prefetchChunks();
    idle(() => void warmTypeahead(source));
  })), 2500);
  // the banner's pictures from public/boot-hints.js: the page has its own by now
  setTimeout(() => delete (window as { __evsiuArt?: unknown }).__evsiuArt, 15_000);
}

// while the BFF doesn't answer (slow start, restart, 5xx): "Reconnecting to evsiu…" instead of demo data
let waitRoot: ReturnType<typeof createRoot> | null = null;
let offlineShown = false;
const onWaiting = (w: BootWaiting) => {
  waitRoot ??= createRoot(document.getElementById('root')!);
  const root = waitRoot;
  if (offlineShown) return; // the offline screen stays put (it may be playing); it is replaced when the server answers
  root.render(<Reconnecting w={w} />);
  wakeDrawing();
  // a device with downloads shows them (and plays them) while the server is away
  if (localStorage.getItem('evsiu.sw') === '1')
    void import('./downloads/OfflineApp').then(async (m) => {
      if (waitRoot === root && (await m.hasOfflineDownloads())) (offlineShown = true), root.render(<m.OfflineApp />);
    });
};
const doneWaiting = () => {
  waitRoot?.unmount();
  waitRoot = null;
  offlineShown = false;
};

startPerfMetrics(); // from the first line of the launch: LCP / first picture / CLS / long tasks (Settings > About)
void import('./app/jankProbe').then((m) => m.startJankProbe()).catch(() => undefined); // own chunk, off the first-load path. TV only: key -> frame latency and frame pacing after each D-pad press, summarised to the BFF log (app/jankProbe.ts)
Promise.all([createSource({ onWaiting }), detectCaps().catch(() => null)]).then(([source]) => {
  doneWaiting();
  if (source) return start(source);
  // packaged TV app, first run: ask for the home-network server address
  const root = createRoot(document.getElementById('root')!);
  void import('./app/ServerSetupPage').then(({ ServerSetup }) => root.render(
    <ServerSetup
      suggested={import.meta.env.VITE_API_BASE ?? 'http://'}
      onDone={(base) => {
        // Samsung: from now on the server's own version of the app (tizen/boot.js)
        if (import.meta.env.VITE_TIZEN === '1') return location.reload();
        root.unmount();
        start(new LiveSource(base));
      }}
    />,
  ));
});

// offline downloads: once used, the service worker is registered at every start (it serves /_dl/ files and the app shell)
try {
  if (localStorage.getItem('evsiu.sw') === '1' && import.meta.env.VITE_DEMO !== '1') void import('./downloads').then((m) => m.ensureServiceWorker());
} catch {
  /* storage blocked */
}
