import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CinemaSource, Profile, Settings } from '../../../shared/types';
import { LiveSource } from '../data/live/LiveSource';
import { API, type ConfigResponse } from '../../../shared/api';
import { invalidateTitles } from '../data/prefetch';
import { savedServer } from './ServerSetup';
import { setArtTheme } from '../art/procedural';

const systemTheme = (): 'day' | 'night' => (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'day' : 'night');

// MockSource + the demo catalogue (≈ 15 % of the entry chunk) load only when the BFF says mock or there is no BFF:
// a live install never downloads them.
const mockSource = (): Promise<CinemaSource> => import('../data/mock/MockSource').then((m) => new m.MockSource());

export async function createSource(): Promise<CinemaSource | null> {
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
  if (want === 'live') return new LiveSource();
  // auto: ask the BFF which mode it runs in; no BFF (static hosting, file://) → mock
  if (typeof location !== 'undefined' && location.protocol === 'file:') return mockSource();
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    const res = await fetch(`${import.meta.env.BASE_URL}${API.config.slice(1)}`, { signal: ctl.signal });
    clearTimeout(t);
    if (res.ok) {
      const cfg = (await res.json()) as ConfigResponse;
      if (cfg.mode === 'live') return new LiveSource(import.meta.env.BASE_URL.replace(/\/$/, ''));
    }
  } catch {
    /* fall through to mock */
  }
  return mockSource();
}

interface Toast {
  id: number;
  text: string;
  kind?: 'ok' | 'info' | 'err';
}

interface AppCtx {
  source: CinemaSource;
  profile: Profile | null;
  setProfile: (p: Profile | null) => void;
  settings: Settings;
  setSettings: (s: Settings) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  toasts: Toast[];
  /** bump to make pages refetch (e.g. after My List / playback changes) */
  version: number;
  bump: () => void;
  /** the resolved theme (settings.theme with 'system' applied) */
  theme: 'day' | 'night';
}

const Ctx = createContext<AppCtx | null>(null);

export function AppProvider({ source, children }: { source: CinemaSource; children: ReactNode }) {
  const [profile, setProfileState] = useState<Profile | null>(source.currentProfile());
  const [settings, setSettingsState] = useState<Settings>(source.getSettings());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [version, setVersion] = useState(0);
  const tid = useRef(0);

  const setProfile = useCallback(
    (p: Profile | null) => {
      setProfileState(p);
      setSettingsState(source.getSettings());
    },
    [source],
  );
  const setSettings = useCallback(
    (s: Settings) => {
      source.saveSettings(s);
      setSettingsState(s);
    },
    [source],
  );
  const toast = useCallback((text: string, kind?: Toast['kind']) => {
    const id = ++tid.current;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
  }, []);
  const bump = useCallback(() => {
    invalidateTitles();
    setVersion((v) => v + 1);
  }, []);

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

  const value = useMemo(() => ({ source, profile, setProfile, settings, setSettings, toast, toasts, version, bump, theme }), [source, profile, setProfile, settings, setSettings, toast, toasts, version, bump, theme]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
}

/** Fetch helper with loading/error state, refetching when deps or app version change. */
export function useData<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: Error | undefined; loading: boolean; reload: () => void } {
  const { version } = useApp();
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => alive && setState({ data, loading: false }),
      (error: Error) => alive && setState({ error, loading: false }),
    );
    return () => {
      alive = false;
    };
  }, [...deps, version, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}
