// Live picture previews shared by the Live strip and the sports time rail: a small muted <video> per channel, started only
// for the channels the caller says should play (on screen, within the decoder budget) and stopped when they stop being wanted.
import { useEffect, useRef, useState } from 'react';
import { multiviewMax } from '../../../shared/quality/caps';
import type { PlaybackSession } from '../../../shared/types';
import { useApp } from '../app/context';
import { attachStream } from '../player/hls';
import { FIRST_FRAME_BUDGET_MS, pickPreviewLevel } from './livePreviewPlan';

export const isPhone = () => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches;
export const isTvLayout = () => typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');

/** how many previews may play at once: one on a TV (the focused tile), 2 on a phone, 4 elsewhere (the Multiview budget) */
export function usePreviewBudget(): number {
  const { source } = useApp();
  return isTvLayout() ? 1 : Math.min(isPhone() ? 2 : 4, multiviewMax(source.caps().cls));
}

/**
 * A muted live tile. The <video> stays transparent (the logo shows through) until a real frame has been PAINTED (requestVideoFrameCallback;
 * 'playing' alone fires before the first frame on the Fire TV WebView, which is what showed a solid black tile), goes transparent again
 * when playback stalls, and reports a failure (fatal error, no first frame inside the budget) so the tile stays on its logo.
 * It starts on a tile-sized rendition (livePreviewPlan.pickPreviewLevel, the one the server primes) and is capped there.
 */
export function PreviewVideo({ session, onFail, onFrame }: { session: PlaybackSession; onFail?: () => void; onFrame?: (ms: number) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const cb = useRef({ onFail, onFrame });
  cb.current = { onFail, onFrame };
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const t0 = Date.now();
    let dead = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let armed = false;
    type RvfcVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    const shown = () => {
      if (dead || !(v.videoWidth > 0) || v.readyState < 2) return;
      setLive((was) => {
        if (!was) cb.current.onFrame?.(Date.now() - t0);
        return true;
      });
    };
    // a frame the compositor has presented; engines without it (older WebViews) accept a moving clock with a decoded size
    const arm = () => {
      if (armed || dead) return;
      const r = (v as RvfcVideo).requestVideoFrameCallback;
      if (r) {
        armed = true;
        r.call(v, () => {
          armed = false;
          shown();
        });
      }
    };
    const onPlaying = () => {
      clearTimeout(stallTimer);
      arm();
      if (!(v as RvfcVideo).requestVideoFrameCallback && v.currentTime > 0) shown();
    };
    const onTime = () => {
      if (!(v as RvfcVideo).requestVideoFrameCallback && v.currentTime > 0.05) shown();
    };
    const onWaiting = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => setLive(false), 1_200);
    };
    const fail = () => {
      if (!dead) cb.current.onFail?.();
    };
    v.addEventListener('playing', onPlaying);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('error', fail);
    const giveUp = setTimeout(() => {
      if (!dead && !v.videoWidth) fail();
    }, FIRST_FRAME_BUDGET_MS);
    arm();
    // small muted tiles: one rendition that fits a tile (720p-class), a short buffer, the same start segment the server primed (sync 5)
    const detach = attachStream(v, session.url, session.protocol, {
      config: { autoStartLoad: false, startLevel: 0, capLevelToPlayerSize: false, liveSyncDurationCount: 5, liveMaxLatencyDurationCount: 14, startFragPrefetch: true, maxBufferLength: 8, maxMaxBufferLength: 12, backBufferLength: 0, liveBackBufferLength: 0, abrEwmaDefaultEstimate: 4_000_000, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 2, fragLoadingMaxRetry: 2, fragLoadingTimeOut: 12_000 },
      onHls: (h, C) => {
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
    void v.play().catch(() => undefined);
    return () => {
      dead = true;
      clearTimeout(stallTimer);
      clearTimeout(giveUp);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('error', fail);
      detach();
      v.removeAttribute('src');
      v.load();
    };
  }, [session]);
  return <video ref={ref} className={`lps-video${live ? ' on' : ''}`} muted autoPlay playsInline data-testid="lps-video" />;
}

/**
 * playback sessions for exactly the channel ids in `wanted` (the caller already limited them): each is started on its own (a slow
 * channel never holds back a fast one), dropped ones are stopped at once, kept ones are left alone (moving focus does not restart them)
 */
export function usePreviewSessions(wanted: string[], enabled: boolean): Record<string, PlaybackSession> {
  const { source } = useApp();
  const [sessions, setSessions] = useState<Record<string, PlaybackSession>>({});
  const live = useRef(new Map<string, { s?: PlaybackSession; gone: boolean }>());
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
          setSessions((cur) => ({ ...cur, [id]: s }));
        },
        () => {
          if (!e.gone) map.delete(id); // a failed start is retried the next time the id is wanted
        },
      );
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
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
