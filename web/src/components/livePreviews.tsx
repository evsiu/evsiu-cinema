// Live picture previews shared by the Live strip and the sports time rail: a small muted <video> per channel, started only
// for the channels the caller says should play (on screen, within the decoder budget) and stopped when they stop being wanted.
import { useEffect, useRef, useState } from 'react';
import { multiviewMax } from '../../../shared/quality/caps';
import type { PlaybackSession } from '../../../shared/types';
import { useApp } from '../app/context';
import { tvEngine } from '../player/engineFacts';
import { attachStream } from '../player/hls';
import { FIRST_FRAME_BUDGET_MS, pickPreviewLevel } from './livePreviewPlan';
import { noteAutoplayBlocked, useDocVisible, usePreviewGrant, usePreviewPolicy } from './previewBudget';

/** when a failed session start is tried again (ms after each failure) */
const START_RETRIES = [2_000, 6_000];
/** a stall (waiting without recovering) this long drops the tile back to its still and frees the decoder */
const STALL_FAIL_MS = 15_000;


/**
 * How many previews may play at once on this device, across every surface on the page: one on a TV (the focused tile), 1-2 on a phone,
 * 2-3 on a tablet, 4 on a desktop (shared/live/previewDevice.ts baseBudget); 0 when the device keeps stills (reduced motion, Autoplay previews
 * off, Data Saver, no HLS engine, autoplay refused, a main player in the way).
 */
export function usePreviewBudget(): number {
  const { source } = useApp();
  const p = usePreviewPolicy();
  return Math.min(p.max, multiviewMax(source.caps()));
}

/**
 * Everything a surface needs to run its live tiles: the policy, the page-wide budget, failure memory, tab visibility.
 * `wanted` = the channels this surface would like to play (on screen, best first); `onScreen` = the surface itself is in view.
 * `bump()` goes in onFocused / onPointerMove of its tiles (the surface the person is on is served first).
 */
export function useLivePreviews(owner: string, wanted: string[], onScreen: boolean, failures: { failed: ReadonlySet<string>; fail: (id: string) => void }) {
  const { source } = useApp();
  const policy = usePreviewPolicy();
  const visible = useDocVisible();
  const budget = Math.min(policy.max, multiviewMax(source.caps()));
  const run = onScreen && visible && policy.mode === 'stream' && budget > 0;
  const cand = run ? wanted.filter((id) => !failures.failed.has(id)) : [];
  const { granted, bump } = usePreviewGrant(owner, cand, budget);
  const sessions = usePreviewSessions(granted, true);
  return { sessions, granted, bump, policy, fail: failures.fail };
}

/**
 * A muted live tile. The <video> stays transparent (the logo shows through) until a real frame has been PAINTED (requestVideoFrameCallback;
 * 'playing' alone fires before the first frame on the Fire TV WebView, which is what showed a solid black tile), goes transparent again
 * when playback stalls, and reports a failure (fatal error, no first frame inside the budget) so the tile stays on its logo.
 * It starts on a tile-sized rendition (livePreviewPlan.pickPreviewLevel, the one the server primes) and is capped there.
 */
/**
 * The Sports Watch stage plays WITH sound (every other tile stays muted). `level` is the stored volume to start at; if the browser refuses an
 * audible play() the picture starts muted and `onBlocked` fires so the stage can ask for a tap. `onMedia` hands the element (and hls.js,
 * when that is the engine) to the stage's control bar. `dvr` keeps a back buffer so the bar can scrub inside the live window.
 */
export type PreviewSound = {
  level: { muted: boolean; volume: number };
  dvr?: boolean;
  onMedia?: (h: { el: HTMLVideoElement; hls: HlsLike | null } | null) => void;
  onBlocked?: () => void;
};
export type HlsLike = { audioTrack: number; audioTracks: { name?: string; lang?: string; groupId?: string }[]; levels: { audioCodec?: string }[]; startLoad: (n?: number) => void };

export function PreviewVideo({ session, onFail, onFrame, sound }: { session: PlaybackSession; onFail?: () => void; onFrame?: (ms: number) => void; sound?: PreviewSound }) {
  const ref = useRef<HTMLVideoElement>(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const hlsRef = useRef<HlsLike | null>(null);
  const [live, setLive] = useState(false);
  const cb = useRef({ onFail, onFrame });
  cb.current = { onFail, onFrame };
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const t0 = Date.now();
    let dead = false;
    let framed = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let deadTimer: ReturnType<typeof setTimeout> | undefined;
    let armed = false;
    // Safari / iOS / old WebViews read the muted + inline playback from the ATTRIBUTES (React sets only the property): without them autoplay is refused
    const snd = soundRef.current;
    if (snd) {
      v.defaultMuted = false;
      v.muted = snd.level.muted;
      v.volume = snd.level.volume;
    } else {
      v.defaultMuted = true;
      v.muted = true;
      v.volume = 0;
      v.setAttribute('muted', '');
    }
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.setAttribute('x-webkit-airplay', 'deny');
    v.preload = 'auto';
    v.disablePictureInPicture = true;
    (v as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    type RvfcVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    /** the engine's word that a frame was painted; a TV that draws the picture itself has the call and never answers it (engineFacts.ts) */
    const framesCall = () => (tvEngine() ? undefined : (v as RvfcVideo).requestVideoFrameCallback);
    /** the picture is on (cleared by a stall): while it is off, every presented frame is a chance to turn it on */
    let on = false;
    const shown = (): boolean => {
      if (dead || !(v.videoWidth > 0) || v.readyState < 2) return false;
      clearTimeout(deadTimer);
      if (!framed) {
        framed = true;
        cb.current.onFrame?.(Date.now() - t0);
      }
      on = true;
      setLive(true);
      return true;
    };
    // a frame the compositor has presented; engines without it (older WebViews) accept a moving clock with a decoded size.
    // Chromium can present the first frame BEFORE the element reports HAVE_CURRENT_DATA: that callback finds readyState 1 and the next
    // 'playing' may never come (a stream that starts and never stalls), so the watch goes on frame by frame until the picture is shown.
    const arm = () => {
      if (armed || dead) return;
      const r = framesCall();
      if (r) {
        armed = true;
        r.call(v, () => {
          armed = false;
          if (!shown()) arm();
        });
      }
    };
    const onPlaying = () => {
      clearTimeout(stallTimer);
      clearTimeout(deadTimer);
      arm();
      if (!framesCall() && v.currentTime > 0) shown();
    };
    const onTime = () => {
      if (!framesCall()) {
        if (v.currentTime > 0.05) shown();
      } else if (!on) arm();
    };
    const onWaiting = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => ((on = false), setLive(false)), 1_200);
      // a stall that does not recover is a dead stream: give the decoder back instead of holding it on a frozen tile
      clearTimeout(deadTimer);
      deadTimer = setTimeout(() => ((on = false), setLive(false), fail()), STALL_FAIL_MS);
    };
    const fail = () => {
      if (!dead) cb.current.onFail?.();
    };
    v.addEventListener('playing', onPlaying);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('error', fail);
    // no PAINTED frame inside the budget (not just "no size yet": a paused or refused element has a size and never paints)
    const giveUp = setTimeout(() => {
      if (!dead && !framed) fail();
    }, FIRST_FRAME_BUDGET_MS);
    // a tile that scrolls off or whose tab hides is stopped by its owner; if the element itself is hidden by the browser, hold the decoder no longer
    const onVis = () => {
      if (document.hidden) v.pause();
      else void v.play().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVis);
    arm();
    // small muted tiles: one rendition that fits a tile (720p-class), a short buffer, the same start segment the server primed (sync 5)
    const detach = attachStream(v, session.url, session.protocol, {
      config: { autoStartLoad: false, startLevel: 0, capLevelToPlayerSize: false, liveSyncDurationCount: 5, liveMaxLatencyDurationCount: 14, startFragPrefetch: true, maxBufferLength: 8, maxMaxBufferLength: 12, backBufferLength: snd?.dvr ? 60 : 0, liveBackBufferLength: snd?.dvr ? 60 : 0, abrEwmaDefaultEstimate: 4_000_000, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 2, fragLoadingMaxRetry: 2, fragLoadingTimeOut: 12_000 },
      onHls: (h, C) => {
        hlsRef.current = h as unknown as HlsLike;
        snd?.onMedia?.({ el: v, hls: hlsRef.current });
        h.on(C.Events.MANIFEST_PARSED, () => {
          const i = pickPreviewLevel(h.levels.map((l) => ({ bitrate: l.bitrate, height: l.height, videoCodec: l.videoCodec })));
          if (i >= 0) {
            h.startLevel = i;
            h.autoLevelCapping = i;
          }
          h.startLoad(-1);
        });
      },
      onFatal: fail,
      onLoadError: fail,
    });
    // a refused muted play (iOS Low Power Mode, a strict policy) is final for this device: every tile keeps its still instead of retrying
    snd?.onMedia?.({ el: v, hls: hlsRef.current });
    void v.play().catch((e: unknown) => {
      if ((e as { name?: string } | undefined)?.name !== 'NotAllowedError' || dead) return;
      if (snd && !v.muted) {
        // the browser will not start with sound (autoplay policy): start muted, tell the stage to ask for a tap
        v.muted = true;
        snd.onBlocked?.();
        void v.play().catch((e2: unknown) => {
          if ((e2 as { name?: string } | undefined)?.name === 'NotAllowedError' && !dead) {
            noteAutoplayBlocked();
            fail();
          }
        });
        return;
      }
      noteAutoplayBlocked();
      fail();
    });
    return () => {
      dead = true;
      hlsRef.current = null;
      snd?.onMedia?.(null);
      document.removeEventListener('visibilitychange', onVis);
      clearTimeout(stallTimer);
      clearTimeout(deadTimer);
      clearTimeout(giveUp);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('error', fail);
      detach();
      v.pause();
      v.removeAttribute('src');
      v.load();
    };
  }, [session]);
  return <video ref={ref} className={`lps-video${live ? ' on' : ''}`} {...(sound ? {} : { muted: true })} autoPlay playsInline preload="auto" tabIndex={-1} aria-hidden="true" disablePictureInPicture data-testid="lps-video" data-sound={sound ? '1' : undefined} />;
}

/**
 * playback sessions for exactly the channel ids in `wanted` (the caller already limited them): each is started on its own (a slow
 * channel never holds back a fast one), dropped ones are stopped at once, kept ones are left alone (moving focus does not restart them)
 */
export function usePreviewSessions(wanted: string[], enabled: boolean): Record<string, PlaybackSession> {
  const { source } = useApp();
  const [sessions, setSessions] = useState<Record<string, PlaybackSession>>({});
  const live = useRef(new Map<string, { s?: PlaybackSession; gone: boolean }>());
  /** failed starts per channel id (reset when the id stops being wanted) */
  const tries = useRef(new Map<string, number>());
  const [retry, setRetry] = useState(0);
  const key = enabled ? wanted.join(',') : '';
  useEffect(() => {
    const want = new Set(key ? key.split(',') : []);
    const map = live.current;
    for (const [id, e] of [...map]) {
      if (want.has(id)) continue;
      e.gone = true;
      map.delete(id);
      if (e.s) void source.reportPlayback(e.s, 0, 'stop').catch(() => undefined);
      setSessions((cur) => {
        if (!(id in cur)) return cur;
        const { [id]: _drop, ...rest } = cur;
        return rest;
      });
    }
    for (const id of want) {
      if (map.has(id)) continue;
      const e: { s?: PlaybackSession; gone: boolean } = { gone: false };
      map.set(id, e);
      // 4 Mbit/s cap: only matters when Jellyfin has to transcode the channel (the direct relay path ignores it)
      source.startPlayback(id, { preview: true, maxBitrateMbps: 4 }).then(
        (s) => {
          if (e.gone) return void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
          e.s = s;
          tries.current.delete(id);
          setSessions((cur) => ({ ...cur, [id]: s }));
        },
        () => {
          if (e.gone) return;
          map.delete(id);
          // a start that failed (a network blip, a busy server) is tried again while the tile is still wanted: 2 s, 6 s, then the next time it is wanted
          const n = (tries.current.get(id) ?? 0) + 1;
          tries.current.set(id, n);
          if (n <= START_RETRIES.length) setTimeout(() => setRetry((x) => x + 1), START_RETRIES[n - 1]);
        },
      );
    }
    for (const id of [...tries.current.keys()]) if (!want.has(id)) tries.current.delete(id);
  }, [key, retry]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      for (const e of live.current.values()) {
        e.gone = true;
        if (e.s) void source.reportPlayback(e.s, 0, 'stop').catch(() => undefined);
      }
      live.current.clear();
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return sessions;
}
