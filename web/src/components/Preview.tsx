// Trailer previews (Netflix / Hulu / Apple TV app style) — muted, seamless, nothing to click.
//
// Round 11 rebuild ("previews don't work consistently… way too long until they pop up, or they don't"):
//
// Source order: the mock's local preview file → a Jellyfin local trailer on the NAS (our own <video> through /api/play,
// flagged `preview` so it never counts as a screen) → the SERVER-DIRECT clip (GET /api/preview/:kind/:id: the BFF
// resolves the YouTube trailer with yt-dlp and copy-muxes a 60 s fragmented MP4 — a native <video muted playsinline>,
// no YouTube UI at all, works on Tizen / webOS / Fire TV) → the YouTube IFrame only when the server says "not ready yet"
// (that ask also starts the server's resolution, so the next time is direct). YouTube is never loaded on glass-lite
// TVs except Fire TV / Android WebView, never with reduced motion or "Autoplay previews" off.
//
// Timing (Netflix tech blog: the player is created and pre-buffered during the expand; NN/g / Baymard hover intent):
//   • web hover cards: 150 ms hover intent → the preview status is fetched; 400 ms stationary hover → the panel
//     expands and the player is created at once;
//   • TV / keyboard focus: 600 ms settled focus → status + server pre-buffer; 1.2 s → the panel;
//   • hero: 1.8 s after it shows (mouse hover and D-pad focus both count; stops when focus moves into the rows, when it
//     scrolls off-screen or the tab is hidden, and comes back when you return);
//   • title page: 1 s (at once, continuing from the same moment, when it was opened from a playing preview);
//   • reveal on the first decoded frame (`playing` + requestVideoFrameCallback / timeupdate > 0) with a 350 ms
//     crossfade; given up silently (back to the artwork, console.debug) when nothing shows within 2.5 s (TVs 4 s);
//   • the YouTube fallback starts 8 s in (past the studio logos), is cropped (scale 1.25: its title bar and logo fall
//     outside the box), pointer-events none, and is shown only after ≥ 1.5 s of continuous PLAYING.
// Sound (Settings → Preview sound, on by default): after the reveal, ramped over 400 ms, when the page has had a user
// activation (TVs: always); refused → muted, and the toggle stays so one click enables it (saved as the setting).
import { DWELL_POLL_MS } from './focusDwell';
import { constrainedNetwork } from '../app/netinfo';
import { pageVolumeControl, previewLevel, soundTogglePatch, TV_VOLUME_SCALE } from './previewGain';
import { detectBars, fillTransform, type Bars } from '../../../shared/letterbox';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CinemaSource, PreviewStatus, TitleSummary, TrailerRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { load } from '../data/store';
import { PLAYER_VOLUME_KEY, playbackVolume, resolvePreviewVolume } from '../../../shared/previewVolume';
import { Art } from './art';
import { attachStream, needsHlsJs } from '../player/hls';
import { inputIsTouch } from '../nav/railReveal';
import { noteVp9Failed, previewWant, vp9DecodeFailed, vp9Reason, type PreviewSurface } from './previewQuality';
import { sendClientLog } from '../app/crumbs';
import { nativePreviewOn, pvHole, pvPlay, pvStop, pvVolume, type PvEvent, type PvStats } from '../native/nativePreview';

/** the zoom the last trailer needed: a new clip starts with it already applied, so no zoom is ever seen happening */

export type PreviewSrc = { kind: 'file'; url: string } | { kind: 'local' } | { kind: 'direct'; url: string; startSec: number; height: number; clipSec: number; codec?: 'avc1' | 'vp09'; bars?: Bars; endSec?: number } | { kind: 'youtube'; key: string };

// ---------- timing (ms unless noted) ----------
/** a pointer resting this long on a card starts fetching its preview status */
const HOVER_INTENT_MS = 150;
/** stationary hover before a card expands into its preview panel (web) */
const TILE_HOVER_MS = 400;
/** settled D-pad / keyboard focus before the panel (TV) … */
const TILE_FOCUS_MS = 1200;
/** … with the status fetched and the server pre-buffering the clip from here */
const TILE_PREBUFFER_MS = 600;
/** tile previews get sound (when Preview sound is on) only after the card has had focus this long (Apple TV) */
const TILE_SOUND_MS = 2000;
/** the hero's preview starts this long after the hero shows */
export const HERO_DELAY_MS = 1800;
/** … and this long after focus / the pointer comes back to it */
export const HERO_RETURN_MS = 1200;
/** the title page's preview */
export const TITLE_DELAY_MS = 1000;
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
/** failed trailer lookups are asked again after this (never cached for the session) */
const TRAILER_RETRY_MS = 60_000;
let fitCanvas: HTMLCanvasElement | undefined;
const END_FADE_S = 2.5;
const BUFFER_GIVEUP_MS = 1200;
const YT_POLL_MS = 250;
/** preview sound is ramped in / out over 400 ms (to Settings → Preview volume, default 60) */
const SOUND_RAMP_MS = 400;
/** a gentle fade IN (never a pop at the person's playback level): 900 ms; out stays at 400 ms */
export const SOUND_FADE_IN_MS = 900;

const reduceMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const lite = () => document.documentElement.classList.contains('glass-lite');
const tvLike = () => /Tizen|Web0S|webOS/i.test(navigator.userAgent) || document.documentElement.classList.contains('layout-tv');
/** Fire TV / Android TV WebView: YouTube embeds play there even on the lite look */
const androidWebView = () => /\bwv\)|; wv\b|AFT\w|Android.*Version\/[\d.]+.*Chrome/i.test(navigator.userAgent);
const debug = (msg: string, detail?: Record<string, unknown>) => {
  try {
    console.debug(`[preview] ${msg}`, detail ?? '');
  } catch {
    /* no console */
  }
};

export function previewsAllowed(enabled: boolean): boolean {
  // batch 9: no autoplay trailers on Save-Data / cellular / 2G-3G links (a hero trailer is ~700 KB the art and data would have to share the link with)
  return enabled && !reduceMotion() && !constrainedNetwork();
}
function youtubeAllowed(): boolean {
  // Fire TV / Android TV WebView: the YouTube iframe plays sound but shows no picture there; only the server-cut clip (a plain <video>) is used
  if (nativeTv()) return false;
  return !lite() || androidWebView();
}
/** an engine whose <video> frames can't be drawn onto a canvas (Android web views: the frame lives in a GPU-only image) */
const noFrameRead = (): boolean => nativeTv() || (typeof navigator !== 'undefined' && /; wv\)/.test(navigator.userAgent));
/** the Fire TV / Android TV app's WebView (the app adds `native-tv` to <html>; the UA names Fire TV models "AFT…") */
const nativeTv = (): boolean => typeof document !== 'undefined' && (document.documentElement.classList.contains('native-tv') || /AFT\w|evsiuCinemaTV/.test(navigator.userAgent));
export { TV_VOLUME_SCALE, previewLevel };

// ---------- lookups (cached; failures retried after 60 s) ----------
const trailerCache = new Map<string, { p: Promise<TrailerRef | null>; at: number; failed: boolean; empty?: boolean }>();
/** the trailer for a title: on the summary already, or asked from the BFF (GET /api/trailer; an error is retried after 60 s) */
function trailerFor(source: CinemaSource, t: TitleSummary): Promise<TrailerRef | null> {
  if (t.trailer) return Promise.resolve(t.trailer);
  if (!source.getTrailer) return Promise.resolve(null);
  const k = `${t.kind}:${t.id}`;
  const hit = trailerCache.get(k);
  // "none yet" is asked again after 10 minutes: an unreleased film's trailer can land any day
  if (hit && !(hit.failed && Date.now() - hit.at > TRAILER_RETRY_MS) && !(hit.empty && Date.now() - hit.at > 600_000)) return hit.p;
  const e: { p: Promise<TrailerRef | null>; at: number; failed: boolean; empty?: boolean } = { p: Promise.resolve<TrailerRef | null>(null), at: Date.now(), failed: false };
  e.p = source.getTrailer(t.kind, t.id).then((r) => ((e.empty = !r), r)).catch((err) => {
    e.failed = true;
    debug('trailer lookup failed (retried after 60 s)', { id: t.id, error: (err as Error)?.message });
    return null;
  });
  trailerCache.set(k, e);
  return e.p;
}

const statusCache = new Map<string, { p: Promise<PreviewStatus | null>; at: number; ready?: boolean; prebuffer: boolean }>();
/** the server-direct clip's status: a ready answer is reused for 60 s, a not-ready one for 3 s (the server is resolving).
 *  Per surface: a tile panel and the full-width hero / title backdrop get different rungs (previewQuality.ts). */
function previewStatusFor(source: CinemaSource, t: TitleSummary, prebuffer = false, surface: PreviewSurface = 'full'): Promise<PreviewStatus | null> {
  if (!source.getPreviewStatus) return Promise.resolve(null);
  const ask = source.getPreviewStatus.bind(source);
  const k = `${t.kind}:${t.id}:${surface}`;
  const hit = statusCache.get(k);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && (hit.ready === undefined || (hit.ready ? age < 60_000 : age < 3000)) && (!prebuffer || hit.prebuffer || hit.ready === false)) return hit.p;
  const e: { p: Promise<PreviewStatus | null>; at: number; ready?: boolean; prebuffer: boolean } = { p: Promise.resolve(null), at: Date.now(), prebuffer };
  e.p = previewWant(surface).then((w) => ask(t.kind, t.id, { prebuffer, need: w.need, vp9: w.vp9, native: w.native })).then(
    (st) => ((e.ready = !!st?.ready), st),
    (err) => {
      e.ready = false;
      debug('preview status failed', { id: t.id, error: (err as Error)?.message });
      return null;
    },
  );
  statusCache.set(k, e);
  if (statusCache.size > 500) statusCache.delete(statusCache.keys().next().value as string);
  return e.p;
}

let previewReports = 0;
/** the clip's picture end (s), asked again past the status cache: the server measures it once a clip is complete */
async function freshEnd(source: CinemaSource, t: TitleSummary, surface: PreviewSurface): Promise<number | undefined> {
  statusCache.delete(`${t.kind}:${t.id}:${surface}`);
  const st = await previewStatusFor(source, t, false, surface).catch(() => null);
  return st?.ready && typeof st.endSec === 'number' ? st.endSec : undefined;
}

/** what plays for this title, in the source order above (null: nothing — the artwork stays) */
async function resolvePreview(source: CinemaSource, t: TitleSummary, prebuffer = false, surface: PreviewSurface = 'full'): Promise<PreviewSrc | null> {
  if (t.preview) return { kind: 'file', url: t.preview };
  if (t.trailer?.kind === 'local') return { kind: 'local' };
  let st = await previewStatusFor(source, t, prebuffer, surface);
  // the server is still cutting this title's clip: give it a few seconds before falling back to the YouTube frame (whose
  // buffering / title chrome is what showed as a flicker, and which plays nowhere the YouTube site is blocked)
  for (let i = 0; i < (nativeTv() ? 6 : 3) && st && !st.ready && st.state === 'pending' && st.kind === 'youtube'; i++) {
    await new Promise((r) => setTimeout(r, 2200));
    st = await previewStatusFor(source, t, true, surface);
  }
  if (st) {
    if (st.kind === 'local') return { kind: 'local' };
    if (st.kind === 'none') return null;
    if (st.ready && st.url) return { kind: 'direct', url: st.url, startSec: st.startSec ?? 0, height: st.height ?? 0, clipSec: st.clipSec ?? 60, codec: st.codec, bars: st.bars, endSec: st.endSec };
  }
  // not ready on the server (or an older server / the mock): the trailer itself
  const tr = await trailerFor(source, t);
  if (!tr) return null;
  if (tr.kind === 'local') return { kind: 'local' };
  if (tr.kind === 'youtube' && tr.key && youtubeAllowed()) return { kind: 'youtube', key: tr.key };
  return null;
}
/** hover intent / settled focus: warm the caches so the decision is ready when the player is created */
export function prefetchPreview(source: CinemaSource | null, t: TitleSummary, prebuffer = false, surface: PreviewSurface = 'full'): void {
  if (!source) return;
  // the Fire TV app plays the hero / title backdrop in its own player: warm that clip, not the page's
  void resolvePreview(source, t, prebuffer, surface === 'full' && nativePreviewOn() ? 'native' : surface).catch(() => null);
}

// ---------- where a preview was (the title page continues from the same moment) ----------
const positions = new Map<string, { pos: number; at: number }>();
/** the trailer time (s) a preview of this title showed within the last `withinMs` */
export function previewPosition(id: string, withinMs = 15_000): number | undefined {
  const p = positions.get(id);
  return p && Date.now() - p.at < withinMs ? p.pos : undefined;
}
const notePosition = (id: string, pos: number) => {
  if (!(pos > 0) || !isFinite(pos)) return;
  positions.set(id, { pos, at: Date.now() });
  if (positions.size > 200) positions.delete(positions.keys().next().value as string);
};

// ---------- YouTube IFrame API (fallback only; loaded on first use) ----------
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

type PreviewProps = {
  t: TitleSummary;
  active: boolean;
  sound?: boolean;
  volume?: number;
  onPlaying?: (on: boolean) => void;
  onSoundBlocked?: () => void;
  onActivate?: () => void;
  className?: string;
  testId?: string;
};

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
      const el = video.current;
      if (el) {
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
      try {
        yt.current?.mute();
      } catch {
        /* not ready / destroyed */
      }
    },
    [],
  );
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

// ---------- preview sound (hero, title page) ----------
/**
 * The sound toggle's state: on when Settings → Preview sound is on and the browser hasn't refused it for this preview.
 * A click on the toggle is saved as the setting (and is itself the user activation that lets sound through).
 */
/**
 * The slider position previews play at (0-100): by default the player's own saved volume (the same persisted value, shared/previewVolume.ts),
 * or the custom Settings level (never above it). Re-read on every render: the player may have changed it since.
 */
export function usePreviewVolume(): number {
  const { settings } = useApp();
  return resolvePreviewVolume(settings.previewVolumeMode, settings.previewVolume, playbackVolume(load(PLAYER_VOLUME_KEY, null), pageVolumeControl()));
}

export function usePreviewSound(resetKey: unknown): { sound: boolean; toggle: () => void; onBlocked: () => void; volume: number; setVolume: (v: number) => void } {
  const { settings, setSettings } = useApp();
  const [refused, setRefused] = useState(false);
  useEffect(() => setRefused(false), [resetKey]);
  const sound = settings.previewSound && !refused;
  const volume = usePreviewVolume();
  return {
    sound,
    toggle: () => {
      setRefused(false);
      setSettings({ ...settings, ...soundTogglePatch(sound, volume) });
    },
    onBlocked: () => setRefused(true),
    volume,
    // moving the slider is a choice for sound: it turns Preview sound on (and is the activation that allows it)
    setVolume: (v: number) => {
      setRefused(false);
      setSettings({ ...settings, previewVolume: v, previewVolumeMode: 'custom', previewSound: v > 0 ? true : settings.previewSound });
    },
  };
}

// ---------- focus dwell (title page) ----------
/** true once focus (D-pad) or the pointer has stayed inside `root` for `ms`; false as soon as it leaves */
export function useFocusDwell(root: { current: HTMLElement | null }, ms: number, enabled: boolean): boolean {
  const [on, setOn] = useState(false);
  const msRef = useRef(ms);
  msRef.current = ms;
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
      if (now) timer = setTimeout(() => setOn(true), msRef.current);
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
    // focus can land later than that (the page data arrives after mount): re-check on every focus change, and poll slowly for the
    // first seconds only (a page left open used to run this query twice a second for as long as it stayed open)
    document.addEventListener('focusin', onKey, true);
    const poll = setInterval(check, 500);
    const pollEnd = setTimeout(() => clearInterval(poll), DWELL_POLL_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(pollEnd);
      document.removeEventListener('focusin', onKey, true);
      clearTimeout(timer);
      clearTimeout(first);
      window.removeEventListener('keydown', onKey, true);
      el?.removeEventListener('pointerenter', enter);
      el?.removeEventListener('pointerleave', leave);
    };
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return on;
}

// ---------- expanded-tile preview (Netflix / Apple TV): the focused card grows into a 16:9 panel ----------
type Tile = { t: TitleSummary; el: HTMLElement; since: number; byFocus: boolean };
let tileNow: Tile | null = null;
let tilePending: string | null = null;
/** the pending dwell came from focus (D-pad / Tab): the scroll that focus causes must not cancel it */
let tilePendingFocus = false;
let tileTimer: ReturnType<typeof setTimeout> | undefined;
/** the card of the pending dwell and where it was (a scroll that didn't move it doesn't cancel the hover) */
let tilePendingAt: { el: HTMLElement; top: number; left: number } | null = null;
/** where the pointer was when the pending hover dwell (re)started */
let tilePendingPtr: { x: number; y: number } | null = null;
/** pointer travel (px) that restarts a hover dwell: 400 ms means 400 ms at rest */
const HOVER_SLOP_PX = 6;
let tileIntent: ReturnType<typeof setTimeout> | undefined;
/** the app's data source (TilePreviewLayer registers it): hover intent prefetches the preview decision */
let tileSource: CinemaSource | null = null;
const tileSubs = new Set<(x: Tile | null) => void>();
/** where the card was when its panel opened */
let tileAt: { top: number; left: number } | null = null;
const emitTile = (x: Tile | null) => {
  tileNow = x;
  tileAt = x ? (({ top, left }) => ({ top, left }))(x.el.getBoundingClientRect()) : null;
  tileSubs.forEach((f) => f(x));
};
/**
 * A card got focus / the pointer: hover intent (150 ms; focus 600 ms + server pre-buffer) fetches the preview
 * decision, then after the dwell (pointer 400 ms, focus 1.2 s) the card expands into the preview panel.
 */
export function tileDwell(el: HTMLElement | null, t: TitleSummary, byFocus = false): void {
  if (!el) return;
  // a row in remove mode (Manage): the card is a remove target, not something to preview
  if (el.classList.contains('is-managing') || el.closest('.is-managing')) return;
  // a finger has no hover and no resting focus: a tap focuses the card, and an expanded panel (video decode, a growing overlay over the
  // rail the finger is about to drag) 1.2 s later is never wanted - D-pad / keyboard focus (which clears touch input) still dwells
  if (byFocus && inputIsTouch()) return;
  // the browser's synthetic pointermove after a scroll (the mouse resting while the D-pad scrolls the rows) is not a
  // hover: it must not replace the focused card's dwell
  if (!byFocus && (!pointerReallyMoved || !pointerIsMouse)) return; // touch has no hover: no dwell, no pre-buffer
  if (tileNow?.t.id === t.id) return;
  if (tilePending === t.id) {
    // a hover dwell counts stationary time: a pointer still travelling over the card starts it again
    if (!tilePendingFocus && tilePendingPtr && Math.hypot(lastPointer.x - tilePendingPtr.x, lastPointer.y - tilePendingPtr.y) > HOVER_SLOP_PX) {
      tilePendingPtr = { ...lastPointer };
      clearTimeout(tileTimer);
      clearTimeout(tileIntent);
      armTile(el, t, false, Date.now());
    }
    return;
  }
  tileHide();
  tilePending = t.id;
  tilePendingFocus = byFocus;
  const pr = el.getBoundingClientRect();
  tilePendingAt = { el, top: pr.top, left: pr.left };
  tilePendingPtr = byFocus ? null : { ...lastPointer };
  armTile(el, t, byFocus, Date.now());
}
function armTile(el: HTMLElement, t: TitleSummary, byFocus: boolean, since: number) {
  if (tileSource && previewsAllowed(tileAutoplay)) {
    const src = tileSource;
    tileIntent = setTimeout(() => prefetchPreview(src, t, byFocus, 'tile'), byFocus ? TILE_PREBUFFER_MS : HOVER_INTENT_MS);
  }
  tileTimer = setTimeout(() => {
    tilePending = null;
    if (el.isConnected) emitTile({ t, el, since, byFocus });
  }, byFocus ? TILE_FOCUS_MS : TILE_HOVER_MS);
}
function tileHide(): void {
  clearTimeout(tileTimer);
  clearTimeout(tileIntent);
  tilePending = null;
  tilePendingAt = null;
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
  if (tilePending && !tileNow && tilePendingAt) {
    const r = tilePendingAt.el.getBoundingClientRect();
    if (Math.abs(r.top - tilePendingAt.top) < 24 && Math.abs(r.left - tilePendingAt.left) < 24) return;
  }
  if (tileNow && tileAt) {
    const r = tileNow.el.getBoundingClientRect();
    if (tileNow.el.isConnected && Math.abs(r.top - tileAt.top) < 24 && Math.abs(r.left - tileAt.left) < 24) return;
  }
  tileHide();
}
let lastPointer = { x: -1, y: -1 };
let pointerReallyMoved = false;
let pointerIsMouse = true;
let tileAutoplay = true;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointermove',
    (e) => {
      pointerIsMouse = e.pointerType !== 'touch';
      pointerReallyMoved = e.clientX !== lastPointer.x || e.clientY !== lastPointer.y;
      lastPointer = { x: e.clientX, y: e.clientY };
    },
    { capture: true, passive: true },
  );
  // any key, scroll, page change or click ends the panel at once (the move it caused proceeds as usual)
  window.addEventListener('keydown', tileHide, true);
  window.addEventListener('scroll', tileScroll, { capture: true, passive: true });
  window.addEventListener('pointerdown', tileHide, true);
  window.addEventListener('popstate', tileHide);
  document.addEventListener('visibilitychange', () => document.hidden && tileHide());
}

/** The panel layer (one per app; App's Shell mounts it). */
export function TilePreviewLayer() {
  const { settings, source } = useApp();
  tileSource = source;
  tileAutoplay = settings.autoplayPreviews;
  const [tile, setTile] = useState<Tile | null>(tileNow);
  // sound only after 2 s of focus on the card; any key / pointer ends the panel (and ramps the sound out)
  const [tileSound, setTileSound] = useState(false);
  const tileVolume = usePreviewVolume();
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
      // glass-lite (TVs): only when there is something to play (a NAS trailer or the server-direct clip); full glass:
      // the panel opens with its still at once
      if (!lite()) return setOk(true);
      let alive = true;
      setOk(false);
      void resolvePreview(source, tile.t, false, 'tile').then((s) => alive && setOk(!!s));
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
  // on a TV the panel (and its text) stays inside the safe zone (5 % sides, 5 % top / bottom); elsewhere 16 px from the edge
  const tvSafe = document.documentElement.classList.contains('layout-tv');
  const mx = tvSafe ? Math.round(vw * 0.05) : 16;
  const my = tvSafe ? Math.round(vh * 0.05) : 16;
  const w = Math.min(vw - 2 * mx, Math.max(r.width * 1.9, Math.min(560, vw * 0.3)));
  const h = (w * 9) / 16 + 92;
  const left = Math.max(mx, Math.min(vw - w - mx, r.left + r.width / 2 - w / 2));
  const top = Math.max(my, Math.min(vh - h - my, r.top + r.height / 2 - h / 2));
  // grows out of the card: starts at the card's scale and position, settles at 1 (compositor-only)
  const s0 = Math.min(1, r.width / w);
  const origin = `${r.left + r.width / 2 - left}px ${r.top + r.height / 2 - top}px`;
  const t = shown.t;
  const meta = [t.year || null, t.genres.slice(0, 2).join(' · ') || null, t.cert ?? null].filter(Boolean).join(' · ');
  return (
    <div className={`tile-preview${tile ? ' in' : ' out'}`} style={{ left, top, width: w, transformOrigin: origin, ['--s0' as string]: String(s0) }} aria-hidden="true" data-testid="tile-preview">
      <div className="tile-preview-media">
        <Art image={t.backdrop} eager className="tile-still" />
        <TrailerPreview key={t.id} t={t} active={!!tile} sound={tileSound && !!tile} volume={tileVolume} className="tile-trailer" testId="tile-trailer" />
      </div>
      <div className="tile-preview-text">
        <span className="tile-preview-title">{t.title}</span>
        {meta && <span className="tile-preview-meta">{meta}</span>}
      </div>
    </div>
  );
}
