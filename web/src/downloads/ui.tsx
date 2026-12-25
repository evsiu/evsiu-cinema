// Download UI shared by the Title page and the Downloads page: the hook and the offline player (the Download controls are in TitleDownloads.tsx).
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatRemaining } from '../../../shared/downloads';
import { useApp } from '../app/context';
import type { DownloadEngine } from './engine';
import { Icon } from '../components/Icon';
import { Focusable, useBackHandler } from '../nav/spatial';
import { attachStream } from '../player/hls';
import { fmtBytes, getEngine, supportsDownloads } from './index';
import { nativeDownloads } from '../native/downloads';
import { creditsStart } from '../../../shared/up-next-rules';
import { keepDownloads } from './keeper';
import { dlUrl, type LocalDownload } from './store';

/** the local list, live (re-renders on engine events; expiry is swept on mount and every minute) */
export function useDownloads(): { items: LocalDownload[]; ready: boolean; supported: boolean; reload: () => void } {
  const { source } = useApp();
  const supported = supportsDownloads(source);
  const [items, setItems] = useState<LocalDownload[]>([]);
  const [ready, setReady] = useState(!supported);
  // one read at a time: a fast save reports many times a second, and only the newest state matters
  const reading = useRef<{ again: boolean } | null>(null);
  const reload = useCallback(() => {
    if (!supported) return;
    if (reading.current) return void (reading.current.again = true);
    const mine = (reading.current = { again: false });
    void getEngine(source).list()
      .then((l) => (setItems(l.sort((a, b) => b.rec.issuedAt - a.rec.issuedAt)), setReady(true)))
      .catch(() => undefined)
      .then(() => {
        reading.current = null;
        if (mine.again) reload();
      });
  }, [source, supported]);
  useEffect(() => {
    if (!supported) return;
    const e = getEngine(source);
    const off = e.subscribe(reload);
    reload();
    void keepDownloads(source).then(reload);
    const t = setInterval(() => void e.sweep().then(reload), 60_000);
    return () => (off(), clearInterval(t));
  }, [source, supported, reload]);
  return { items, ready, supported, reload };
}

/** a copy watched to (nearly) its end starts over next time; the server is told where the credits begin, so it counts as watched */
const spot = (d: LocalDownload, at: number) => ({ restart: at > d.durationSec - 90, creditsAtSec: creditsStart({ dur: d.durationSec, chapters: d.chapters }) });

export const remainingLabel = (d: LocalDownload, now = Date.now()): string => formatRemaining(d.rec.expiresAt - now);
export { fmtBytes };

/** Plays a local copy: hls.js on the service worker's /_dl/ files, a local resume point, the first Play starts the short clock. */
export function OfflinePlayer({ d, onClose, engine }: { d: LocalDownload; onClose: () => void; engine?: DownloadEngine }) {
  const app = useOptionalApp();
  if (d.entry === 'native') return <NativeOfflinePlay d={d} onClose={onClose} engine={engine ?? getEngine(app!.source)} />;
  return <WebOfflinePlayer d={d} onClose={onClose} engine={engine} app={app} />;
}

/** a copy the TV app saved: its native player plays it from the app's own storage; the resume spot comes back with its events */
function NativeOfflinePlay({ d, onClose, engine }: { d: LocalDownload; onClose: () => void; engine: DownloadEngine }) {
  useEffect(() => {
    void (async () => {
      const l = (await engine.markPlayed(d.rec.id)) ?? d;
      const w = window as unknown as { __evsiuNativeEvent?: (json: string) => void };
      const sid = `offline-${d.rec.id}`;
      const ok = nativeDownloads()?.play(d.rec.id);
      if (ok) {
        w.__evsiuNativeEvent = (json: string) => {
          try {
            const e = JSON.parse(json) as { type: string; playSessionId: string; positionSec: number };
            if (e.playSessionId !== sid) return;
            if (e.type === 'progress' || e.type === 'pause' || e.type === 'stop') void engine.savePosition(l.rec.id, e.positionSec, spot(l, e.positionSec)).then(() => (e.type === 'progress' ? undefined : engine.sendPosition(l.rec.id)));
            if (e.type === 'ended') void engine.savePosition(l.rec.id, l.durationSec, spot(l, l.durationSec)).then(() => engine.sendPosition(l.rec.id));
            if (e.type === 'closed') delete w.__evsiuNativeEvent;
          } catch {
            /* not ours */
          }
        };
      }
      onClose();
    })();
  }, [d.rec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function WebOfflinePlayer({ d, onClose, engine, app }: { d: LocalDownload; onClose: () => void; engine?: DownloadEngine; app: ReturnType<typeof useApp> | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [subIdx, setSubIdx] = useState(-1);
  useBackHandler(() => (onClose(), true), true);
  useEffect(() => {
    const v = ref.current;
    if (!v || !d.entry) return;
    const e = engine ?? getEngine(app!.source);
    void e.markPlayed(d.rec.id);
    const url = new URL(dlUrl(d.rec.id, d.entry), location.href).href;
    const detach = attachStream(v, url, d.entry.endsWith('.m3u8') ? 'hls' : 'direct', { startSec: d.positionSec > 30 ? d.positionSec : 0, onFatal: () => setErr('This copy can’t be played. Delete it and download it again.') });
    const onMeta = () => {
      if (d.positionSec > 30 && d.positionSec < d.durationSec - 90) v.currentTime = d.positionSec;
      void v.play().catch(() => undefined);
    };
    v.addEventListener('loadedmetadata', onMeta, { once: true });
    const tick = setInterval(() => v.currentTime > 5 && !v.paused && void e.savePosition(d.rec.id, v.currentTime, spot(d, v.currentTime)), 5000);
    return () => {
      clearInterval(tick);
      // Read the position before detach() resets the element; a copy that never started keeps its saved spot.
      const at = v.currentTime;
      const ended = v.ended || at > d.durationSec - 90;
      detach();
      // Continue Watching on every device follows (at the next connection when there is none now)
      if (ended || at > 5) void e.savePosition(d.rec.id, ended ? d.durationSec : at, spot(d, ended ? d.durationSec : at)).then(() => e.sendPosition(d.rec.id));
    };
  }, [d.rec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    for (const tr of Array.from(v.textTracks)) tr.mode = 'disabled';
    if (subIdx >= 0 && v.textTracks[subIdx]) v.textTracks[subIdx].mode = 'showing';
  }, [subIdx]);
  // drawn at the top of the document, over the app's header and bottom bar (inside the page it sat under them, Close included)
  return createPortal(
    <div className="offline-player" data-testid="offline-player" data-boundary="">
      <video ref={ref} controls playsInline autoPlay className="offline-video" onError={() => setErr((x) => x ?? 'This copy can’t be played.')}>
        {d.subs.map((s, i) => (
          <track key={s.name} kind="subtitles" label={s.label} srcLang={s.language.slice(0, 2)} src={dlUrl(d.rec.id, s.name)} default={false} data-i={i} />
        ))}
      </video>
      <div className="offline-bar">
        <Focusable className="btn btn-circle" onEnter={onClose} label="Close" testId="offline-close">
          <Icon name="back" size={22} />
        </Focusable>
        <span className="offline-title">
          {d.rec.title}
          {d.rec.subtitle ? ` · ${d.rec.subtitle}` : ''}
        </span>
        {d.subs.length > 0 && (
          <Focusable className="btn btn-pill" onEnter={() => setSubIdx((i) => (i + 1 >= d.subs.length ? -1 : i + 1))} testId="offline-subs" label="Subtitles">
            {subIdx < 0 ? 'Subtitles off' : d.subs[subIdx].label}
          </Focusable>
        )}
      </div>
      {err && <div className="offline-error">{err}</div>}
    </div>,
    document.body,
  );
}

/** the player is also used before the app has a server (offline start): then there is no app context */
function useOptionalApp(): ReturnType<typeof useApp> | null {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useApp();
  } catch {
    return null;
  }
}
