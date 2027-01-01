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
import { type Bars } from '../../../shared/letterbox';
import { trailerWant } from '../../../shared/trailer-lang';
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CinemaSource, PreviewStatus, TitleSummary, TrailerRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { fastMode } from '../app/fast';
import { load } from '../data/store';
import { PLAYER_VOLUME_KEY, playbackVolume, resolvePreviewVolume } from '../../../shared/previewVolume';
import { Art } from './art';
import { inputIsTouch } from '../nav/railReveal';
import { previewWant, type PreviewSurface } from './previewQuality';
import { nativePreviewOn } from '../native/nativePreview';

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
/** failed trailer lookups are asked again after this (never cached for the session) */
const TRAILER_RETRY_MS = 60_000;
/** a gentle fade IN (never a pop at the person's playback level): 900 ms; out stays at 400 ms */
export const SOUND_FADE_IN_MS = 900;

const reduceMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const lite = () => document.documentElement.classList.contains('glass-lite');
/** Fire TV / Android TV WebView: YouTube embeds play there even on the lite look */
export const androidWebView = () => /\bwv\)|; wv\b|AFT\w|Android.*Version\/[\d.]+.*Chrome/i.test(navigator.userAgent);
export const debug = (msg: string, detail?: Record<string, unknown>) => {
  try {
    console.debug(`[preview] ${msg}`, detail ?? '');
  } catch {
    /* no console */
  }
};

export function previewsAllowed(enabled: boolean): boolean {
  // batch 9: no autoplay trailers on Save-Data / cellular / 2G-3G links (a hero trailer is ~700 KB the art and data would have to share the link with)
  return enabled && !fastMode() && !reduceMotion() && !constrainedNetwork();
}
export function youtubeAllowed(): boolean {
  // Fire TV / Android TV WebView: the YouTube iframe plays sound but shows no picture there; only the server-cut clip (a plain <video>) is used
  if (nativeTv()) return false;
  return !lite() || androidWebView();
}
/** the Fire TV / Android TV app's WebView (the app adds `native-tv` to <html>; the UA names Fire TV models "AFT…") */
export const nativeTv = (): boolean => typeof document !== 'undefined' && (document.documentElement.classList.contains('native-tv') || /AFT\w|evsiuCinemaTV/.test(navigator.userAgent));
export { TV_VOLUME_SCALE, previewLevel };

// ---------- lookups (cached; failures retried after 60 s) ----------
/** the language a preview is picked for (the BFF picks by the same rule, shared/trailer-lang.ts): a change of the rule or of this title's
 *  audio choice asks again instead of reusing the other language's answer */
function langTag(source: CinemaSource, t: TitleSummary): string {
  try {
    return trailerWant(source.getSettings(), [t.id, t.jellyfinId]);
  } catch {
    return '';
  }
}
const trailerCache = new Map<string, { p: Promise<TrailerRef | null>; at: number; failed: boolean; empty?: boolean }>();
/** the trailer for a title: on the summary already, or asked from the BFF (GET /api/trailer; an error is retried after 60 s) */
export function trailerFor(source: CinemaSource, t: TitleSummary): Promise<TrailerRef | null> {
  if (t.trailer) return Promise.resolve(t.trailer);
  if (!source.getTrailer) return Promise.resolve(null);
  const k = `${t.kind}:${t.id}:${langTag(source, t)}`;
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

export const statusCache = new Map<string, { p: Promise<PreviewStatus | null>; at: number; ready?: boolean; prebuffer: boolean }>();
/** the server-direct clip's status: a ready answer is reused for 60 s, a not-ready one for 3 s (the server is resolving).
 *  Per surface: a tile panel and the full-width hero / title backdrop get different rungs (previewQuality.ts). */
export function previewStatusFor(source: CinemaSource, t: TitleSummary, prebuffer = false, surface: PreviewSurface = 'full'): Promise<PreviewStatus | null> {
  if (!source.getPreviewStatus) return Promise.resolve(null);
  const ask = source.getPreviewStatus.bind(source);
  const k = `${t.kind}:${t.id}:${surface}:${langTag(source, t)}`;
  const hit = statusCache.get(k);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && (hit.ready === undefined || (hit.ready ? age < 60_000 : age < 3000)) && (!prebuffer || hit.prebuffer || hit.ready === false)) return hit.p;
  const e: { p: Promise<PreviewStatus | null>; at: number; ready?: boolean; prebuffer: boolean } = { p: Promise.resolve(null), at: Date.now(), prebuffer };
  // the same question is still open (asked without the pre-buffer): its answer first, and a second request only for a clip that exists
  const open = hit && hit.ready === undefined ? hit.p : null;
  const first = open ? open.then((st) => !st || st.ready) : Promise.resolve(true);
  e.p = first.then((go) => (go ? previewWant(surface).then((w) => ask(t.kind, t.id, { prebuffer, need: w.need, vp9: w.vp9, native: w.native })) : open)).then(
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


/** what plays for this title, in the source order above (null: nothing — the artwork stays) */
export async function resolvePreview(source: CinemaSource, t: TitleSummary, prebuffer = false, surface: PreviewSurface = 'full'): Promise<PreviewSrc | null> {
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
  warmPreviewPlayer();
  if (!source) return;
  // the Fire TV app plays the hero / title backdrop in its own player: warm that clip, not the page's
  void resolvePreview(source, t, prebuffer, surface === 'full' && nativePreviewOn() ? 'native' : surface).catch(() => null);
}

// ---------- where a preview was (the title page continues from the same moment) ----------
export const positions = new Map<string, { pos: number; at: number }>();
/** the trailer time (s) a preview of this title showed within the last `withinMs` */
export function previewPosition(id: string, withinMs = 15_000): number | undefined {
  const p = positions.get(id);
  return p && Date.now() - p.at < withinMs ? p.pos : undefined;
}

// ---------- YouTube IFrame API (fallback only; loaded on first use) ----------

export type PreviewProps = {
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

// The preview player itself (YouTube / <video> / native, ~25 KB of the first-load script) is its own chunk: a preview only mounts after a
// dwell (hero 1.8 s, title page 1 s, tiles 400 ms), and App's idle prefetch (warmPreviewPlayer) has fetched it well before that.
const loadPlayer = () => import('./PreviewPlayer');
const LazyTrailer = lazy(() => loadPlayer().then((m) => ({ default: m.TrailerPreview })));
/** fetch the preview player chunk ahead of the first preview (App's idle prefetch, and every prefetchPreview) */
export function warmPreviewPlayer(): void {
  void loadPlayer().catch(() => {});
}

/** A preview layer for a title (see PreviewPlayer.tsx TrailerPreview): nothing until the player chunk is in, which the dwell always outlasts. */
const watchMini = (f: () => void) => {
  const mo = new MutationObserver(f);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mini-player'] });
  return () => mo.disconnect();
};
const miniOpen = () => document.documentElement.hasAttribute('data-mini-player');

/** one sound at a time: while a film plays in the corner every preview (Home, title pages, tiles) stays a still, silent picture */
export function TrailerPreview(props: PreviewProps) {
  const mini = useSyncExternalStore(watchMini, miniOpen);
  return (
    <Suspense fallback={null}>
      <LazyTrailer {...props} active={props.active && !mini} />
    </Suspense>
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
  // refused (the engine wanted a user activation first, e.g. the Zidoo app's engine at times): the next key or click is that
  // activation, so the sound comes back then instead of staying off for this whole trailer (Edison, 20 Dec: "sometimes trailer
  // banner audio just doesnt play")
  useEffect(() => {
    if (!refused || typeof window === 'undefined') return;
    const again = () => setRefused(false);
    const opts = { capture: true, once: true } as const;
    window.addEventListener('keydown', again, opts);
    window.addEventListener('pointerdown', again, opts);
    return () => {
      window.removeEventListener('keydown', again, opts);
      window.removeEventListener('pointerdown', again, opts);
    };
  }, [refused]);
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
