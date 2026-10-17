// Round 9: trailer previews (Netflix / Hulu / Apple TV app style) — muted, seamless, nothing to click.
//
// Source order: the mock's local preview file → a Jellyfin local trailer on the NAS (our own <video>, through the
// BFF's stream proxy) → TMDB's YouTube trailer (youtube-nocookie IFrame API). YouTube is never loaded before the dwell,
// never on glass-lite TVs except Fire TV / Android WebView, and never with reduced motion or "Autoplay previews" off.
//
// Seamless rules (both players):
//   • invisible (opacity 0) until the player reports PLAYING and a first frame has rendered — YouTube's title bar,
//     spinner and "tap to unmute" never show — then a 600 ms crossfade;
//   • fades out ~2.5 s before the end (no end screen / "More videos"), on PAUSED / ENDED / error, after > 800 ms of
//     BUFFERING, and when focus moves, the page changes or playback starts (the caller sets active = false / unmounts);
//   • a player that hasn't reached PLAYING within 4 s is given up silently (the still backdrop stays);
//   • no interaction: the frame is inert, aria-hidden, the iframe has tabindex -1 and pointer-events none; a transparent
//     shield above it takes clicks; it is cover-fitted and scaled 1.05 inside an overflow-hidden box, so letterboxing and
//     edge chrome never show. Sound is our own toggle (mute / unMute through the API).
import { useEffect, useRef, useState } from 'react';
import type { CinemaSource, TitleSummary, TrailerRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { Art } from './art';

export type PreviewSrc = { kind: 'file'; url: string } | { kind: 'local' } | { kind: 'youtube'; key: string };

const REVEAL_TIMEOUT_MS = 4000;
const END_FADE_S = 2.5;
const BUFFER_GIVEUP_MS = 800;
export const YT_START_S = 6;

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
type YTPlayer = { mute(): void; unMute(): void; playVideo(): void; getCurrentTime(): number; getDuration(): number; destroy(): void; getIframe?(): HTMLIFrameElement };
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

type Phase = 'loading' | 'on' | 'out';

/**
 * A preview layer for a title. Mount it with `active` once the dwell has passed; set `active` false (or unmount) to
 * fade it out. `onPlaying(true)` once it is visible (the hero then offers its sound toggle).
 */
export function TrailerPreview({ t, active, muted = true, onPlaying, onActivate, className = '', testId }: { t: TitleSummary; active: boolean; muted?: boolean; onPlaying?: (on: boolean) => void; onActivate?: () => void; className?: string; testId?: string }) {
  const { source } = useApp();
  const [src, setSrc] = useState<PreviewSrc | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [gone, setGone] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const yt = useRef<YTPlayer | null>(null);
  const cb = useRef(onPlaying);
  cb.current = onPlaying;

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

  // give up silently when nothing plays within 4 s
  useEffect(() => {
    if (!src || phase !== 'loading') return;
    const k = setTimeout(out, REVEAL_TIMEOUT_MS);
    return () => clearTimeout(k);
  }, [src, phase]);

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
  useEffect(() => {
    const v = video.current;
    if (v) v.muted = muted;
  }, [muted, phase]);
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
    let buf: ReturnType<typeof setTimeout> | undefined;
    loadYouTubeApi()
      .then((YT) => {
        if (!alive || !ytHost.current || !box.current) return;
        const host = document.createElement('div');
        ytHost.current.appendChild(host);
        let firstAt = -1;
        const p = new YT.Player(host, {
          host: 'https://www.youtube-nocookie.com',
          videoId: src.key,
          width: '100%',
          height: '100%',
          playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, mute: 1, start: YT_START_S, modestbranding: 1, cc_load_policy: 0, origin: location.origin },
          events: {
            onReady: (e: { target: YTPlayer }) => {
              const f = e.target.getIframe?.();
              if (f) {
                f.setAttribute('tabindex', '-1');
                f.setAttribute('aria-hidden', 'true');
                f.setAttribute('title', '');
                f.style.pointerEvents = 'none';
                f.setAttribute('allow', 'autoplay; encrypted-media');
                if (box.current) cover(box.current, f);
              }
              e.target.mute();
              e.target.playVideo();
            },
            onStateChange: (e: { data: number }) => {
              clearTimeout(buf);
              if (e.data === YT.PlayerState.PLAYING) {
                // reveal only once a frame has really advanced (YouTube reports PLAYING a beat before pixels arrive)
                clearInterval(poll);
                poll = setInterval(() => {
                  const cur = p.getCurrentTime();
                  if (firstAt < 0) firstAt = cur;
                  else if (cur - firstAt > 0.15) setPhase((ph) => (ph === 'loading' ? 'on' : ph));
                  const d = p.getDuration();
                  if (d && d - cur < END_FADE_S) out();
                }, 100);
              } else if (e.data === YT.PlayerState.BUFFERING) {
                buf = setTimeout(out, BUFFER_GIVEUP_MS);
              } else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED) out();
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
      clearTimeout(buf);
      try {
        yt.current?.destroy();
      } catch {
        /* already gone */
      }
      yt.current = null;
    };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const p = yt.current;
    if (!p) return;
    try {
      if (muted) p.mute();
      else p.unMute();
    } catch {
      /* not ready */
    }
  }, [muted, phase]);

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
            onPause={() => phase === 'on' && out()}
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
type Tile = { t: TitleSummary; el: HTMLElement };
let tileNow: Tile | null = null;
let tilePending: string | null = null;
let tileTimer: ReturnType<typeof setTimeout> | undefined;
const tileSubs = new Set<(x: Tile | null) => void>();
export const TILE_DWELL_MS = 2200;
const emitTile = (x: Tile | null) => {
  tileNow = x;
  tileSubs.forEach((f) => f(x));
};
/** a card got focus / the pointer: after a dwell it expands into the preview panel */
export function tileDwell(el: HTMLElement | null, t: TitleSummary): void {
  if (!el) return;
  if (tileNow?.t.id === t.id || tilePending === t.id) return;
  tileHide();
  tilePending = t.id;
  tileTimer = setTimeout(() => {
    tilePending = null;
    if (el.isConnected) emitTile({ t, el });
  }, TILE_DWELL_MS);
}
export function tileHide(): void {
  clearTimeout(tileTimer);
  tilePending = null;
  if (tileNow) emitTile(null);
}
if (typeof window !== 'undefined') {
  // any key, scroll, page change or click ends the panel at once (the move it caused proceeds as usual)
  window.addEventListener('keydown', tileHide, true);
  window.addEventListener('scroll', tileHide, { capture: true, passive: true });
  window.addEventListener('pointerdown', tileHide, true);
  window.addEventListener('popstate', tileHide);
}

/** The panel layer (one per app; App's Shell mounts it). */
export function TilePreviewLayer() {
  const { settings, source } = useApp();
  const [tile, setTile] = useState<Tile | null>(tileNow);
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
    const k = setTimeout(() => setShown(null), 220);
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
        <TrailerPreview t={t} active={!!tile} className="tile-trailer" testId="tile-trailer" />
      </div>
      <div className="tile-preview-text">
        <span className="tile-preview-title">{t.title}</span>
        {meta && <span className="tile-preview-meta">{meta}</span>}
      </div>
    </div>
  );
}
