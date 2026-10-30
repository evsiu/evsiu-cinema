// Download UI shared by the Title page and the Downloads page: the hook, the "Download" sheet, the offline player.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_DOWNLOAD_QUALITY, DOWNLOAD_QUALITY, formatRemaining, type DownloadQuality } from '../../../shared/downloads';
import type { TitleDetail } from '../../../shared/types';
import { useApp } from '../app/context';
import type { DownloadEngine } from './engine';
import { Icon } from '../components/Icon';
import { Modal } from '../components/ui';
import { Focusable, FocusSection, useBackHandler } from '../nav/spatial';
import { attachStream } from '../player/hls';
import { deviceId, deviceName, ensureServiceWorker, fmtBytes, getEngine, supportsDownloads } from './index';
import { dlUrl, type LocalDownload } from './store';

/** the local list, live (re-renders on engine events; expiry is swept on mount and every minute) */
export function useDownloads(): { items: LocalDownload[]; ready: boolean; supported: boolean; reload: () => void } {
  const { source } = useApp();
  const supported = supportsDownloads(source);
  const [items, setItems] = useState<LocalDownload[]>([]);
  const [ready, setReady] = useState(!supported);
  const reload = useCallback(() => {
    if (!supported) return;
    void getEngine(source).list().then((l) => (setItems(l.sort((a, b) => b.rec.issuedAt - a.rec.issuedAt)), setReady(true)));
  }, [source, supported]);
  useEffect(() => {
    if (!supported) return;
    const e = getEngine(source);
    const off = e.subscribe(reload);
    void e.recoverInterrupted().then(() => e.sweep()).then(reload);
    void e.sync();
    const t = setInterval(() => void e.sweep().then(reload), 60_000);
    return () => (off(), clearInterval(t));
  }, [source, supported, reload]);
  return { items, ready, supported, reload };
}

const saveData = (): boolean => !!(navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData;

/** "Download…" sheet for a title: quality, and for a show the episode / season to take */
export function DownloadSheet({ t, open, onClose, season, episodeId }: { t: TitleDetail; open: boolean; onClose: () => void; season?: number; episodeId?: string }) {
  const { source, toast } = useApp();
  const [q, setQ] = useState<DownloadQuality>(saveData() ? 'small' : DEFAULT_DOWNLOAD_QUALITY);
  const [what, setWhat] = useState<'ep' | 'season'>('ep');
  const eps = useMemo(() => {
    const s = t.seasons?.find((x) => x.number === season) ?? t.seasons?.[0];
    return s ? s.episodes.filter((e) => !e.airDate || new Date(e.airDate).getTime() <= Date.now()) : [];
  }, [t, season]);
  const next = t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === (episodeId ?? t.nextEpisodeId)) ?? eps[0];
  const go = async () => {
    onClose();
    const e = getEngine(source);
    await ensureServiceWorker();
    const targets = t.kind === 'movie' ? [undefined] : what === 'season' ? eps.map((x) => x.id) : [next?.id];
    toast(targets.length > 1 ? `Downloading ${targets.length} episodes…` : `Downloading ${t.title}…`, 'info');
    let failed = 0;
    for (const id of targets) {
      try {
        await e.start({ titleId: t.id, episodeId: id, quality: q, deviceId: deviceId(), deviceName: deviceName(), kind: t.kind, poster: t.poster?.kind === 'url' ? t.poster.url : undefined });
      } catch (err) {
        const m = (err as Error).message || '';
        if (/already downloaded/i.test(m)) continue;
        failed++;
        if (/at a time/i.test(m) || targets.length === 1) {
          toast(m || 'Couldn’t download that', 'err');
          break;
        }
      }
    }
    if (!failed) toast(targets.length > 1 ? 'Downloads ready' : `${t.title} is ready to watch offline`, 'ok');
  };
  return (
    <Modal open={open} onClose={onClose} title={`Download ${t.title}`} focusKey="DL-SHEET">
      <p className="muted dl-note">Saved on this device only. It stops working {DEFAULT_LABEL} — nothing is kept on the NAS.</p>
      {t.kind === 'show' && (
        <FocusSection focusKey="DL-WHAT" className="dl-opts" row>
          <Focusable className={`btn btn-pill${what === 'ep' ? ' on' : ''}`} selected={what === 'ep'} onEnter={() => setWhat('ep')} testId="dl-what-ep">
            {next ? `S${next.season} E${next.number}` : 'Next episode'}
          </Focusable>
          {eps.length > 1 && (
            <Focusable className={`btn btn-pill${what === 'season' ? ' on' : ''}`} selected={what === 'season'} onEnter={() => setWhat('season')} testId="dl-what-season">
              Season {season ?? 1} · {eps.length} episodes
            </Focusable>
          )}
        </FocusSection>
      )}
      <FocusSection focusKey="DL-Q" className="dl-qualities">
        {(Object.keys(DOWNLOAD_QUALITY) as DownloadQuality[]).map((k) => (
          <Focusable key={k} className={`season-opt${q === k ? ' on' : ''}`} selected={q === k} onEnter={() => setQ(k)} testId={`dl-q-${k}`}>
            <span>
              <strong>{DOWNLOAD_QUALITY[k].label}</strong>
              <small className="muted"> · {DOWNLOAD_QUALITY[k].blurb}</small>
            </span>
            {q === k && <Icon name="check" size={18} />}
          </Focusable>
        ))}
      </FocusSection>
      <FocusSection focusKey="DL-ACT" className="modal-actions" row>
        <Focusable className="btn btn-pill" onEnter={onClose} testId="dl-cancel">
          Cancel
        </Focusable>
        <Focusable className="btn btn-pill btn-primary" onEnter={() => void go()} testId="dl-start">
          <Icon name="download" size={18} /> Download
        </Focusable>
      </FocusSection>
    </Modal>
  );
}
const DEFAULT_LABEL = '14 days after you save it, or 48 hours after you start watching';

export const remainingLabel = (d: LocalDownload, now = Date.now()): string => formatRemaining(d.rec.expiresAt - now);
export { fmtBytes };

/** Plays a local copy: hls.js on the service worker's /_dl/ files, a local resume point, the first Play starts the short clock. */
export function OfflinePlayer({ d, onClose, engine }: { d: LocalDownload; onClose: () => void; engine?: DownloadEngine }) {
  const app = useOptionalApp();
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
    const tick = setInterval(() => v.currentTime > 5 && void e.savePosition(d.rec.id, v.ended || v.currentTime > d.durationSec - 90 ? 0 : v.currentTime), 5000);
    return () => (clearInterval(tick), detach(), void e.savePosition(d.rec.id, v.currentTime > d.durationSec - 90 ? 0 : v.currentTime));
  }, [d.rec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    for (const tr of Array.from(v.textTracks)) tr.mode = 'disabled';
    if (subIdx >= 0 && v.textTracks[subIdx]) v.textTracks[subIdx].mode = 'showing';
  }, [subIdx]);
  return (
    <div className="offline-player" data-testid="offline-player">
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
    </div>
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
