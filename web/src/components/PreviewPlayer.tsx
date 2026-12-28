// The trailer preview player, split from Preview.tsx (its own chunk, loaded ahead of the first dwell). Shared caches and helpers stay in Preview.tsx.
import { androidWebView, debug, nativeTv, positions, previewPosition, type PreviewProps, type PreviewSrc, previewStatusFor, resolvePreview, SOUND_FADE_IN_MS, statusCache, trailerFor, youtubeAllowed } from './Preview';
import { previewLevel } from './previewGain';
import { detectBars, fillTransform } from '../../../shared/letterbox';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CinemaSource, TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { tvEngine } from '../player/engineFacts';
import { attachStream, needsHlsJs } from '../player/hls';
import { noteVp9Failed, vp9DecodeFailed, vp9Reason, type PreviewSurface } from './previewQuality';
import { sendClientLog } from '../app/crumbs';
import { nativePreviewOn, pvHole, pvPlay, pvStop, pvVolume, type PvEvent, type PvStats } from '../native/nativePreview';
/** nothing on screen within this (from the player's creation): give up, the artwork stays */
const GIVEUP_MS = 4000;
const GIVEUP_TV_MS = 4000;
/**
 * … unless the server clip is still arriving: a 4K / 1440p clip that isn't cached yet is cut while it plays (first bytes
 * ~2.5 s), so its first frame can come after 4 s. Waiting on (while bytes keep coming, up to this long) beats the old
 * retry, which asked for the same clip again from the start and often gave up (11 Dec, Spider-Man 1440p on the desktop).
 */
const GIVEUP_ARRIVING_MS = 12_000;
/** bytes count as still arriving when the last came this recently */
const ARRIVING_GAP_MS = 1500;
/** YouTube fallback: start (s) past the studio logos, and ≥ 1.5 s of continuous PLAYING before it shows */
const YT_START_S = 8;
const YT_LEAD_S = 1.5;
let fitCanvas: HTMLCanvasElement | undefined;
const END_FADE_S = 2.5;
const BUFFER_GIVEUP_MS = 1200;
/** a picture on screen that has not moved at this many looks in a row (half a second apart) is stuck */
const STILL_LOOKS = 5;
const YT_POLL_MS = 250;
/** preview sound is ramped in / out over 400 ms (to Settings → Preview volume, default 60) */
const SOUND_RAMP_MS = 400;
const tvLike = () => /Tizen|Web0S|webOS/i.test(navigator.userAgent) || document.documentElement.classList.contains('layout-tv');
/** an engine whose <video> frames can't be drawn onto a canvas (Android web views: the frame lives in a GPU-only image; an LG TV draws it itself) */
const noFrameRead = (): boolean => nativeTv() || tvEngine() || (typeof navigator !== 'undefined' && /; wv\)/.test(navigator.userAgent));
let previewReports = 0;
/** the clip's picture end (s), asked again past the status cache: the server measures it once a clip is complete */
async function freshEnd(source: CinemaSource, t: TitleSummary, surface: PreviewSurface): Promise<number | undefined> {
  statusCache.delete(`${t.kind}:${t.id}:${surface}`);
  const st = await previewStatusFor(source, t, false, surface).catch(() => null);
  return st?.ready && typeof st.endSec === 'number' ? st.endSec : undefined;
}
const notePosition = (id: string, pos: number) => {
  if (!(pos > 0) || !isFinite(pos)) return;
  positions.set(id, { pos, at: Date.now() });
  if (positions.size > 200) positions.delete(positions.keys().next().value as string);
};
type YTPlayer = { unloadModule?(m: string): void; setOption?(m: string, k: string, v: unknown): void; mute(): void; unMute(): void; isMuted?(): boolean; setVolume?(v: number): void; playVideo(): void; getCurrentTime(): number; getDuration(): number; destroy(): void; getIframe?(): HTMLIFrameElement };
type YTNs = { Player: new (el: HTMLElement, o: unknown) => YTPlayer; PlayerState: { PLAYING: number; PAUSED: number; ENDED: number; BUFFERING: number } };
let ytLoad: Promise<YTNs> | null = null;
/** previews never show subtitles (Edison, 10 Dec): a muted YouTube embed turns captions on by itself, cc_load_policy=0 or not */
function noCaptions(p: YTPlayer): void {
  try {
    p.setOption?.('captions', 'track', {});
    p.unloadModule?.('captions');
    p.unloadModule?.('cc');
  } catch {
    /* an older player: nothing to turn off */
  }
}
/** and none from the clip either: a caption track carried in the stream (Safari shows in-band captions by itself) is switched off */
export function noTextTracks(v: HTMLVideoElement | null): void {
  const tt = v?.textTracks;
  if (!tt) return;
  for (let i = 0; i < tt.length; i++) if (tt[i]!.mode !== 'disabled') tt[i]!.mode = 'disabled';
}
function loadYouTubeApi(): Promise<YTNs> {
  const w = window as unknown as { YT?: YTNs & { loaded?: number }; onYouTubeIframeAPIReady?: () => void };
  if (w.YT?.Player) return Promise.resolve(w.YT);
  if (!ytLoad)
    ytLoad = new Promise<YTNs>((resolve, reject) => {
      const prev = w.onYouTubeIframeAPIReady;
      w.onYouTubeIframeAPIReady = () => {
        prev?.();
        if (w.YT) resolve(w.YT);
      };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      s.onerror = () => {
        ytLoad = null;
        reject(new Error('YouTube API unavailable'));
      };
      document.head.appendChild(s);
    });
  return ytLoad;
}

/** size a 16:9 player to cover the box (letterbox and edge chrome stay outside) */
function cover(box: HTMLElement, el: HTMLElement) {
  const r = box.getBoundingClientRect();
  const w = Math.max(r.width, (r.height * 16) / 9);
  const h = (w * 9) / 16;
  el.style.width = `${Math.ceil(w)}px`;
  el.style.height = `${Math.ceil(h)}px`;
  el.style.left = `${Math.round((r.width - w) / 2)}px`;
  el.style.top = `${Math.round((r.height - h) / 2)}px`;
}

type Phase = 'loading' | 'on' | 'hidden' | 'out';

/** Sound needs a user activation on the web; on a TV (Tizen, webOS, Fire TV / Android TV WebView) a remote was used. */
function soundAllowedNow(): boolean {
  if (/Tizen|Web0S|webOS/i.test(navigator.userAgent) || androidWebView() || document.documentElement.classList.contains('layout-tv')) return true;
  // e2e hook: headless Chromium reports a sticky activation on every page, so tests force "none yet"
  if ((window as unknown as { __evsiuNoActivation?: boolean }).__evsiuNoActivation) return false;
  const ua = (navigator as unknown as { userActivation?: { hasBeenActive?: boolean } }).userActivation;
  return ua ? !!ua.hasBeenActive : false;
}

/** step a volume from → to over `ms` (never a pop); returns a cancel */
function ramp(from: number, to: number, ms: number, set: (v: number) => void, done?: () => void): () => void {
  const steps = Math.max(1, Math.round(ms / 50));
  let i = 0;
  set(from);
  const k = setInterval(() => {
    i++;
    set(from + ((to - from) * i) / steps);
    if (i >= steps) {
      clearInterval(k);
      done?.();
    }
  }, 50);
  return () => clearInterval(k);
}

/** false while the tab is hidden (previews pause and come back) */
function usePageVisible(): boolean {
  const [v, setV] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const f = () => setV(!document.hidden);
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);
  return v;
}



/** no sound, and nothing more is loaded: a <video> taken off the page keeps doing both */
function silence(el: HTMLVideoElement): void {
  try {
    el.muted = true;
    el.volume = 0;
    el.pause();
    el.removeAttribute('src');
    el.load();
  } catch {
    /* already gone */
  }
}

/**
 * A preview layer for a title. Mount it and set `active` once the dwell has passed; set `active` false (or unmount) to
 * fade it out. Every activation is a fresh run (round 11: a hero / title preview that stopped comes back when you
 * return), continuing from where this title's last preview was when that was moments ago. `onPlaying(true)` once it
 * is visible (the hero / title page then offer the sound toggle).
 *
 * `sound`: the person wants sound (Settings → Preview sound, or the toggle). It is applied after the reveal, ramped in
 * over 400 ms (YouTube volume 60, a <video> 0.6) — only when the page has had a user activation (or on a TV). If the
 * browser refuses (the player pauses, or stays muted), the preview carries on muted and `onSoundBlocked` is called so
 * the toggle stays on screen: one click on it is the activation that lets sound through.
 */
export function TrailerPreview(props: PreviewProps) {
  const visible = usePageVisible();
  const on = props.active && visible;
  const [run, setRun] = useState(0);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (on) {
      setRun((r) => r + 1);
      setMounted(true);
      return;
    }
    // stays mounted for the fade-out (and the sound ramp-out)
    const k = setTimeout(() => setMounted(false), 650);
    return () => clearTimeout(k);
  }, [on]);
  const cb = useRef(props.onPlaying);
  cb.current = props.onPlaying;
  useEffect(() => () => cb.current?.(false), []);
  if (!mounted || !run) return null;
  // the Fire TV / Android TV app plays the banner / backdrop trailer itself, at the screen's full resolution
  if (!/\btile-trailer\b/.test(props.className ?? '') && nativePreviewOn()) return <NativePreviewRun key={run} {...props} active={on} />;
  return <PreviewRun key={run} {...props} active={on} />;
}

/**
 * The app's own player behind the page (native/nativePreview.ts): the box here is empty and see-through once the app's first
 * picture is out. Anything the app can't take (no server clip yet, a NAS trailer, a refused or failed play) falls back to the
 * in-page preview, unchanged.
 */
function NativePreviewRun(props: PreviewProps) {
  const { t, active, sound = false, volume = 60, onPlaying, onActivate, className = '', testId } = props;
  const { source } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'native' | 'web'>('native');
  const [phase, setPhase] = useState<Phase>('loading');
  const [gone, setGone] = useState(false);
  const cb = useRef(onPlaying);
  cb.current = onPlaying;
  const handler = useRef<((e: PvEvent) => void) | null>(null);
  const clipStart = useRef(0);
  const phaseRef = useRef<Phase>('loading');
  phaseRef.current = phase;
  const level = sound ? previewLevel(volume, true) : 0;
  const levelRef = useRef(level);
  levelRef.current = level;
  const endTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(endTimer.current), []);
  /** one line in the server's log per clip (what the app's player decoded, dropped and underran: Fire TV picture / crackle reports) */
  const reported = useRef(false);
  const report = (e: PvEvent, s: { codec?: string; height?: number }, ms: number) => {
    if (reported.current || previewReports >= 6) return;
    reported.current = true;
    previewReports++;
    const st: PvStats = e.stats ?? {};
    sendClientLog('preview', {
      title: t.title, surface: 'native', end: e.type, code: e.code, codec: s.codec ?? 'avc1', need: s.height, played: typeof e.pos === 'number' ? Math.round(e.pos * 10) / 10 : undefined,
      decoder: st.video, audioDecoder: st.audio, size: st.size, dropped: st.dropped, underruns: st.underruns, firstFrameMs: st.firstFrameMs, view: st.view, ms,
    });
  };

  useEffect(() => {
    let alive = true;
    const resumeAt = previewPosition(t.id);
    void resolvePreview(source, t, false, 'native').then(
      (s) => {
        if (!alive || phaseRef.current === 'out') return;
        if (!s) return setGone(true);
        const el = box.current;
        if (s.kind !== 'direct' || !el) return setMode('web');
        clipStart.current = s.startSec;
        const from = resumeAt !== undefined && resumeAt > s.startSec ? resumeAt - s.startSec : 0;
        const startAt = from < s.clipSec - 5 ? from : 0;
        const asked = performance.now();
        const on = (e: PvEvent) => {
          if (!alive || handler.current !== on) return;
          if (e.type === 'frame') {
            pvHole(box.current);
            box.current?.parentElement?.classList.add('npv-host', 'npv-shown');
            setPhase('on');
            debug('native preview on screen', { title: t.title, height: s.height, codec: s.codec });
            // leave before the clip's end, and before the trailer's own closing black / title card where the server measured one
            // (the in-page player does the same from its timeupdate; the app's player sends no time, so a timer here)
            const len = Math.min(s.clipSec, s.endSec ?? Infinity);
            if (len > END_FADE_S * 2) {
              clearTimeout(endTimer.current);
              endTimer.current = setTimeout(() => setPhase('out'), Math.max(0, (len - startAt - END_FADE_S) * 1000));
            }
            return;
          }
          if (typeof e.pos === 'number') notePosition(t.id, clipStart.current + e.pos);
          if (e.stats) report(e, s, Math.round(performance.now() - asked));
          if (e.type === 'error') {
            debug('native preview failed — the page plays it', { title: t.title, code: e.code });
            pvHole(null);
            box.current?.parentElement?.classList.remove('npv-shown');
            setMode('web');
          } else if (e.type === 'ended') setPhase('out');
        };
        handler.current = on;
        box.current?.parentElement?.classList.add('npv-host');
        if (!pvPlay(s.url, el, { bars: s.bars, volume: levelRef.current, startSec: startAt }, on)) setMode('web');
      },
      () => alive && setGone(true),
    );
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) setPhase('out');
  }, [active]);
  // the page scrolled: the picture behind it can't follow the box, so the preview leaves
  useEffect(() => {
    if (phase !== 'on') return;
    const y0 = window.scrollY;
    const onScroll = () => Math.abs(window.scrollY - y0) > 8 && setPhase('out');
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [phase]);
  useEffect(() => {
    if (mode === 'native') pvVolume(level);
  }, [level, mode]);
  useEffect(() => {
    if (mode !== 'native') return;
    cb.current?.(phase === 'on');
    if (phase !== 'out') return;
    // the artwork fades back over the picture first, then the app stops the clip
    box.current?.parentElement?.classList.remove('npv-shown');
    pvVolume(0);
    const k = setTimeout(() => {
      pvHole(null);
      if (handler.current) pvStop(handler.current);
      setGone(true);
    }, 500);
    return () => clearTimeout(k);
  }, [phase, mode]);
  // leaving at once (route change, a new title): nothing may keep playing or keep the page see-through
  useLayoutEffect(() => {
    const host = box.current?.parentElement;
    return () => {
      const h = handler.current;
      handler.current = null;
      host?.classList.remove('npv-host', 'npv-shown');
      pvHole(null);
      if (h) pvStop(h);
      cb.current?.(false);
    };
  }, []);

  if (mode === 'web') return <PreviewRun {...props} />;
  if (gone) return null;
  return (
    <div ref={box} className={`trailer-preview ${className} tp-native tp-${phase}`} aria-hidden="true" data-testid={testId} data-phase={phase} data-kind="native">
      <div className="tp-shield" onClick={onActivate} data-testid={testId ? `${testId}-shield` : undefined} />
    </div>
  );
}

function PreviewRun({ t, active, sound = false, volume = 60, onPlaying, onSoundBlocked, onActivate, className = '', testId }: PreviewProps) {
  const { source } = useApp();
  const [src, setSrc] = useState<PreviewSrc | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [gone, setGone] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const yt = useRef<YTPlayer | null>(null);
  const cb = useRef(onPlaying);
  cb.current = onPlaying;
  const blockedCb = useRef(onSoundBlocked);
  blockedCb.current = onSoundBlocked;
  const startedAt = useRef(performance.now());
  /** when the source was known: the give-up clock starts here, not at mount (the server may be asked for ~6 s before the YouTube fallback is chosen) */
  const srcAt = useRef(performance.now());
  /** where this run continues from (trailer time, s): the last preview of this title, moments ago */
  const resumeAt = useRef(previewPosition(t.id));
  const [ttff, setTtff] = useState<number | null>(null);
  /** the tile panel or the full-width backdrop (hero, title page): sets the picture size asked for */
  const surface: PreviewSurface = /\btile-trailer\b/.test(className) ? 'tile' : 'full';

  useEffect(() => {
    let alive = true;
    void resolvePreview(source, t, false, surface).then(
      (s) => {
        if (!alive) return;
        srcAt.current = performance.now();
        if (s) setSrc(s);
        else setGone(true);
      },
      () => alive && setGone(true),
    );
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const out = () => setPhase((p) => (p === 'out' ? p : 'out'));
  // one quiet second try for a server clip that was slow to its first frame (a mux still starting, a busy NAS, a dropped
  // connection) — previously the artwork stayed after the first miss, which is what made previews look hit-and-miss
  const [attempt, setAttempt] = useState(0);
  /** when the clip's bytes last arrived (progress / metadata / data events) */
  const lastData = useRef(0);
  const giveUp = (why: string) => {
    if (src?.kind === 'direct' && attempt === 0 && phase !== 'out') {
      debug('retrying the clip once', { title: t.title, why });
      startedAt.current = performance.now();
      srcAt.current = startedAt.current;
      setPhase('loading');
      setAttempt(1);
      setVideoUrl(`${src.url}${src.url.includes('?') ? '&' : '?'}r=1`);
      return;
    }
    debug('gave up — the artwork stays', { title: t.title, kind: src?.kind, why, ms: Math.round(performance.now() - startedAt.current) });
    out();
  };
  useEffect(() => {
    if (!active) out();
  }, [active]);
  useEffect(() => {
    cb.current?.(phase === 'on');
    if (phase === 'on' && ttff === null) {
      const ms = Math.round(performance.now() - startedAt.current);
      setTtff(ms);
      debug('on screen', { title: t.title, kind: src?.kind, ms });
    }
    if (phase !== 'out') return;
    const k = setTimeout(() => setGone(true), 550);
    return () => clearTimeout(k);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => cb.current?.(false), []);

  // give up silently when nothing shows in time (YouTube: + its lead-in; a NAS trailer may need a transcode start)
  useEffect(() => {
    if (!src || phase !== 'loading') return;
    const base = tvLike() ? GIVEUP_TV_MS : GIVEUP_MS;
    const ms = src.kind === 'youtube' ? base + YT_LEAD_S * 1000 + 2000 : src.kind === 'local' ? base + 3500 : base;
    let k: ReturnType<typeof setTimeout>;
    const check = () => {
      const waited = performance.now() - srcAt.current;
      // a server clip whose bytes are still coming in (a cold 4K mux): wait on instead of asking for it again
      if (src.kind === 'direct' && waited < GIVEUP_ARRIVING_MS && performance.now() - lastData.current < ARRIVING_GAP_MS) {
        k = setTimeout(check, 500);
        return;
      }
      giveUp(`nothing on screen within ${Math.round(waited)} ms`);
    };
    k = setTimeout(check, Math.max(0, ms - (performance.now() - srcAt.current)));
    return () => clearTimeout(k);
  }, [src, phase, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  // Firefox runs out of film without a `waiting` event (27 Dec 2026): the trailer stood still on screen and went on taking the slow line.
  // Looks are counted, not time, so a device whose page was busy for a while is not taken for a stuck trailer
  useEffect(() => {
    if (phase !== 'on') return;
    let at = -1;
    let still = 0;
    const k = setInterval(() => {
      const v = video.current;
      if (!v || v.paused) return;
      still = v.currentTime === at ? still + 1 : 0;
      at = v.currentTime;
      if (still >= STILL_LOOKS) giveUp('stands still');
    }, 500);
    return () => clearInterval(k);
  }, [src, phase, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  // hidden after a stall / pause and not back within 4 s: give up
  useEffect(() => {
    if (phase !== 'hidden') return;
    const k = setTimeout(() => giveUp('stalled'), 4000);
    return () => clearTimeout(k);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- sound: ramped in after the reveal, out when the preview leaves or sound is turned off
  const unmutedAt = useRef(0);
  const audible = useRef(false);
  /** the level the sound is at / ramping to (0–1); Settings → Preview volume */
  const target = previewLevel(volume, nativeTv() || tvLike());
  const level = useRef(0);
  const targetRef = useRef(target);
  targetRef.current = target;
  const stopRamp = useRef<(() => void) | null>(null);
  const setVol = (v: number) => {
    level.current = v;
    const p = yt.current;
    if (p) {
      try {
        p.setVolume?.(Math.round(v * 100));
      } catch {
        /* not ready */
      }
    }
    const el = video.current;
    if (el) el.volume = Math.max(0, Math.min(1, v));
  };
  const muteNow = () => {
    audible.current = false;
    try {
      yt.current?.mute();
    } catch {
      /* not ready */
    }
    if (video.current) video.current.muted = true;
  };
  const blocked = () => {
    // the engine refused sound: say what it was told, so a silent preview on a TV can be explained from the log
    sendClientLog('preview-sound', { why: 'refused', muted: video.current?.muted, paused: video.current?.paused, vol: video.current?.volume, kind: src?.kind });
    stopRamp.current?.();
    muteNow();
    unmutedAt.current = 0;
    blockedCb.current?.();
  };
  useEffect(() => {
    const want = sound && phase === 'on';
    if (want && !audible.current) {
      if (!soundAllowedNow()) return blocked();
      stopRamp.current?.();
      audible.current = true;
      unmutedAt.current = Date.now();
      const p = yt.current;
      const el = video.current;
      try {
        p?.setVolume?.(0);
        p?.unMute();
      } catch {
        /* not ready */
      }
      if (el) {
        el.volume = 0;
        el.muted = false;
        // a refused unmuted play pauses the element (onPause below) or rejects here
        if (el.paused) void el.play().catch(blocked);
      }
      stopRamp.current = ramp(0, targetRef.current, SOUND_FADE_IN_MS, setVol);
      // YouTube may keep the player muted without saying so: check once the ramp has run
      const k = setTimeout(() => {
        try {
          if (audible.current && yt.current?.isMuted?.()) blocked();
        } catch {
          /* gone */
        }
      }, SOUND_FADE_IN_MS + 300);
      return () => clearTimeout(k);
    }
    if (!want && audible.current) {
      stopRamp.current?.();
      audible.current = false;
      stopRamp.current = ramp(level.current, 0, SOUND_RAMP_MS, setVol, muteNow);
    }
  }, [sound, phase]); // eslint-disable-line react-hooks/exhaustive-deps
  // the volume slider moved while sound is on: glide to the new level (no steps you can hear)
  useEffect(() => {
    if (!audible.current) return;
    stopRamp.current?.();
    stopRamp.current = ramp(level.current, target, 150, setVol);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  // leaving (a swipe, a route change, a new run): the ramp-out is cut off here, so silence is forced — a removed <video> that is
  // still playing keeps its sound, and a YouTube iframe may outlive a slow destroy
  // (a layout effect: its cleanup runs before React detaches the element refs, which passive cleanups don't)
  useLayoutEffect(
    () => () => {
      stopRamp.current?.();
      audible.current = false;
      if (video.current) silence(video.current);
      try {
        yt.current?.mute();
      } catch {
        /* not ready / destroyed */
      }
    },
    [],
  );
  // a preview that ended or gave up takes its <video> off the page while this component stays, so the cleanup above finds nothing to stop
  // later: a removed <video> goes on loading its clip (27 Dec 2026, an iPhone on a slow line: 12 MB of trailer came in during the fetch)
  const drawn = useRef<HTMLVideoElement | null>(null);
  useLayoutEffect(() => {
    if (gone && drawn.current) silence(drawn.current);
    drawn.current = video.current;
  });
  /** a pause right after unmuting is the browser refusing sound, not the trailer pausing */
  const refusedSound = () => unmutedAt.current > 0 && Date.now() - unmutedAt.current < 1500;

  // ---- where in the trailer it is (the title page continues from there)
  const trailerTime = (): number => {
    if (src?.kind === 'youtube') {
      try {
        return yt.current?.getCurrentTime() ?? 0;
      } catch {
        return 0;
      }
    }
    const v = video.current;
    if (!v) return 0;
    return (src?.kind === 'direct' ? src.startSec : 0) + v.currentTime;
  };
  const timeRef = useRef(trailerTime);
  timeRef.current = trailerTime;
  useEffect(() => {
    if (phase !== 'on') return;
    const k = setInterval(() => notePosition(t.id, timeRef.current()), 500);
    return () => {
      clearInterval(k);
      notePosition(t.id, timeRef.current());
    };
  }, [phase, t.id]);

  // ---- <video>: the mock's file, the server-direct clip, or a NAS trailer through the stream proxy
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!src || src.kind === 'youtube') return;
    if (src.kind === 'file' || src.kind === 'direct') return setVideoUrl(src.url);
    let alive = true;
    let detach: (() => void) | null = null;
    void source
      .startPlayback(t.id, { extra: 'trailer', preview: true, maxBitrateMbps: 12 })
      .then((s) => {
        if (!alive || !video.current) return;
        const v = video.current;
        // the player's own rule (hls.js on MSE, native HLS on Safari): a bare canPlayType() answers "maybe" on current Chrome, whose built-in HLS demuxer then rejects TS streams
        if (needsHlsJs(v, s.protocol)) {
          detach = attachStream(v, s.url, s.protocol, { config: { maxBufferLength: 10, capLevelToPlayerSize: true }, onFatal: () => giveUp('local trailer failed'), onLoadError: () => giveUp('no HLS here') });
        } else setVideoUrl(s.url);
      })
      .catch(() => giveUp('local trailer did not start'));
    return () => {
      alive = false;
      detach?.();
    };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  // Safari / iOS / older WebViews take muted + inline playback from the attributes (React sets only the property)
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.defaultMuted = true;
    v.setAttribute('muted', '');
    v.setAttribute('webkit-playsinline', '');
    v.setAttribute('x-webkit-airplay', 'deny');
    (v as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    // in-band captions can appear after the metadata (HLS, Safari): off as each one arrives
    const tt = v.textTracks as TextTrackList | undefined;
    const off = () => noTextTracks(v);
    tt?.addEventListener?.('addtrack', off);
    tt?.addEventListener?.('change', off);
    return () => {
      tt?.removeEventListener?.('addtrack', off);
      tt?.removeEventListener?.('change', off);
    };
  }, [src]);
  /** reveal on the first decoded frame: `playing`, then a painted frame (rVFC) or the clock moving */
  // ...but not before the letterbox check has had its say (a picture shown first and zoomed a moment later is a visible jump);
  // a frame that cannot be checked (black, fading, unreadable) is shown after 900 ms anyway
  const fitOk = useRef(false);
  const fitWait = useRef(0);
  const startedOver = useRef(false);
  const reveal = () => {
    if (!fitOk.current) {
      if (!fitWait.current) fitWait.current = Date.now();
      if (Date.now() - fitWait.current < 900) { setTimeout(() => video.current && !video.current.paused && fitFrame() === undefined && reveal(), 120); return; }
    }
    if (!fitOk.current && video.current) video.current.style.transform = ''; // unchecked after the wait: plain, never guessed
    // the check took a moment while the clip ran unseen: start the shown preview from its first second, not mid-clip (only
    // then: a seek flushes the decoder, a visible hitch on the Fire TV)
    const vv = video.current;
    if (vv && fitWait.current && !startedOver.current && resumeAt.current === undefined && vv.currentTime > 0.15 && vv.currentTime < 4) { try { vv.currentTime = 0; } catch { /* not seekable */ } }
    startedOver.current = true;
    setPhase((p) => (p === 'loading' || p === 'hidden' ? 'on' : p));
  };
  // letterboxed trailers: sample the frame, zoom (uniformly) to the picture so it fills the tile like the banner does
  const fitDone = useRef(0);
  const fitFrame = (): void => {
    const v = video.current;
    if (!v || !v.videoWidth || fitOk.current) return;
    const aspect = v.clientWidth && v.clientHeight ? v.clientWidth / v.clientHeight : undefined;
    // the server measured this trailer's bars: no frame read at all
    if (src?.kind === 'direct' && src.bars) {
      v.style.transform = fillTransform(src.bars, aspect, v.videoWidth / v.videoHeight) ?? '';
      fitOk.current = true;
      return;
    }
    // the Fire TV / Android TV web view can't read a video frame onto a canvas (each try is a failed GPU copy and a stall,
    // logcat 10 Dec): shown plain until the server has measured the bars (its next answer carries them)
    if (noFrameRead()) {
      fitOk.current = true;
      return;
    }
    try {
      const c = (fitCanvas ??= document.createElement('canvas'));
      c.width = 64;
      c.height = 36;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (!g) return;
      g.drawImage(v, 0, 0, 64, 36);
      const d = g.getImageData(0, 0, 64, 36).data;
      const luma = new Uint8Array(64 * 36);
      for (let i = 0; i < luma.length; i++) luma[i] = (d[i * 4]! * 0.3 + d[i * 4 + 1]! * 0.59 + d[i * 4 + 2]! * 0.11) | 0;
      const bars = detectBars(luma, 64, 36);
      if (!bars) return; // a black / fading frame: ask again a moment later
      const fit = fillTransform(bars, v.clientWidth && v.clientHeight ? v.clientWidth / v.clientHeight : undefined, v.videoWidth / v.videoHeight) ?? '';
      v.style.transform = fit;
      fitOk.current = true;
    } catch {
      /* a frame that can't be read (cross-origin) stays as it is */
    }
  };
  // ---- what this preview was like to watch, posted once when it ends (11 Dec: "super laggy" on Edison's desktop, which the BFF log
  // could not show: it sees only requests). One small log line per preview, capped by sendClientLog.
  const stalls = useRef({ n: 0, ms: 0, at: 0 });
  const reportRef = useRef<() => void>(() => undefined);
  reportRef.current = () => {
    const v = video.current;
    if (!v || src?.kind !== 'direct' || ttff === null || previewReports >= 6) return; // (the shared client-log budget is 20 posts a page)
    previewReports++;
    const q = v.getVideoPlaybackQuality?.();
    const st = stalls.current;
    sendClientLog('preview', {
      title: t.title, surface, codec: src.codec ?? 'avc1', height: v.videoHeight, need: src.height, ttff, played: Math.round(v.currentTime * 10) / 10,
      frames: q?.totalVideoFrames, dropped: q?.droppedVideoFrames, stalls: st.n, stalledMs: Math.round(st.ms + (st.at ? performance.now() - st.at : 0)),
      vp9: vp9Reason(), vw: window.innerWidth, dpr: window.devicePixelRatio, retry: attempt,
    });
  };
  useEffect(() => () => reportRef.current(), []);
  const onVideoPlaying = () => {
    if (stalls.current.at) (stalls.current.ms += performance.now() - stalls.current.at), (stalls.current.at = 0);
    fitFrame();
    clearTimeout(buffering.current);
    const v = video.current as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }) | null;
    if (v?.requestVideoFrameCallback) v.requestVideoFrameCallback(() => !v.paused && reveal());
  };
  const endAt = useRef<number | undefined>(undefined);
  const endAsked = useRef(false);
  const onVideoTime = () => {
    const v = video.current;
    if (!v) return;
    if (!v.paused && v.currentTime > 0.05) reveal();
    if (!v.paused && fitDone.current < 2 && v.currentTime > (fitDone.current === 0 ? 1.5 : 4)) (fitDone.current++, fitFrame());
    // the end: a streamed server clip only knows its length when it is complete — use the length the server gave, and stop before
    // the trailer's closing black / title card where the server measured one (the banner used to sit black for a second or two)
    const end = src?.kind === 'direct' ? endAt.current ?? src.endSec : undefined;
    const len = src?.kind === 'direct' ? (end !== undefined ? Math.min(src.clipSec, end) : src.clipSec) : v.duration;
    if (len && isFinite(len) && len > END_FADE_S * 2 && len - v.currentTime < END_FADE_S) out();
    // a clip cut moments ago was measured after its status came: ask once more, a while before its end
    if (src?.kind === 'direct' && end === undefined && !endAsked.current && src.clipSec - v.currentTime < 20) {
      endAsked.current = true;
      void freshEnd(source, t, surface).then((e) => e !== undefined && (endAt.current = e));
    }
  };
  const onMeta = () => {
    noTextTracks(video.current);
    fitDone.current = 0; // a new clip: look for its bars again
    fitOk.current = false;
    fitWait.current = 0;
    startedOver.current = false;
    const v = video.current;
    if (v) v.style.transform = ''; // never carry the last clip's zoom over: this clip is shown only once its own frame has been checked
    const at = resumeAt.current;
    if (!v || at === undefined || !src) return;
    const off = src.kind === 'direct' ? at - src.startSec : src.kind === 'file' || src.kind === 'local' ? at : -1;
    const len = src.kind === 'direct' ? src.clipSec : v.duration;
    try {
      if (off > 0.5 && (!isFinite(len) || off < len - 5)) v.currentTime = off;
    } catch {
      /* not seekable yet: from the start */
    }
  };
  const buffering = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(buffering.current), []);
  const onVideoError = (e?: { currentTarget: HTMLVideoElement }) => {
    // a VP9 clip this engine said it plays but can't: H.264 from now on (this device), and this run asks again at once
    if (src?.kind === 'direct' && src.codec === 'vp09' && vp9DecodeFailed(e?.currentTarget)) {
      debug('VP9 clip failed — H.264 from now on', { title: t.title });
      noteVp9Failed();
      statusCache.clear();
      void resolvePreview(source, t, false, surface).then((s) => (s ? (setVideoUrl(null), setSrc(s)) : giveUp('direct clip failed')));
      return;
    }
    // the server clip failed (busy, URLs expired): the YouTube embed once, where allowed
    if (src?.kind === 'direct' && youtubeAllowed()) {
      void trailerFor(source, t).then((tr) => {
        if (tr?.kind === 'youtube' && tr.key) {
          debug('direct clip failed — YouTube fallback', { title: t.title });
          setVideoUrl(null);
          setSrc({ kind: 'youtube', key: tr.key });
        } else giveUp('direct clip failed');
      });
      return;
    }
    giveUp('video error');
  };

  // ---- YouTube (fallback): the IFrame API on youtube-nocookie, cropped, revealed after 1.5 s of PLAYING
  const ytHost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!src || src.kind !== 'youtube') return;
    let alive = true;
    let poll: ReturnType<typeof setInterval> | undefined;
    const startS = Math.max(YT_START_S, Math.floor((resumeAt.current ?? 0) - YT_LEAD_S));
    loadYouTubeApi()
      .then((YT) => {
        if (!alive || !ytHost.current || !box.current) return;
        const host = document.createElement('div');
        ytHost.current.appendChild(host);
        /** media time from which it may show: ≥ 1.5 s of continuous PLAYING (YouTube's centred chrome fades by then) */
        let revealAt = startS + YT_LEAD_S;
        let playing = false;
        const p = new YT.Player(host, {
          host: 'https://www.youtube-nocookie.com',
          videoId: src.key,
          width: '100%',
          height: '100%',
          playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, mute: 1, start: startS, modestbranding: 1, cc_load_policy: 0, origin: location.origin },
          events: {
            onReady: (e: { target: YTPlayer }) => {
              const f = e.target.getIframe?.();
              if (f) {
                f.setAttribute('tabindex', '-1');
                f.setAttribute('aria-hidden', 'true');
                f.setAttribute('title', '');
                f.style.pointerEvents = 'none';
                // autoplay delegation: a page with a user activation may let the frame play with sound
                f.setAttribute('allow', 'autoplay; encrypted-media');
                if (box.current) cover(box.current, f);
              }
              noCaptions(e.target);
              e.target.mute();
              e.target.playVideo();
            },
            onStateChange: (e: { data: number }) => {
              if (e.data === YT.PlayerState.PLAYING) {
                if (!playing) {
                  playing = true;
                  noCaptions(p); // the captions module loads with the video: off again once it plays
                  let cur = startS;
                  try {
                    cur = p.getCurrentTime();
                  } catch {
                    /* not ready */
                  }
                  revealAt = Math.max(startS + YT_LEAD_S, cur + YT_LEAD_S);
                }
                clearInterval(poll);
                poll = setInterval(() => {
                  if (!playing) return;
                  const cur = p.getCurrentTime();
                  if (cur >= revealAt) reveal();
                  const d = p.getDuration();
                  if (d && d - cur < END_FADE_S) out();
                }, YT_POLL_MS);
              } else if (e.data === YT.PlayerState.BUFFERING || e.data === YT.PlayerState.PAUSED) {
                if (e.data === YT.PlayerState.PAUSED && refusedSound()) {
                  // the browser refused unmuted playback: carry on muted, keep the picture
                  blocked();
                  try {
                    p.playVideo();
                  } catch {
                    /* gone */
                  }
                  return;
                }
                playing = false;
                clearInterval(poll);
                // gone at once; it comes back only after 1.5 s of continuous playing again
                setPhase((ph) => (ph === 'on' ? 'hidden' : ph));
              } else if (e.data === YT.PlayerState.ENDED) out();
            },
            onError: () => giveUp('YouTube error'),
          },
        });
        yt.current = p;
      })
      .catch(() => giveUp('YouTube API unavailable'));
    return () => {
      alive = false;
      clearInterval(poll);
      try {
        yt.current?.destroy();
      } catch {
        /* already gone */
      }
      yt.current = null;
    };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps

  if (gone || !src) return null;
  return (
    <div ref={box} className={`trailer-preview ${className} tp-${phase}`} aria-hidden="true" data-testid={testId} data-phase={phase} data-kind={src.kind} data-ttff={ttff ?? undefined}>
      {/* inert: nothing in the player can take focus or pointer input (Chromium ≥ 102; older engines rely on tabindex -1
          and pointer-events: none on the player) */}
      <div className={`tp-player${src.kind === 'youtube' ? ' tp-yt-crop' : ''}`} {...({ inert: '' } as Record<string, string>)}>
        {src.kind === 'youtube' ? (
          <div className="tp-yt" ref={ytHost} />
        ) : (
          <video
            ref={video}
            className="tp-video"
            src={videoUrl ?? undefined}
            muted
            autoPlay
            playsInline
            preload="auto"
            tabIndex={-1}
            disablePictureInPicture
            controls={false}
            onLoadedMetadata={() => {
              lastData.current = performance.now();
              onMeta();
            }}
            onProgress={() => (lastData.current = performance.now())}
            onLoadedData={() => (lastData.current = performance.now())}
            // autoplay can be skipped when the src arrives after mount (or a power-saving mode): ask for it, muted
            onCanPlay={() => video.current?.paused && void video.current.play().catch(() => undefined)}
            onTimeUpdate={onVideoTime}
            onPlaying={onVideoPlaying}
            onWaiting={() => {
              if (phase === 'on' && !stalls.current.at) (stalls.current.n++, (stalls.current.at = performance.now()));
              clearTimeout(buffering.current);
              buffering.current = setTimeout(() => (phase === 'on' ? giveUp('buffering') : undefined), BUFFER_GIVEUP_MS);
            }}
            onPause={() => {
              if (refusedSound()) {
                blocked();
                void video.current?.play().catch(out);
                return;
              }
              if (phase === 'on') out();
            }}
            onEnded={out}
            onError={onVideoError}
          />
        )}
      </div>
      {/* our own transparent layer above the player: it takes the clicks (the player never does) */}
      <div className="tp-shield" onClick={onActivate} data-testid={testId ? `${testId}-shield` : undefined} />
    </div>
  );
}
