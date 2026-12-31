import { applyPageTitle } from './app/pageTitle';
import { createElement, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { MemoryRouter, Navigate, Route, Routes, unstable_HistoryRouter as HistoryRouter, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { createBrowserHistory, createHashHistory, type History } from '@remix-run/router';
import { flipBack, zoomBackPending } from './nav/flip';
import { fadeCommitted, fadeLocation, setFadePrepare } from './nav/pageFade';
import { useApp, useToasts } from './app/context';
import { TabBar } from './components/TabBar';
import { RouteBack } from './components/RouteBack';
import { isTvLayout } from './app/layout';
import { OfflineLine } from './components/OfflineLine';

import { PageBackdrop } from './components/PageBackdrop';
import { TilePreviewLayer, warmPreviewPlayer } from './components/Preview';
import { sidebar } from './nav/sidebar';
import { Spinner, Toasts } from './components/ui';
import { PageBoundary } from './components/PageBoundary';
import { reauth } from './app/reauth';
import { SubtileHost } from './components/SubtileHost';
import { FocusBeam } from './fx/Libs';
import { doesFocusableExist, getCurrentFocusKey, isBackKey, recoverFocus, replayArrows, runBackStack, setFocus, setRestoring } from './nav/spatial';
import { leaveLinkedVisit } from './native/bridge';
import { backOnHome, canLeaveApp, forgetLeave, leaveApp } from './native/leave';
import { goTab, setHistoryAt } from './nav/tabs';
import { commitRoute, installPositionMemory, positionsLeaving, prepareRoute, resetPositions, routeVisitKey } from './nav/restore';
import { ProfilesPage } from './pages/Profiles';
import { HomePage } from './pages/Home';
import { readyPage, registerChunk, setAheadSource } from './data/pages';
import { navigated } from './art/reveal';
import { recoverFromStaleChunk, UPDATE_EVENT } from './app/updateCheck';

// Code-split everything that isn't on the first-paint path (Home and the profile picker stay in the entry chunk; Movies / TV
// split off to keep the 250 KB first-load budget and are prefetched right after Home settles). Round 9: every split route is a `route()` — once its chunk has loaded (idle prefetch
// after Home settles, or a focus / hover dwell on the card, sidebar item or tab that leads there) it renders in the same
// frame, without a Suspense fallback; and navigations run as transitions (router future flag below), so a route whose
// chunk is still on the way keeps the previous page on screen instead of flashing a spinner.
type Loader = () => Promise<Record<string, unknown>>;
function route<P extends object>(load: Loader, name: string): ComponentType<P> & { preload: () => Promise<unknown> } {
  let mod: ComponentType<P> | undefined;
  let p: Promise<{ default: ComponentType<P> }> | undefined;
  const preload = () =>
    (p ??= load().then((m) => {
      mod = m[name] as ComponentType<P>;
      if (!mod) throw new Error(`route module has no export "${name}"`);
      return { default: mod };
    }, (e) => {
      p = undefined; // a failed fetch (offline) may be retried on the next visit
      // round 10: a chunk of an older build (opened before an update) → reload into the new build, once
      recoverFromStaleChunk();
      throw e;
    }));
  const Lazy = lazy(preload);
  const C = (props: P) => (mod ? createElement(mod, props) : createElement(Lazy as unknown as ComponentType<P>, props));
  return Object.assign(C, { preload });
}
import { PlayDockHost } from './player/PlayDock';
import { VoiceBridge, VoiceRoute } from './voice/VoiceBridge';
// the swarm fx chunk (~5 KB gz) is fetched together with the player so its loaders never wait for it
const loadPlayer = () => {
  void import('./fx/swarmFx');
  return import('./player/Player');
};
const loadSearch = () => import('./pages/Search');
const loadTheme = () => import('./pages/Theme');
const loadSettings = () => import('./pages/Settings');
const loadExtras = () => import('./pages/extras');
const loadTitle = () => import('./pages/Title');
const loadBrowse = () => import('./pages/Browse');
const loadPerson = () => import('./pages/Person');
const loadMisc = () => import('./pages/misc');
const loadService = () => import('./pages/Service');
const loadBrand = () => import('./pages/Brand');
const PlayerPage = route(loadPlayer, 'default');
const SearchPage = route(loadSearch, 'default');
const PartyPage = route(() => import('./pages/PartyPage'), 'PartyPage');
const PartyJoinPage = route(() => import('./pages/PartyJoin'), 'default');
const PartyTvPages = route(() => import('./pages/PartyTv'), 'PartyTvPages');
const ThemePage = route(loadTheme, 'default');
const SettingsPage = route(loadSettings, 'default');
const MultiviewPage = route(loadExtras, 'MultiviewPage');
const RemotePage = route(loadExtras, 'RemotePage');
const CollectionPage = route(loadExtras, 'CollectionPage');
const TitlePage = route(loadTitle, 'TitlePage');
const BrowsePage = route(loadBrowse, 'BrowsePage');
const PersonPage = route(loadPerson, 'PersonPage');
const ServicePageView = route(loadService, 'ServicePageView');
const BrandPageView = route(loadBrand, 'BrandPageView');
const KindPage = route<{ kind: 'movie' | 'show' }>(() => import('./pages/Kind'), 'KindPage');
const GenrePage = route(loadMisc, 'GenrePage');
const loadCollections = () => import('./components/SeasonalHub');
const CollectionsHubPage = route(loadCollections, 'CollectionsHubPage');
const CuratedCollectionPage = route(loadCollections, 'CuratedCollectionPage');
const MyListPage = route(loadMisc, 'MyListPage');
const SportsPage = route(loadMisc, 'SportsPage');
const DownloadsPage = route(() => import('./pages/downloads'), 'DownloadsPage');
const GamePage = route(() => import('./pages/GamePage'), 'GamePage');
const TeamPage = route(() => import('./pages/TeamPage'), 'TeamPage');
const AthletePage = route(() => import('./pages/PlayerPage'), 'PlayerPage');
const F1AnalyticsPage = route(() => import('./pages/F1Page'), 'F1Page');
const LeaguePage = route(() => import('./pages/leaguePage'), 'LeaguePage');
const CricketPage = route(() => import('./pages/CricketPage'), 'CricketPage');
const OlympicsPage = route(() => import('./pages/olympics'), 'OlympicsPage');
const EventPage = route(() => import('./pages/EventPage'), 'EventPage');
// round 5: profiles / invites / settings sections and Live TV are their own chunks
const loadProfiles5 = () => import('./pages/profiles5');
const loadLive = () => import('./pages/live');
const ProfileEditorPage = route(loadProfiles5, 'ProfileEditorPage');
const ManageProfilesPage = route(loadProfiles5, 'ManageProfilesPage');
const InvitePage = route(loadProfiles5, 'InvitePage');
const ChangePicturePage = route(loadProfiles5, 'ChangePicturePage');
const LivePage = route(loadLive, 'LivePage');
const LiveTabRedirect = route(loadLive, 'LiveTabRedirect');
const SetupPage = route(() => import('./pages/SetupPage'), 'SetupPage');
const SoftwareUpdatePage = route(() => import('./pages/SoftwareUpdatePage'), 'SoftwareUpdatePage');

// focus / hover dwell on a sidebar item or tab (data/pages.ts prefetchPage) also warms the route's chunk
registerChunk('/search', SearchPage.preload);
registerChunk('/movies', KindPage.preload);
registerChunk('/shows', KindPage.preload);
registerChunk('/theme', ThemePage.preload);
registerChunk('/theme/', ThemePage.preload);
registerChunk('/collections', CollectionsHubPage.preload);
registerChunk('/collections/', CuratedCollectionPage.preload);
registerChunk('/sports/league/', LeaguePage.preload);
registerChunk('/sports/team/', TeamPage.preload);
registerChunk('/sports/game/', GamePage.preload);
registerChunk('/sports/player/', AthletePage.preload);
registerChunk('/settings', SettingsPage.preload);
registerChunk('/settings/update', SoftwareUpdatePage.preload);
registerChunk('/live', LivePage.preload);
registerChunk('/mylist', MyListPage.preload);
registerChunk('/sports', SportsPage.preload);
registerChunk('/browse', BrowsePage.preload);
registerChunk('/genre/', GenrePage.preload);
registerChunk('/title/', TitlePage.preload);
registerChunk('/person/', PersonPage.preload);
registerChunk('/service/', ServicePageView.preload);
registerChunk('/brand/', BrandPageView.preload);
registerChunk('/play/', PlayerPage.preload);
registerChunk('/profiles/', ProfileEditorPage.preload);
registerChunk('/multiview', MultiviewPage.preload);

export function prefetchChunks(): void {
  // the screens opened straight from Home's content: Movies / TV, a title, the player, search
  void KindPage.preload().catch(() => {});
  void TitlePage.preload().catch(() => {});
  void PlayerPage.preload().catch(() => {});
  void SearchPage.preload().catch(() => {});
  // the trailer preview player (its own chunk): a banner preview starts 1.8 s after Home shows
  warmPreviewPlayer();
  // My List / Sports (one chunk that brings the sports, live dock and guide code with ~10 stylesheets), Settings, Live TV, Browse, Person
  // and the profile screens load on the 140 ms focus / hover dwell of their tab or link (data/pages.ts prefetchPage), not at every launch
}

// remembers where each page was left and restores it on Back / a tab return (nav/restore.ts); before the router makes its first navigation
installPositionMemory({ exists: doesFocusableExist, focus: (k) => setFocus(k), current: getCurrentFocusKey, setRestoring, replay: replayArrows });

/** A list page that can lead to another of its own kind (a tile inside a tile, a related collection): each address is a page of its own. The router
 *  keeps one component for all of them, so the next page took over the last one's filter, and Back put neither its choices nor its list back. */
function Own({ page: Page }: { page: ComponentType }) {
  return <Page key={useLocation().pathname} />;
}

const TOP_LEVEL = ['/', '/movies', '/shows', '/sports', '/live', '/mylist', '/downloads', '/search'];

function useHashRouter(): boolean {
  return import.meta.env.VITE_DEMO === '1' || import.meta.env.VITE_ROUTER === 'hash' || (typeof location !== 'undefined' && location.protocol === 'file:');
}

/** the admin screens a scoped admin elevation (Who's watching → Manage / Add profile) is good for */
const ADMIN_SCOPE_RE = /^\/profiles\/(new|edit\/|manage)/;

/** (on its own: a message draws itself, not the page) */
const ToastLayer = () => <Toasts toasts={useToasts()} />;

function Shell() {
  const { profile, source, toast, settings } = useApp();
  const favoriteTeams = settings.favoriteTeams;
  const loc = useLocation();
  // a newer build is on the server (app/updateCheck.ts): say so, with a way to take it now
  useEffect(() => {
    const on = () => toast('Update available. Reload to get the new version.', 'info', { label: 'Reload', run: () => location.reload() });
    window.addEventListener(UPDATE_EVENT, on);
    return () => window.removeEventListener(UPDATE_EVENT, on);
  }, [toast]);
  const nav = useNavigate();
  // a page switch waits (screen live, new tab marked) for the new page's code and first answer before it cross-fades (nav/pageFade.ts)
  useEffect(() => {
    // not from the profile picker / invite / party screens: a profile is being set in the same moment, and the page cache is still on the
    // previous one until it renders (readyPage fetched Home under the old profile, then Home fetched it again: a 304 the live e2e couldn't read)
    setFadePrepare((to, from) => (/^\/(profiles|invite|party|together)(\/|$)/.test(from) ? null : readyPage(source, to, { favoriteTeams })));
    setAheadSource(source);
    return () => (setFadePrepare(null), setAheadSource(null));
  }, [source, favoriteTeams]);
  // any screen that has drawn two frames means this launch worked (the watchdog only wants launches that hang before painting)
  useEffect(() => {
    const a = requestAnimationFrame(() => requestAnimationFrame(() => { try { localStorage.removeItem('evsiu-boot-pending'); } catch { /* ignore */ } }));
    return () => cancelAnimationFrame(a);
  }, [loc.pathname]);
  // leaving the manage screens ends the scoped admin session; the device's viewer was never replaced
  useEffect(() => {
    if (!ADMIN_SCOPE_RE.test(loc.pathname)) source.endAdmin?.();
  }, [loc.pathname, source]);
  useEffect(applyPageTitle, [loc.pathname]);
  const bare = loc.pathname.startsWith('/play') || loc.pathname.startsWith('/profiles') || loc.pathname === '/settings/picture' || loc.pathname.startsWith('/multiview') || loc.pathname.startsWith('/invite') || loc.pathname.startsWith('/party') || loc.pathname.startsWith('/together/');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isBackKey(e)) return;
      e.preventDefault();
      // a held Back (key repeat) is one Back: it must not walk the whole history
      if (e.repeat) return;
      const inApp = (window.history.state as { idx?: number } | null)?.idx;
      // a page being opened is in the history at once and on screen a moment later (nav/pageFade.ts): Back in that moment is about that
      // page, and what the old one has open (its menus, its panels) no longer counts
      const at = historyAt() ?? loc;
      const arrived = at.pathname === loc.pathname;
      if (at.pathname === '/' && !sidebar.isOpen()) {
        if (arrived && runBackStack()) return forgetLeave();
        return backOnHome(toast);
      }
      forgetLeave();
      if (arrived && runBackStack()) return;
      if (sidebar.isOpen()) return sidebar.close();
      // the picker opened from inside the app is a page like any other; at the start there is nothing before it, so Back leaves
      if (at.pathname === '/profiles') return void (profile && typeof inApp === 'number' && inApp > 0 ? nav(-1) : leaveApp());
      // opened from evsiu Home and nothing of this app behind it: back there
      if (leaveLinkedVisit()) return;
      if (at.pathname.startsWith('/profiles/') || at.pathname.startsWith('/invite')) {
        if (window.history.length > 1) nav(-1);
        else nav('/profiles');
        return;
      }
      // top-level pages: Back goes to Home; deeper pages go back
      // a service / brand page is a top-level destination only when it was opened from the shelf of tiles on Home / a tab; reached from a title or a
      // search it is a page like any other and Back returns to where it came from (it used to jump to Home from there)
      const brandPage = at.pathname.startsWith('/service/') || at.pathname.startsWith('/brand/');
      if (brandPage && typeof inApp === 'number' && inApp > 0) return nav(-1);
      const top = TOP_LEVEL.includes(at.pathname) || brandPage;
      const phone = typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches;
      if (top) {
        // TV: the top bar is the navigation; Back on a top-level page returns to Home. The TV app on a phone too: it has no other way back
        if ((!phone && document.documentElement.classList.contains('layout-tv')) || canLeaveApp()) goTab(nav, at, '/', true);
        return;
      }
      // nothing of this app behind this page (it was opened from a link, or replaced the page that was): Home, never out
      // of the app (history.length counts the pages before the app too)
      if (typeof inApp === 'number' ? inApp > 0 : window.history.length > 1) nav(-1);
      else nav('/');
    };
    window.addEventListener('keydown', onKey);
    // the TV app asks this before it applies its own way out (MainActivity.onBack): from here on Back is this page's business alone
    (window as unknown as { __evsiuBackRule?: number }).__evsiuBackRule = 1;
    return () => window.removeEventListener('keydown', onKey);
  }, [loc, nav, profile, toast]);

  // Back from a title page: the poster zooms back into its card (nav/flip.ts)
  const navType = useNavigationType();
  // what this visit restores (render phase, before its components render) and, once on screen, the restore itself (nav/restore.ts)
  prepareRoute(loc.key, loc.pathname, navType, !!(loc.state as { liveTab?: string } | null)?.liveTab);
  const visitKey = routeVisitKey();
  const restoring = useRef(false);
  useLayoutEffect(() => {
    restoring.current = commitRoute(loc.key);
    navigated(loc.pathname); // a new page may hold its reveal for its pictures (art/reveal.ts)
    fadeCommitted(loc.pathname); // a cross-fade waiting for this page captures it once its pictures are in (nav/pageFade.ts)
  }, [loc.key]);
  // a history entry written without the router's key (an outside pushState: a shell, an extension, a probe) keeps key "default": the
  // fade waiting for it must still see the new page commit, or the screen stays frozen for the whole WAIT_MS (measured 440 ms per title open)
  useLayoutEffect(() => fadeCommitted(loc.pathname), [loc.pathname]);
  // another profile sees its own pages: nothing of the previous one's positions is restored
  const profileId = profile?.id;
  const lastProfile = useRef(profileId);
  useEffect(() => {
    if (lastProfile.current && profileId && lastProfile.current !== profileId) resetPositions();
    if (profileId) lastProfile.current = profileId;
  }, [profileId]);
  const prevPath = useRef(loc.pathname);
  const returning = useRef(false);
  useEffect(() => {
    returning.current = navType === 'POP' && prevPath.current.startsWith('/title/') && !loc.pathname.startsWith('/title/') && flipBack();
    prevPath.current = loc.pathname;
  }, [loc.pathname, navType]);

  // a page that put no focus anywhere (an empty state, a page without its own initial focus): with a remote in use the ring goes to its first control
  // after a moment, so the first press moves something and OK does something (the safety net under every page's useInitialFocus)
  useEffect(() => {
    if (loc.pathname.startsWith('/play')) return;
    const lost = () => {
      const cur = getCurrentFocusKey();
      return document.documentElement.classList.contains('kbd') && !(cur && doesFocusableExist(cur) && document.querySelector(`[data-fk="${CSS.escape(cur)}"]`));
    };
    // (looked at twice: a sheet closing at that very moment is about to give the focus back to the control that opened it)
    let t = setTimeout(() => {
      if (lost()) t = setTimeout(() => lost() && recoverFocus(), 200);
    }, 1800);
    return () => clearTimeout(t);
  }, [loc.key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Back restores focus to the card (nav/flip.ts), which scrolls it into view; anything else starts at the top
    if (!loc.pathname.startsWith('/play') && !returning.current && !restoring.current) window.scrollTo(0, 0);
    if (sidebar.isOpen()) sidebar.close(false);
  }, [loc.pathname, visitKey]); // (a tab press back onto the page still on screen is a new visit on the same path: it starts at the top too)

  // test mode (Settings > About, max 1 h): an admin's "open this screen" / "play this title" for this device (app/testMode.ts)
  // (its code loads only while test mode is on, or once Settings turns it on: no launch request otherwise)
  const [testUntil, setTestUntil] = useState<number | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    let stop: (() => void) | undefined;
    let alive = true;
    let loading = false;
    const load = () => {
      if (loading) return;
      loading = true;
      void import('./app/testMode').then((m) => {
        if (!alive) return;
        setTestUntil(m.testModeUntil());
        off = m.onTestMode(setTestUntil);
        stop = m.runTestMode(source, (path) => nav(path));
      }).catch(() => { loading = false; });
    };
    let on = false;
    try { on = Number(localStorage.getItem('evsiu-test-mode')) > Date.now(); } catch { /* ignore */ }
    if (on) load();
    window.addEventListener('evsiu-test-mode', load);
    return () => { alive = false; window.removeEventListener('evsiu-test-mode', load); off?.(); stop?.(); };
  }, [source, nav]);

  if (!profile && !loc.pathname.startsWith('/profiles') && !loc.pathname.startsWith('/invite')) return <Navigate to="/profiles" replace />;
  return (
    <div className={`app${bare ? ' bare' : ''}`}>
      {testUntil && !loc.pathname.startsWith('/play') && (
        <div className="small" data-testid="test-mode-badge" style={{ position: 'fixed', left: 16, bottom: 16, zIndex: 60, padding: '6px 12px', borderRadius: 999, background: 'rgba(20,20,24,0.72)', color: '#fff', pointerEvents: 'none' }}>
          Test mode · ends {new Date(testUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </div>
      )}
      {/* keyboards: the first Tab of a page jumps over the top bar (a TV's remote has no Tab) */}
      {!bare && !isTvLayout() && (
        <a className="skip-link" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById('main')?.focus())}>
          Skip to content
        </a>
      )}
      {!bare && <TabBar />}
      {!bare && <RouteBack />}
      {(!bare || loc.pathname.startsWith('/profiles')) && <OfflineLine serverOnly={bare} />}
      {!bare && <PageBackdrop />}
      {!bare && <TilePreviewLayer />}
      <div className="sidebar-scrim" aria-hidden="true" onClick={() => sidebar.close()} />
      <main className="main" id="main" tabIndex={-1}>
        <PageBoundary route={loc.pathname}>
        <Suspense fallback={<Spinner overlay />}>
          {/* a tab press opens its page fresh: a new mount, even when the same page component was still on screen (nav/tabs.ts) */}
          <Routes key={visitKey}>
            <Route path="/profiles" element={<ProfilesPage />} />
            <Route path="/profiles/new" element={<ProfileEditorPage />} />
            <Route path="/profiles/edit/:id" element={<ProfileEditorPage />} />
            <Route path="/profiles/manage" element={<ManageProfilesPage />} />
            <Route path="/invite" element={<InvitePage />} />
            <Route path="/invite/:code" element={<InvitePage />} />
            <Route path="/party/:ticket" element={<PartyPage />} />
            <Route path="/together/join" element={<PartyJoinPage />} />
            <Route path="/together/:view" element={<PartyTvPages />} />
            <Route path="/" element={<HomePage />} />
            <Route path="/movies" element={<KindPage kind="movie" />} />
            <Route path="/shows" element={<KindPage kind="show" />} />
            <Route path="/sports" element={<SportsPage />} />
            <Route path="/sports/league/:id" element={<LeaguePage />} />
            <Route path="/sports/olympics" element={<OlympicsPage />} />
            <Route path="/sports/cricket" element={<CricketPage />} />
            <Route path="/sports/event/:league/:id" element={<EventPage />} />
            <Route path="/sports/game/:league/:id" element={<GamePage />} />
            <Route path="/sports/team/:league/:id" element={<TeamPage />} />
            <Route path="/sports/player/:league/:id" element={<AthletePage />} />
            <Route path="/sports/f1" element={<F1AnalyticsPage />} />
            <Route path="/live" element={<LivePage />} />
            <Route path="/live/:tab" element={<LiveTabRedirect />} />
            <Route path="/mylist" element={<MyListPage />} />
            <Route path="/downloads" element={<DownloadsPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/theme/:id" element={<Own page={ThemePage} />} />
            <Route path="/voice" element={<VoiceRoute />} />
            <Route path="/browse" element={<BrowsePage />} />
            <Route path="/genre/:id" element={<Own page={GenrePage} />} />
            <Route path="/title/:type/:id" element={<TitlePage />} />
            <Route path="/person/:id" element={<PersonPage />} />
            <Route path="/play/:id" element={null} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/picture" element={<ChangePicturePage />} />
            <Route path="/settings/setup" element={<SetupPage />} />
            <Route path="/settings/update" element={<SoftwareUpdatePage />} />
            <Route path="/settings/:section" element={<SettingsPage />} />
            <Route path="/multiview" element={<MultiviewPage />} />
            <Route path="/remote" element={<RemotePage />} />
            <Route path="/collection/:id" element={<Own page={CollectionPage} />} />
            <Route path="/collections" element={<CollectionsHubPage />} />
            <Route path="/collections/:id" element={<Own page={CuratedCollectionPage} />} />
            <Route path="/service/:id" element={<Own page={ServicePageView} />} />
            <Route path="/brand/:id" element={<Own page={BrandPageView} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        </PageBoundary>
      </main>
      <PlayDockHost />
      <VoiceBridge />
      <ToastLayer />
      <ReauthSlot />
      <SubtileHost />
      <FocusBeam />
    </div>
  );
}

/**
 * Previews (chat file viewers, sandboxed iframes, about:srcdoc, blob:/data: URLs) have an opaque origin where the
 * History API throws and URL building fails. Detect that once and fall back to an in-memory router so the app
 * still works there; real deployments (http/https, the Tizen file:// package) keep URL routing.
 */
function canUseUrlHistory(): boolean {
  if (typeof location === 'undefined' || typeof history === 'undefined') return false;
  const proto = location.protocol;
  if (proto === 'about:' || proto === 'blob:' || proto === 'data:') return false;
  try {
    history.replaceState(history.state, '', location.href);
    new URL(location.href);
    return true;
  } catch {
    return false;
  }
}

// navigations as React transitions: a route still loading its chunk keeps the previous page up (no spinner flash)
const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

/**
 * The router's history, with each location change handed to the page cross-fade first (nav/pageFade.ts): a change that
 * fades is applied inside the transition, anything else at once, exactly as BrowserRouter / HashRouter would.
 */
function fadingHistory(base: History, basename: string | undefined): History {
  const strip = (p: string) => (basename && p.startsWith(basename) ? p.slice(basename.length) || '/' : p);
  let shown = strip(base.location.pathname);
  return {
    get action() {
      return base.action;
    },
    get location() {
      return base.location;
    },
    createHref: (to) => base.createHref(to),
    createURL: (to) => base.createURL(to),
    encodeLocation: (to) => base.encodeLocation(to),
    push: (to, state) => base.push(to, state),
    replace: (to, state) => base.replace(to, state),
    go: (n) => base.go(n),
    listen: (fn) =>
      base.listen((update) => {
        const from = shown;
        shown = strip(update.location.pathname);
        const zoomBack = update.action === 'POP' && from.startsWith('/title/') && zoomBackPending();
        if (fadeLocation(from, shown, () => fn(update), zoomBack, update.location.state)) positionsLeaving();
        else fn(update);
      }),
  };
}

let appHistory: History | null = null;
let appBase: string | undefined;
/** the page the history is on, which is ahead of the one on screen while a switch gets ready; null without URL routing */
function historyAt(): { pathname: string; state: unknown } | null {
  if (!appHistory) return null;
  const { pathname, state } = appHistory.location;
  return { pathname: appBase && pathname.startsWith(appBase) ? pathname.slice(appBase.length) || '/' : pathname, state };
}

export function App() {
  if (!canUseUrlHistory()) {
    return (
      <MemoryRouter initialEntries={['/']} future={ROUTER_FUTURE}>
        <Shell />
      </MemoryRouter>
    );
  }
  const hash = useHashRouter();
  const basename = hash ? undefined : import.meta.env.BASE_URL.replace(/\/$/, '') || undefined;
  appBase = basename;
  appHistory ??= fadingHistory(hash ? createHashHistory({ v5Compat: true }) : createBrowserHistory({ v5Compat: true }), basename);
  setHistoryAt(historyAt);
  return (
    <HistoryRouter history={appHistory} basename={basename} future={ROUTER_FUTURE}>
      <Shell />
    </HistoryRouter>
  );
}

/** the sign-in-again sheet is fetched only when a profile first needs it (reauth replays the open ask to a late subscriber) */
const ReauthSheet = lazy(() => import('./components/ReauthSheet').then((m) => ({ default: m.ReauthSheet })));
function ReauthSlot() {
  const [need, setNeed] = useState(false);
  useEffect(() => (need ? undefined : reauth.subscribe((a) => a && setNeed(true))), [need]);
  return need ? <Suspense fallback={null}><ReauthSheet /></Suspense> : null;
}
