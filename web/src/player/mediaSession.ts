// Registers the player with the operating system as a media player: the lock screen / control centre show what is playing and
// answer play, pause and ±10 s, and (the iPad problem) the screen is kept awake while a picture is moving. Safari and
// installed web apps dim and lock the screen after the idle timeout unless a Screen Wake Lock is held or the page counts as
// "playing media"; the wake lock is re-acquired after every tab switch, because the browser releases it when the page hides.
import { useEffect, useRef } from 'react';
import { sizedUrl } from '../components/art';

interface WakeLockSentinelLike { release(): Promise<void>; addEventListener(t: 'release', cb: () => void): void }
type WakeNav = Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };

export interface MediaSessionInfo { title: string; subtitle?: string; artwork?: string; live?: boolean }
export interface MediaSessionControls { play(): void; pause(): void; seekBy(sec: number): void; prev?(): void; next?(): void; pip?(): void }

/** hold a screen wake lock while `on`; returns nothing, cleans up by itself. Silent where the API is missing. */
export function useWakeLock(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const nav = navigator as WakeNav;
    if (!nav.wakeLock) return;
    let lock: WakeLockSentinelLike | null = null;
    let dead = false;
    const take = async () => {
      if (dead || lock || document.visibilityState !== 'visible') return;
      try {
        const l = await nav.wakeLock!.request('screen');
        if (dead) { void l.release().catch(() => undefined); return; }
        lock = l;
        l.addEventListener('release', () => { if (lock === l) lock = null; });
      } catch { /* denied (battery saver, no user activation yet): tried again on the next event */ }
    };
    const onVis = () => void take();
    void take();
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('pointerdown', onVis, { passive: true });
    return () => {
      dead = true;
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('pointerdown', onVis);
      void lock?.release().catch(() => undefined);
      lock = null;
    };
  }, [on]);
}

export function useMediaSession(info: MediaSessionInfo, playing: boolean, controls: MediaSessionControls): void {
  const ctl = useRef(controls);
  ctl.current = controls;
  useWakeLock(playing);
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms || typeof MediaMetadata === 'undefined') return;
    try {
      ms.metadata = new MediaMetadata({
        title: info.title,
        artist: info.subtitle ?? (info.live ? 'Live TV' : 'evsiu Media'),
        album: 'evsiu Media',
        // a copy of 1280 px, never the original: a browser fetches it (Chrome twice) just as the film's first pieces need the line
        artwork: info.artwork ? [{ src: sizedUrl(info.artwork, 1280), sizes: '1280x720' }] : [],
      });
    } catch { /* an unsupported artwork type must not break playback */ }
  }, [info.title, info.subtitle, info.artwork, info.live]);
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (ms) ms.playbackState = playing ? 'playing' : 'paused';
  }, [playing]);
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms) return;
    const set = (a: MediaSessionAction, h: MediaSessionActionHandler | null) => { try { ms.setActionHandler(a, h); } catch { /* action not supported here */ } };
    set('play', () => ctl.current.play());
    set('pause', () => ctl.current.pause());
    if (!info.live) {
      set('seekbackward', (d) => ctl.current.seekBy(-(d.seekOffset ?? 10)));
      set('seekforward', (d) => ctl.current.seekBy(d.seekOffset ?? 10));
    }
    set('previoustrack', ctl.current.prev ? () => ctl.current.prev?.() : null);
    set('nexttrack', ctl.current.next ? () => ctl.current.next?.() : null);
    // leaving the tab / app while a video plays floats it in the OS's Picture-in-Picture window (Chrome and Edge ask for exactly this action)
    set('enterpictureinpicture' as MediaSessionAction, ctl.current.pip ? () => ctl.current.pip?.() : null);
    return () => { for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack', 'enterpictureinpicture'] as MediaSessionAction[]) set(a, null); };
  }, [info.live, !!controls.next, !!controls.prev, !!controls.pip]);
}
