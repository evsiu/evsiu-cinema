// Round 9: trailer previews (Netflix / Hulu / Apple TV app style) — muted, seamless, nothing to click.
//
// Source order: the mock's local preview file → a Jellyfin local trailer on the NAS (our own <video>, through the
// BFF's stream proxy) → TMDB's YouTube trailer (youtube-nocookie IFrame API). YouTube is never loaded before the dwell,
// never on glass-lite TVs except Fire TV / Android WebView, and never with reduced motion or "Autoplay previews" off.
//
// Seamless rules (both players):
//   • invisible (opacity 0) until it really plays — a NAS trailer: PLAYING and a first frame; YouTube: started 3 s
//     early and shown only once getCurrentTime() ≥ start + 3 with the state still PLAYING (polled every 250 ms), so its
//     title bar, spinner and the centred play/pause chrome (which lingers ~2–3 s, controls=0 too) never show — then a
//     600 ms crossfade;
//   • YouTube BUFFERING / PAUSED: hidden at once, shown again only after 3 s of continuous playing (the chrome comes
//     back after a stall); a NAS trailer fades out after > 800 ms of buffering or on pause;
//   • fades out ~2.5 s before the end (no end screen / "More videos"), on ENDED / error, and when focus moves, the
//     page changes or playback starts (the caller sets active = false / unmounts);
//   • a player that hasn't reached PLAYING within 4 s is given up silently (the still backdrop stays);
//   • no interaction: the frame is inert, aria-hidden, the iframe has tabindex -1 and pointer-events none; a transparent
//     shield above it takes clicks; it is cover-fitted and scaled 1.08 inside an overflow-hidden box, so letterboxing and
//     edge chrome never show.
// Sound (Settings → Preview sound, on by default): after the reveal, ramped over 400 ms, when the page has had a user
// activation (TVs: always); refused → muted, and the toggle stays so one click enables it (saved as the setting).
import { useEffect, useRef, useState } from 'react';
import type { CinemaSource, TitleSummary, TrailerRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { Art } from './art';

export type PreviewSrc = { kind: 'file'; url: string } | { kind: 'local' } | { kind: 'youtube'; key: string };

const REVEAL_TIMEOUT_MS = 4000;
const END_FADE_S = 2.5;
const BUFFER_GIVEUP_MS = 800;
/** YouTube starts here, hidden… */
export const YT_START_S = 3;
/** …and shows from here: ≥ 3 s of continuous playing first (its centred play/pause chrome fades only after ~2–3 s) */
export const YT_LEAD_S = 3;
export const YT_REVEAL_S = YT_START_S + YT_LEAD_S;
const YT_POLL_MS = 250;
/** preview sound is ramped in / out over 400 ms (to Settings → Preview volume, default 60) */
const SOUND_RAMP_MS = 400;

const reduceMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const lite = () => document.documentElement.classList.contains('glass-lite');
/** Fire TV / Android TV WebView: YouTube embeds play there even on the lite look */
const androidWebView = () => /\bwv\)|; wv\b|AFT\w|Android.*Version\/[\d.]+.*Chrome/i.test(navigator.userAgent);

export function previewsAllowed(enabled: boolean): boolean {
  return enabled && !reduceMotion();
}
export function youtubeAllowed(): boolean {
  return !lite() || androidWebView();
}

const trailerCache = new Map<string, Promise<TrailerRef | null>>();
/** the trailer for a title: on the summary already, or asked once from the BFF (GET /api/trailer, cached) */
export function trailerFor(source: CinemaSource, t: TitleSummary): Promise<TrailerRef | null> {
  if (t.trailer) return Promise.resolve(t.trailer);
  if (!source.getTrailer) return Promise.resolve(null);
  const k = `${t.kind}:${t.id}`;
  let p = trailerCache.get(k);
  if (!p) {
    p = source.getTrailer(t.kind, t.id).catch(() => null);
    trailerCache.set(k, p);
  }
  return p;
}

export async function resolvePreview(source: CinemaSource, t: TitleSummary): Promise<PreviewSrc | null> {
  if (t.preview) return { kind: 'file', url: t.preview };
  const tr = await trailerFor(source, t);
  if (!tr) return null;
  if (tr.kind === 'local') return { kind: 'local' };
  if (tr.kind === 'youtube' && tr.key && youtubeAllowed()) return { kind: 'youtube', key: tr.key };
  return null;
}

// ---------- YouTube IFrame API (loaded on the first dwell only) ----------
type YTPlayer = { mute(): void; unMute(): void; isMuted?(): boolean; setVolume?(v: number): void; playVideo(): void; getCurrentTime(): number; getDuration(): number; destroy(): void; getIframe?(): HTMLIFrameElement };
type YTNs = { Player: new (el: HTMLElement, o: unknown) => YTPlayer; PlayerState: { PLAYING: number; PAUSED: number; ENDED: number; BUFFERING: number } };
let ytLoad: Promise<YTNs> | null = null;
export function loadYouTubeApi(): Promise<YTNs> {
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

/** size a 16:9 player to cover the box (and a little more: letterbox and edge chrome stay outside) */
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
export function soundAllowedNow(): boolean {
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

/**
 * A preview layer for a title. Mount it with `active` once the dwell has passed; set `active` false (or unmount) to
 * fade it out. `onPlaying(true)` once it is visible (the hero / title page then offer the sound toggle).
 *
 * `sound`: the person wants sound (Settings → Preview sound, or the toggle). It is applied after the reveal, ramped in
 * over 400 ms (YouTube volume 60, a NAS trailer 0.6) — only when the page has had a user activation (or on a TV). If the
 * browser refuses (the player pauses, or stays muted), the preview carries on muted and `onSoundBlocked` is called so
 * the toggle stays on screen: one click on it is the activation that lets sound through.
 */
export function TrailerPreview({ t, active, sound = false, volume = 60, onPlaying, onSoundBlocked, onActivate, className = '', testId }: { t: TitleSummary; active: boolean; sound?: boolean; volume?: number; onPlaying?: (on: boolean) => void; onSoundBlocked?: () => void; onActivate?: () => void; className?: string; testId?: string }) {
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

  // resolve the source on activation only (no trailer lookups or YouTube script for titles merely passed over)
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void resolvePreview(source, t).then((s) => alive && (s ? setSrc(s) : setGone(true)));
    return () => {
      alive = false;
    };
  }, [active, t.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const out = () => setPhase((p) => (p === 'out' ? p : 'out'));
  useEffect(() => {
    if (!active) out();
  }, [active]);
  useEffect(() => {
    cb.current?.(phase === 'on');
    if (phase !== 'out') return;
    const k = setTimeout(() => setGone(true), 650);
    return () => clearTimeout(k);
  }, [phase]);
  useEffect(() => () => cb.current?.(false), []);

  // give up silently when nothing plays within 4 s (YouTube: within 4 s of its 3 s of hidden lead-in)
  useEffect(() => {
    if (!src || phase !== 'loading') return;
    const k = setTimeout(out, REVEAL_TIMEOUT_MS + (src.kind === 'youtube' ? YT_LEAD_S * 1000 : 0));
    return () => clearTimeout(k);
  }, [src, phase]);
  // hidden after a stall / pause and not back within 4 s: give up
  useEffect(() => {
    if (phase !== 'hidden') return;
    const k = setTimeout(out, REVEAL_TIMEOUT_MS + YT_LEAD_S * 1000);
    return () => clearTimeout(k);
  }, [phase]);

  // ---- sound: ramped in after the reveal, out when the preview leaves or sound is turned off
  const unmutedAt = useRef(0);
  const audible = useRef(false);
  /** the level the sound is at / ramping to (0–1); Settings → Preview volume */
  const target = Math.max(0, Math.min(100, volume)) / 100;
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
      stopRamp.current = ramp(0, targetRef.current, SOUND_RAMP_MS, setVol);
      // YouTube may keep the player muted without saying so: check once the ramp has run
      const k = setTimeout(() => {
        try {
          if (audible.current && yt.current?.isMuted?.()) blocked();
        } catch {
          /* gone */
        }
      }, SOUND_RAMP_MS + 300);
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
  useEffect(() => () => stopRamp.current?.(), []);
  /** a pause right after unmuting is the browser refusing sound, not the trailer pausing */
  const refusedSound = () => unmutedAt.current > 0 && Date.now() - unmutedAt.current < 1500;

  // ---- <video>: the mock's file or a NAS trailer through the stream proxy
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!src || src.kind === 'youtube') return;
    if (src.kind === 'file') return setVideoUrl(src.url);
    let alive = true;
    let hls: { destroy(): void } | null = null;
    void source
      .startPlayback(t.id, { extra: 'trailer', maxBitrateMbps: 12 })
      .then(async (s) => {
        if (!alive || !video.current) return;
        const v = video.current;
        if (s.protocol === 'hls' && !v.canPlayType('application/vnd.apple.mpegurl')) {
          const { default: Hls } = await import('hls.js');
          if (!alive) return;
          if (!Hls.isSupported()) return out();
          const h = new Hls({ maxBufferLength: 10, capLevelToPlayerSize: true });
          h.loadSource(s.url);
          h.attachMedia(v);
          hls = h;
        } else setVideoUrl(s.url);
      })
      .catch(out);
    return () => {
      alive = false;
      hls?.destroy();
    };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  const onVideoTime = () => {
    const v = video.current;
    if (!v) return;
    if (phase === 'loading' && !v.paused && v.currentTime > 0.05) setPhase('on');
    if (v.duration && isFinite(v.duration) && v.duration - v.currentTime < END_FADE_S) out();
  };
  const buffering = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(buffering.current), []);

  // ---- YouTube: the IFrame API on youtube-nocookie
  const ytHost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!src || src.kind !== 'youtube') return;
    let alive = true;
    let poll: ReturnType<typeof setInterval> | undefined;
    loadYouTubeApi()
      .then((YT) => {
        if (!alive || !ytHost.current || !box.current) return;
        const host = document.createElement('div');
        ytHost.current.appendChild(host);
        /**
         * Media time from which 3 s of continuous PLAYING are needed before the frame may show: YouTube's centred
         * play/pause chrome stays up ~2–3 s after playback starts (controls=0 too) and comes back after every stall.
         */
        let revealAt = YT_REVEAL_S;
        let playing = false;
        const p = new YT.Player(host, {
          host: 'https://www.youtube-nocookie.com',
          videoId: src.key,
          width: '100%',
          height: '100%',
          // starts 3 s early, hidden: the visible part begins at YT_REVEAL_S, past the chrome
          playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, mute: 1, start: YT_START_S, modestbranding: 1, cc_load_policy: 0, origin: location.origin },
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
              e.target.mute();
              e.target.playVideo();
            },
            onStateChange: (e: { data: number }) => {
              if (e.data === YT.PlayerState.PLAYING) {
                if (!playing) {
                  playing = true;
                  // (re)start the count: 3 s of playing from here, and never before the planned reveal point
                  let cur = YT_START_S;
                  try {
                    cur = p.getCurrentTime();
                  } catch {
                    /* not ready */
                  }
                  revealAt = Math.max(YT_REVEAL_S, cur + YT_LEAD_S);
                }
                clearInterval(poll);
                poll = setInterval(() => {
                  if (!playing) return;
                  const cur = p.getCurrentTime();
                  if (cur >= revealAt) setPhase((ph) => (ph === 'loading' || ph === 'hidden' ? 'on' : ph));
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
                // gone at once; it comes back only after 3 s of continuous playing again
                setPhase((ph) => (ph === 'on' ? 'hidden' : ph));
              } else if (e.data === YT.PlayerState.ENDED) out();
            },
            onError: out,
          },
        });
        yt.current = p;
      })
      .catch(out);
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
    <div ref={box} className={`trailer-preview ${className} tp-${phase}`} aria-hidden="true" data-testid={testId} data-phase={phase} data-kind={src.kind}>
      {/* inert: nothing in the player can take focus or pointer input (Chromium ≥ 102; older engines rely on tabindex -1
          and pointer-events: none on the player) */}
      <div className="tp-player" {...({ inert: '' } as Record<string, string>)}>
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
            tabIndex={-1}
            onTimeUpdate={onVideoTime}
            onPlaying={() => clearTimeout(buffering.current)}
            onWaiting={() => {
              clearTimeout(buffering.current);
              buffering.current = setTimeout(out, BUFFER_GIVEUP_MS);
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
            onError={out}
          />
        )}
      </div>
      {/* our own transparent layer above the player: it takes the clicks (the player never does) */}
      <div className="tp-shield" onClick={onActivate} data-testid={testId ? `${testId}-shield` : undefined} />
    </div>
  );
}

// ---------- preview sound (hero, title page) ----------
/**
 * The sound toggle's state: on when Settings → Preview sound is on and the browser hasn't refused it for this preview.
 * A click on the toggle is saved as the setting (and is itself the user activation that lets sound through).
 */
export function usePreviewSound(resetKey: unknown): { sound: boolean; toggle: () => void; onBlocked: () => void; volume: number; setVolume: (v: number) => void } {
  const { settings, setSettings } = useApp();
  const [refused, setRefused] = useState(false);
  useEffect(() => setRefused(false), [resetKey]);
  const sound = settings.previewSound && !refused;
  return {
    sound,
    toggle: () => {
      setRefused(false);
      setSettings({ ...settings, previewSound: !sound });
    },
    onBlocked: () => setRefused(true),
    volume: settings.previewVolume ?? 60,
    // moving the slider is a choice for sound: it turns Preview sound on (and is the activation that allows it)
    setVolume: (v: number) => {
      setRefused(false);
      setSettings({ ...settings, previewVolume: v, previewSound: v > 0 ? true : settings.previewSound });
    },
  };
}

// ---------- focus dwell (hero, title page) ----------
/** true once focus (D-pad) or the pointer has stayed inside `root` for `ms`; false as soon as it leaves */
export function useFocusDwell(root: { current: HTMLElement | null }, ms: number, enabled: boolean): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!enabled) return setOn(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inside = false;
    let hover = false;
    const check = () => {
      const el = root.current;
      const now = !!el && (hover || !!el.querySelector('[data-focused="true"]'));
      if (now === inside) return;
      inside = now;
      clearTimeout(timer);
      if (now) timer = setTimeout(() => setOn(true), ms);
      else setOn(false);
    };
    const onKey = () => requestAnimationFrame(check);
    const el = root.current;
    const enter = () => ((hover = true), check());
    const leave = () => ((hover = false), check());
    window.addEventListener('keydown', onKey, true);
    el?.addEventListener('pointerenter', enter);
    el?.addEventListener('pointerleave', leave);
    // initial focus lands a moment after mount
    const first = setTimeout(check, 120);
    return () => {
      clearTimeout(timer);
      clearTimeout(first);
      window.removeEventListener('keydown', onKey, true);
      el?.removeEventListener('pointerenter', enter);
      el?.removeEventListener('pointerleave', leave);
    };
  }, [enabled, ms]); // eslint-disable-line react-hooks/exhaustive-deps
  return on;
}

// ---------- expanded-tile preview (Netflix / Apple TV): the focused card grows into a 16:9 panel ----------
type Tile = { t: TitleSummary; el: HTMLElement; since: number; byFocus: boolean };
let tileNow: Tile | null = null;
let tilePending: string | null = null;
/** the pending dwell came from focus (D-pad / Tab): the scroll that focus causes must not cancel it */
let tilePendingFocus = false;
let tileTimer: ReturnType<typeof setTimeout> | undefined;
const tileSubs = new Set<(x: Tile | null) => void>();
export const TILE_DWELL_MS = 2200;
/** tile previews get sound (when Preview sound is on) only after the card has had focus this long (Apple TV) */
export const TILE_SOUND_MS = 2000;
/** where the card was when its panel opened */
let tileAt: { top: number; left: number } | null = null;
const emitTile = (x: Tile | null) => {
  tileNow = x;
  tileAt = x ? (({ top, left }) => ({ top, left }))(x.el.getBoundingClientRect()) : null;
  tileSubs.forEach((f) => f(x));
};
/** a card got focus / the pointer: after a dwell it expands into the preview panel */
export function tileDwell(el: HTMLElement | null, t: TitleSummary, byFocus = false): void {
  if (!el) return;
  // the browser's synthetic pointermove after a scroll (the mouse resting while the D-pad scrolls the rows) is not a
  // hover: it must not replace the focused card's dwell
  if (!byFocus && !pointerReallyMoved) return;
  if (tileNow?.t.id === t.id || tilePending === t.id) return;
  tileHide();
  tilePending = t.id;
  tilePendingFocus = byFocus;
  const since = Date.now();
  tileTimer = setTimeout(() => {
    tilePending = null;
    if (el.isConnected) emitTile({ t, el, since, byFocus });
  }, TILE_DWELL_MS);
}
export function tileHide(): void {
  clearTimeout(tileTimer);
  tilePending = null;
  tilePendingFocus = false;
  if (tileNow) emitTile(null);
}
/**
 * The pointer left a card: ends a hover dwell / panel, never one that keyboard / D-pad focus opened (a resting mouse
 * gets enter / leave events as the rows scroll under it)
 */
export function tilePointerLeave(): void {
  if (tileNow ? tileNow.byFocus : tilePending && tilePendingFocus) return;
  tileHide();
}
/**
 * A scroll closes an open panel when its card really moved (the person scrolled) — not for the small scroll-anchoring
 * nudges while lazy rows load around it; it cancels a pending pointer dwell (the card moved under the mouse), never
 * a focus dwell (focus itself scrolled the row into view).
 */
function tileScroll(): void {
  if (tilePending && tilePendingFocus && !tileNow) return;
  if (tileNow && tileAt) {
    const r = tileNow.el.getBoundingClientRect();
    if (tileNow.el.isConnected && Math.abs(r.top - tileAt.top) < 24 && Math.abs(r.left - tileAt.left) < 24) return;
  }
  tileHide();
}
let lastPointer = { x: -1, y: -1 };
let pointerReallyMoved = false;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointermove',
    (e) => {
      pointerReallyMoved = e.clientX !== lastPointer.x || e.clientY !== lastPointer.y;
      lastPointer = { x: e.clientX, y: e.clientY };
    },
    { capture: true, passive: true },
  );
}
if (typeof window !== 'undefined') {
  // any key, scroll, page change or click ends the panel at once (the move it caused proceeds as usual)
  window.addEventListener('keydown', tileHide, true);
  window.addEventListener('scroll', tileScroll, { capture: true, passive: true });
  window.addEventListener('pointerdown', tileHide, true);
  window.addEventListener('popstate', tileHide);
}

/** The panel layer (one per app; App's Shell mounts it). */
export function TilePreviewLayer() {
  const { settings, source } = useApp();
  const [tile, setTile] = useState<Tile | null>(tileNow);
  // sound only after 2 s of focus on the card; any key / pointer ends the panel (and ramps the sound out)
  const [tileSound, setTileSound] = useState(false);
  useEffect(() => {
    setTileSound(false);
    if (!tile || !settings.previewSound) return;
    const k = setTimeout(() => setTileSound(true), Math.max(0, TILE_SOUND_MS - (Date.now() - tile.since)));
    return () => clearTimeout(k);
  }, [tile, settings.previewSound]);
  const [shown, setShown] = useState<Tile | null>(null);
  const [ok, setOk] = useState(false);
  useEffect(() => {
    tileSubs.add(setTile);
    return () => void tileSubs.delete(setTile);
  }, []);
  useEffect(() => {
    if (tile) {
      setShown(tile);
      // glass-lite (TVs): only when there is a NAS trailer to show; full glass: the panel opens with its still at once
      if (!lite()) return setOk(true);
      let alive = true;
      setOk(false);
      void resolvePreview(source, tile.t).then((s) => alive && setOk(!!s));
      return () => {
        alive = false;
      };
    }
    // the panel fades in 220 ms; it stays mounted (invisible) a little longer so the sound ramps out (400 ms)
    const k = setTimeout(() => setShown(null), 450);
    return () => clearTimeout(k);
  }, [tile]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown || !previewsAllowed(settings.autoplayPreviews) || (!ok && !!tile)) return null;
  const art = (shown.el.querySelector('.fx-lift') ?? shown.el) as HTMLElement;
  const r = art.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(vw - 32, Math.max(r.width * 1.9, Math.min(560, vw * 0.3)));
  const h = (w * 9) / 16 + 92;
  const left = Math.max(16, Math.min(vw - w - 16, r.left + r.width / 2 - w / 2));
  const top = Math.max(16, Math.min(vh - h - 16, r.top + r.height / 2 - h / 2));
  // grows out of the card: starts at the card's scale and position, settles at 1 (compositor-only)
  const s0 = Math.min(1, r.width / w);
  const origin = `${r.left + r.width / 2 - left}px ${r.top + r.height / 2 - top}px`;
  const t = shown.t;
  const meta = [t.year || null, t.genres.slice(0, 2).join(' · ') || null, t.cert ?? null].filter(Boolean).join(' · ');
  return (
    <div className={`tile-preview${tile ? ' in' : ' out'}`} style={{ left, top, width: w, transformOrigin: origin, ['--s0' as string]: String(s0) }} aria-hidden="true" data-testid="tile-preview">
      <div className="tile-preview-media">
        <Art image={t.backdrop} eager className="tile-still" />
        <TrailerPreview t={t} active={!!tile} sound={tileSound && !!tile} volume={settings.previewVolume} className="tile-trailer" testId="tile-trailer" />
      </div>
      <div className="tile-preview-text">
        <span className="tile-preview-title">{t.title}</span>
        {meta && <span className="tile-preview-meta">{meta}</span>}
      </div>
    </div>
  );
}
