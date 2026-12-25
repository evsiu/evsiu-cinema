import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, type NavigateOptions, type To } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { OfflineGate } from './OfflineGate';
import { isTvLayout } from '../app/layout';
import { AdMemory } from '../../../shared/ad-breaks';
import { playTargetKey } from './playTarget';

/**
 * The player, kept alive outside the route so it can shrink into a floating mini player while you browse.
 * Full screen at /play/:id; when you leave /play with a video running (phone, iPad, browser) it docks to a corner
 * (pause, expand, close) and keeps playing. The player itself is unchanged: it just reads its route from this context.
 */
export interface PlayRoute {
  id: string | undefined;
  qs: URLSearchParams;
  nav: (to: To | number, opts?: NavigateOptions) => void;
  mini: boolean;
  /** the player reports whether there is something worth keeping (a picture on screen) */
  report: (ready: boolean) => void;
  ctl: { current: { toggle: () => void; seekBy: (d: number) => void; pip: () => void } | null };
  /** the ads already shown, kept across the players of one sitting (a zap back to a channel or the next episode does not replay a pre-roll) */
  adMem: AdMemory;
}


const Ctx = createContext<PlayRoute | null>(null);
export const usePlayRoute = (): PlayRoute | null => useContext(Ctx);

const PlayerPage = lazy(() => import('./Player'));

/** this browser lets a page float its video outside the window (Firefox has no such thing: its own button on the video does it) */
export const canFloat = (): boolean =>
  typeof document !== 'undefined' &&
  (!!document.pictureInPictureEnabled || (typeof HTMLVideoElement !== 'undefined' && 'webkitSetPresentationMode' in HTMLVideoElement.prototype));

interface Loc { pathname: string; search: string }
const isPlay = (p: string): boolean => /^\/play\/[^/]+/.test(p);

export function PlayDockHost(): ReactNode {
  const loc = useLocation();
  const realNav = useNavigate();
  const [dock, setDock] = useState<Loc | null>(null);
  const [mini, setMini] = useState(false);
  const ready = useRef(false);
  const ctl = useRef<{ toggle: () => void; seekBy: (d: number) => void; pip: () => void } | null>(null);
  const prev = useRef(loc.pathname);
  const host = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [prog, setProg] = useState(0);
  const [name, setName] = useState('');
  const tv = isTvLayout();

  // in the same step as the page under it, before it is painted: a moment later the new page was already there under a player still at full
  // size, and a second Back in that moment (up to 0.7 s in Safari) went to the player again instead of the page (24 Dec 2026).
  // Only with a player there: a state set here, even an unchanged one, makes React run the page's own effects early, and Back from one
  // title to another then lost its place (the focus went to Play)
  useLayoutEffect(() => {
    const was = isPlay(prev.current);
    prev.current = loc.pathname;
    if (isPlay(loc.pathname)) {
      setDock({ pathname: loc.pathname, search: loc.search });
      setMini(false);
    } else if (was && ready.current && !tv) {
      setMini(true);   // left a video that is on screen: it keeps going in the corner
    } else if (dock && !mini) {
      setDock(null);
    }
  }, [loc.pathname, loc.search]); // eslint-disable-line react-hooks/exhaustive-deps

  // tile previews read this: a docked mini player holds a decoder (web/src/components/previewBudget.ts)
  useEffect(() => {
    document.documentElement.toggleAttribute('data-mini-player', mini);
    return () => document.documentElement.removeAttribute('data-mini-player');
  }, [mini]);
  const miniRef = useRef(mini);
  miniRef.current = mini;
  const dockRef = useRef(dock);
  dockRef.current = dock;
  const adMem = useRef(new AdMemory());
  const close = useCallback(() => { setMini(false); setDock(null); ready.current = false; adMem.current = new AdMemory(); }, []);
  const nav = useCallback((to: To | number, opts?: NavigateOptions) => {
    if (miniRef.current) {
      if (typeof to === 'number') return close();                        // "back" from a docked player means close it
      const t = typeof to === 'string' ? to : `${to.pathname ?? ''}${to.search ?? ''}`;
      if (isPlay(t)) { const [pathname, search = ''] = t.split('?'); return setDock({ pathname, search: search ? `?${search}` : '' }); }   // next episode while docked
      close();
    }
    realNav(to as To, opts);
  }, [realNav, close]);
  const report = useCallback((r: boolean) => { ready.current = r; }, []);

  const route = useMemo<PlayRoute | null>(() => {
    if (!dock) return null;
    const m = /^\/play\/([^/]+)/.exec(dock.pathname);
    return { id: m ? decodeURIComponent(m[1]) : undefined, qs: new URLSearchParams(dock.search), nav, mini, report, ctl, adMem: adMem.current };
  }, [dock, nav, mini, report]);

  // the corner player stops with the app: sign-out / profile switch land on /profiles
  useEffect(() => { if (loc.pathname.startsWith('/profiles') || loc.pathname.startsWith('/invite')) close(); }, [loc.pathname, close]);

  const el = (): HTMLVideoElement | null => host.current?.querySelector('video') ?? null;
  useEffect(() => {
    if (!mini) return;
    const v = el();
    if (!v) return;
    const sync = () => { setPaused(v.paused); const m = navigator.mediaSession?.metadata; setName(m ? [m.title, m.artist && m.artist !== 'evsiu Media' ? m.artist : ''].filter(Boolean).join(' · ') : ''); };
    const tick = () => setProg(v.duration && isFinite(v.duration) ? v.currentTime / v.duration : 0);
    sync(); tick();
    v.addEventListener('play', sync); v.addEventListener('pause', sync); v.addEventListener('timeupdate', tick); v.addEventListener('loadedmetadata', sync);
    return () => { v.removeEventListener('play', sync); v.removeEventListener('pause', sync); v.removeEventListener('timeupdate', tick); v.removeEventListener('loadedmetadata', sync); };
  }, [mini]);

  if (!route || !dock) return null;
  return (
    <div ref={host} className={`play-host${mini ? ' mini' : ''}`} data-testid={mini ? 'mini-player' : undefined}>
      <Ctx.Provider value={route}>
        <Suspense fallback={null}><OfflineGate key={playTargetKey(dock.pathname, dock.search)}><PlayerPage key={playTargetKey(dock.pathname, dock.search)} /></OfflineGate></Suspense>
      </Ctx.Provider>
      {mini && (
        <div className="pd-ui">
          <button className="pd-hit" aria-label="Expand player" onClick={() => realNav(`${dock.pathname}${dock.search}`)} />
          {name && <div className="pd-name" data-testid="mini-title">{name}</div>}
          <div className="pd-bar glass glass-dark">
            <button className="pd-btn pd-side" aria-label="Expand" data-testid="mini-expand" onClick={() => realNav(`${dock.pathname}${dock.search}`)}>
              <Icon name="chevronUp" size={18} />
            </button>
            <div className="pd-mid">
              <button className="pd-btn" aria-label="Back 10 seconds" data-testid="mini-back" onClick={() => ctl.current?.seekBy(-10)}><Icon name="back10" size={20} /></button>
              <button className="pd-btn pd-main" aria-label={paused ? 'Play' : 'Pause'} data-testid="mini-playpause" onClick={() => ctl.current?.toggle()}>
                <Icon name={paused ? 'play' : 'pause'} size={22} />
              </button>
              <button className="pd-btn" aria-label="Forward 10 seconds" data-testid="mini-fwd" onClick={() => ctl.current?.seekBy(10)}><Icon name="fwd10" size={20} /></button>
            </div>
            <div className="pd-side pd-end">
              {canFloat() && <button className="pd-btn" aria-label="Float outside the window" data-testid="mini-pip" onClick={() => ctl.current?.pip()}><Icon name="pip" size={18} /></button>}
              <button className="pd-btn" aria-label="Close player" data-testid="mini-close" onClick={close}><Icon name="close" size={18} /></button>
            </div>
          </div>
          <div className="pd-prog"><i style={{ width: `${Math.round(prog * 1000) / 10}%` }} /></div>
        </div>
      )}
    </div>
  );
}
