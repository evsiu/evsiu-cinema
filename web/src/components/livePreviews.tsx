// Live picture previews shared by the Live strip and the sports time rail: a small muted <video> per channel, started only
// for the channels the caller says should play (on screen, within the decoder budget) and stopped when they stop being wanted.
import { useEffect, useRef, useState } from 'react';
import { multiviewMax } from '../../../shared/quality/caps';
import type { PlaybackSession } from '../../../shared/types';
import { useApp } from '../app/context';
import { attachStream } from '../player/hls';

export const isPhone = () => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches;
export const isTvLayout = () => typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');

/** how many previews may play at once: one on a TV (the focused tile), 2 on a phone, 4 elsewhere (the Multiview budget) */
export function usePreviewBudget(): number {
  const { source } = useApp();
  return isTvLayout() ? 1 : Math.min(isPhone() ? 2 : 4, multiviewMax(source.caps().cls));
}

export function PreviewVideo({ session }: { session: PlaybackSession }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const on = () => setLive(true);
    v.addEventListener('playing', on);
    // small muted tiles: the lowest rung that fits the tile, a short buffer — four full-quality live streams at once is what made them choppy
    const detach = attachStream(v, session.url, session.protocol, { config: { capLevelToPlayerSize: true, startLevel: 0, maxBufferLength: 8, maxMaxBufferLength: 12, backBufferLength: 0, abrEwmaDefaultEstimate: 1_000_000 }, onFatal: () => setLive(false), onLoadError: () => setLive(false) });
    void v.play().catch(() => undefined);
    return () => {
      v.removeEventListener('playing', on);
      detach();
      v.removeAttribute('src');
      v.load();
    };
  }, [session]);
  return <video ref={ref} className={`lps-video${live ? ' on' : ''}`} muted autoPlay playsInline data-testid="lps-video" />;
}

/** playback sessions for exactly the channel ids in `wanted` (the caller already limited them): start new ones, stop dropped ones */
export function usePreviewSessions(wanted: string[], enabled: boolean): Record<string, PlaybackSession> {
  const { source } = useApp();
  const [sessions, setSessions] = useState<Record<string, PlaybackSession>>({});
  const key = wanted.join(',');
  useEffect(() => {
    if (!enabled || !wanted.length) {
      setSessions({});
      return;
    }
    let alive = true;
    const started: PlaybackSession[] = [];
    void Promise.all(
      wanted.map((id) =>
        source.startPlayback(id, { preview: true, maxBitrateMbps: 2.5 }).then(
          (s) => {
            started.push(s);
            return [id, s] as const;
          },
          () => null,
        ),
      ),
    ).then((r) => {
      if (alive) setSessions(Object.fromEntries(r.filter((x): x is readonly [string, PlaybackSession] => !!x)));
      else for (const s of started) void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
    });
    return () => {
      alive = false;
      setSessions({});
      for (const s of started) void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
    };
  }, [enabled, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return sessions;
}
