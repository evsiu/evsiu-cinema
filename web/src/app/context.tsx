import { refreshMyList } from '../data/myList';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CinemaSource, Profile, Settings } from '../../../shared/types';
import { LiveSource } from '../data/live/LiveSource';
import { API } from '../../../shared/api';
import { resolveMode, type BootWaiting } from './boot';
import { invalidateTitles } from '../data/prefetch';
import { isPartial, loadPage, PARTIAL_REFETCH_MS, peekPage, sameData, setPageScope } from '../data/pages';
import { savedServer } from './savedServer';
import { setArtTheme } from '../art/procedural';
import { normalizeHoldMs } from '../../../shared/hold';
import { setHoldMs } from '../nav/holdKeys';
import { load, save } from '../data/store';
import { pageVolumeControl } from '../components/previewGain';
import { isTvLayout } from './layout';
import { previewSwitchesKey, previewVolumeKey, splitPreviewSwitches, splitPreviewVolume, withOwnPreviewSwitches, withOwnPreviewVolume } from '../../../shared/previewVolume';

/** the profile's settings with this device's own preview level and, on a TV, its own preview switches (shared/previewVolume.ts) */
const forDevice = (s: Settings, profileId?: string): Settings =>
  withOwnPreviewSwitches(withOwnPreviewVolume(s, load(previewVolumeKey(profileId), null), pageVolumeControl()), load(previewSwitchesKey(profileId), null), isTvLayout());

const systemTheme = (): 'day' | 'night' => (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'day' : 'night');

// MockSource + the demo catalogue (≈ 15 % of the entry chunk) load only when the BFF says mock or there is no BFF:
// a live install never downloads them.
const mockSource = (): Promise<CinemaSource> => import('../data/mock/MockSource').then((m) => new m.MockSource());

export async function createSource(opts: { onWaiting?: (w: BootWaiting) => void } = {}): Promise<CinemaSource | null> {
  const want = import.meta.env.VITE_SOURCE ?? 'auto';
  if (want === 'mock') return mockSource();
  // packaged TV app: the server address is chosen on first run (home-network address, never the tunnel)
  if (import.meta.env.VITE_SERVER_SETUP === '1') {
    const saved = savedServer();
    return saved ? new LiveSource(saved) : null;
  }
  // other packaged clients talk to the BFF by absolute URL
  const apiBase = import.meta.env.VITE_API_BASE?.replace(/\/$/, '');
  if (apiBase) return new LiveSource(apiBase);
  // no BFF can exist behind file:// (the Tizen package sets VITE_SERVER_SETUP above)
  if (want === 'auto' && typeof location !== 'undefined' && location.protocol === 'file:') return mockSource();
  // same-origin BFF: ask it which mode it runs in, retrying with back-off while it is slow / restarting / failing.
  // 'live' builds (Docker) never fall back to the demo; 'auto' picks mock only when there is no BFF at all (app/boot.ts).
  const mode = await resolveMode(`${import.meta.env.BASE_URL}${API.config.slice(1)}`, want === 'live' ? 'live' : 'auto', { onWaiting: opts.onWaiting });
  return mode === 'live' ? new LiveSource(import.meta.env.BASE_URL.replace(/\/$/, '')) : mockSource();
}

interface Toast {
  id: number;
  text: string;
  kind?: 'ok' | 'info' | 'err';
  /** a button on the toast (a pointer or touch press; a TV remote has the automatic reload instead) */
  action?: { label: string; run: () => void; /** how long it stays (default 15 s) */ ms?: number };
}

interface AppCtx {
  source: CinemaSource;
  profile: Profile | null;
  setProfile: (p: Profile | null) => void;
  settings: Settings;
  setSettings: (s: Settings) => void;
  toast: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void;
  /** make pages refetch (e.g. after My List / playback changes); what refetches reads useVersion() */
  bump: () => void;
  /** the resolved theme (settings.theme with 'system' applied) */
  theme: 'day' | 'night';
}

const Ctx = createContext<AppCtx | null>(null);
// What changes often has a context of its own. In one value with the rest, every message drew every card on the page again, once when it came and once
// more when it went (31 Dec 2026: 40-57 ms of a Fire TV's time for each on Home, the second one in the middle of whatever the person did next)
const ToastsCtx = createContext<Toast[]>([]);
const VersionCtx = createContext(0);
/** the messages on screen: for the one component that draws them */
export const useToasts = (): Toast[] => useContext(ToastsCtx);
/** counts up with every bump(): for what has to be read again then (useData does so by itself) */
export const useVersion = (): number => useContext(VersionCtx);

export function AppProvider({ source, children }: { source: CinemaSource; children: ReactNode }) {
  const [profile, setProfileState] = useState<Profile | null>(source.currentProfile());
  const [settings, setSettingsState] = useState<Settings>(() => forDevice(source.getSettings(), source.currentProfile()?.id));
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [version, setVersion] = useState(0);
  const tid = useRef(0);

  const setProfile = useCallback(
    (p: Profile | null) => {
      setProfileState(p);
      setSettingsState(forDevice(source.getSettings(), p?.id));
    },
    [source],
  );
  // round 10: the person gave up re-signing in after a "session ended" (Switch profile): back to Who's watching
  useEffect(() => {
    const s = source as CinemaSource & { onSignedOut?: (() => void) | null };
    if (!('onSignedOut' in s)) return;
    s.onSignedOut = () => setProfile(null);
    return () => void (s.onSignedOut = null);
  }, [source, setProfile]);
  // round 11: the profile's picture / name changed on another device (polled with notifications): show it here too
  useEffect(() => {
    const s = source as CinemaSource & { onProfileChanged?: ((p: Profile) => void) | null };
    if (!('onProfileChanged' in s)) return;
    s.onProfileChanged = (p) => setProfileState(p);
    return () => void (s.onProfileChanged = null);
  }, [source]);
  useEffect(() => {
    const s = source as CinemaSource & { onSettingsChanged?: ((x: Settings) => void) | null; syncSettings?: () => Promise<void> };
    if (!('onSettingsChanged' in s)) return;
    s.onSettingsChanged = (x) => setSettingsState(forDevice(x, profile?.id));
    void s.syncSettings?.();
    return () => void (s.onSettingsChanged = null);
  }, [source, profile?.id]);
  // the Hold-Select speed is a profile setting (server-side): the detector follows it
  useEffect(() => setHoldMs(normalizeHoldMs(settings.holdMs)), [settings.holdMs]);
  // games asked to be recorded before the guide listed them: tried again now and every 30 minutes
  useEffect(() => {
    if (!profile?.id) return;
    // the code for it loads only when one is waiting (first-load budget)
    const run = () => {
      if (!load<unknown[]>('pending.records', []).length) return;
      void import('./pendingRec').then((m) => m.sweepIntents(source)).then((d) => d.forEach((l) => toast(`Recording ${l}`, 'ok'))).catch(() => undefined);
    };
    const first = setTimeout(run, 5000);
    const iv = setInterval(run, 30 * 60_000);
    return () => { clearTimeout(first); clearInterval(iv); };
  }, [source, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const setSettings = useCallback(
    (s: Settings) => {
      const stored = source.getSettings();
      const shown = forDevice(stored, profile?.id);
      const level = splitPreviewVolume(s, shown, stored);
      if (level.own) save(previewVolumeKey(profile?.id), level.own);
      const key = previewSwitchesKey(profile?.id);
      const switches = splitPreviewSwitches(level.shared, shown, stored, load(key, null), isTvLayout());
      if (switches.own) save(key, switches.own);
      source.saveSettings(switches.shared);
      setSettingsState(s);
    },
    [source, profile?.id],
  );
  const toast = useCallback((text: string, kind?: Toast['kind'], action?: Toast['action']) => {
    const id = ++tid.current;
    const drop = () => setToasts((t) => t.filter((x) => x.id !== id));
    // its button was pressed: the toast has done its job
    // (at most two that wait for a press: taking five titles off a row must not stack five of them)
    setToasts((t) => [...(action ? t.filter((x, _i, a) => !x.action || x === a.filter((y) => y.action).pop()) : t), { id, text, kind, ...(action ? { action: { ...action, run: () => (drop(), action.run()) } } : {}) }]);
    setTimeout(drop, action ? (action.ms ?? 15000) : kind === 'err' ? 6500 : 3200);
  }, []);
  const bump = useCallback(() => {
    invalidateTitles();
    setVersion((v) => v + 1);
  }, []);

  // a play that stopped moved Up Next / Continue Watching: once the BFF has the stop, every page refetches
  useEffect(() => {
    const on = () => bump();
    window.addEventListener('evsiu:playback-stopped', on);
    return () => window.removeEventListener('evsiu:playback-stopped', on);
  }, [bump]);

  // the theme is resolved during render (not in an effect) so placeholder art drawn in this render already uses the
  // day or night palettes; a system light/dark switch re-renders through `sys`
  const [sys, setSys] = useState<'day' | 'night'>(systemTheme);
  const theme: 'day' | 'night' = settings.theme === 'system' ? sys : settings.theme === 'day' ? 'day' : 'night';
  setArtTheme(theme);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'day' ? '#EFE9E0' : '#0E0F14');
  }, [theme]);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const f = () => setSys(systemTheme());
    mq.addEventListener?.('change', f);
    return () => mq.removeEventListener?.('change', f);
  }, []);

  // My List membership (every + / ✓): read for the profile, again whenever pages refresh (a toggle, a playback stop)
  useEffect(() => void refreshMyList(source, profile?.id, version ? 0 : 5000), [source, profile?.id, version]);
  // the page cache is per profile; a bump marks every entry stale (refetched in the background on the next visit)
  setPageScope(profile?.id, version);
  const value = useMemo(() => ({ source, profile, setProfile, settings, setSettings, toast, bump, theme }), [source, profile, setProfile, settings, setSettings, toast, bump, theme]);
  return (
    <Ctx.Provider value={value}>
      <VersionCtx.Provider value={version}>
        <ToastsCtx.Provider value={toasts}>{children}</ToastsCtx.Provider>
      </VersionCtx.Provider>
    </Ctx.Provider>
  );
}

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
}

/**
 * Fetch helper with loading/error state, refetching when deps or app version change.
 * With a `cacheKey` (round 9) the page shares the page-data cache (data/pages.ts): a page seen within the last minute
 * renders at once without a request, an older one renders at once and refreshes in the background, and changing the
 * key never shows the previous key's data (Movies → TV Shows used to flash the movie rows under the TV Shows route).
 * `onError`: what to show when the read failed and there is nothing from before. Give it here, never in a `.catch` inside `fn`: that
 * answer went into the shared cache, over the last good one, and other pages then said there was nothing.
 */
/** how long an open page waits before it quietly asks again */
const REVALIDATE_MS = 10 * 60_000;

export function useData<T>(fn: () => Promise<T>, deps: unknown[], cacheKey?: string, onError?: T): { data: T | undefined; error: Error | undefined; loading: boolean; reload: () => void } {
  const version = useVersion();
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean; key?: string }>(() => {
    const hit = cacheKey ? peekPage<T>(cacheKey) : undefined;
    return hit ? { data: hit.data, loading: !hit.fresh, key: cacheKey } : { loading: true, key: cacheKey };
  });
  const [n, setN] = useState(0);
  const forced = useRef(0);
  useEffect(() => {
    let alive = true;
    const force = forced.current !== n;
    forced.current = n;
    if (cacheKey) {
      const hit = peekPage<T>(cacheKey);
      if (hit?.fresh && !force) {
        setState((s) => (s.key === cacheKey && s.data === hit.data && !s.loading ? s : { data: hit.data, loading: false, key: cacheKey }));
        return;
      }
      // stale or missing: show what we have for THIS key (never the previous key's data), refresh quietly
      setState((s) => (s.key === cacheKey && s.data !== undefined ? { ...s, loading: true } : { data: hit?.data, loading: true, key: cacheKey }));
      let again: ReturnType<typeof setTimeout> | undefined;
      let tries = 0;
      const got = (data: T) => {
        if (!alive) return;
        setState((s) => (s.key === cacheKey && sameData(s.data, data) ? (s.loading ? { ...s, loading: false } : s) : { data, loading: false, key: cacheKey }));
        // a partial page (BFF time budget): fetch it again shortly; only what changed re-renders
        if (isPartial(data) && tries++ < 3) again = setTimeout(() => void loadPage(cacheKey, fn).then(got, () => {}), PARTIAL_REFETCH_MS);
      };
      loadPage(cacheKey, fn).then(got, (error: Error) => alive && setState((s) => (s.key === cacheKey && s.data !== undefined ? { ...s, loading: false } : { error, loading: false, key: cacheKey })));
      return () => {
        alive = false;
        clearTimeout(again);
      };
    }
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => alive && setState({ data, loading: false }),
      (error: Error) => alive && setState({ error, loading: false }),
    );
    return () => {
      alive = false;
    };
  }, [...deps, cacheKey, version, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => setN((x) => x + 1), []);
  // a page left open (the TV on Home all evening) keeps up like a streaming service: it re-checks every
  // REVALIDATE_MS while visible and as soon as the screen comes back after that long (quiet: only what changed re-renders)
  useEffect(() => {
    if (!cacheKey) return;
    let last = Date.now();
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (Date.now() - last < REVALIDATE_MS) return;
      last = Date.now();
      setN((x) => x + 1);
    };
    const id = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [cacheKey]);
  // first render after a key change: the new key's cached data (or nothing), not the old key's
  if (cacheKey && state.key !== cacheKey) {
    const hit = peekPage<T>(cacheKey);
    return { data: hit?.data, error: undefined, loading: !hit?.fresh, reload };
  }
  return { data: state.data === undefined && state.error ? onError : state.data, error: state.error, loading: state.loading, reload };
}
