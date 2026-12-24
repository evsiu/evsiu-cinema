// Downloads: what is saved on THIS device, how long each copy lasts, and Play / Delete. Works with no network.
import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Modal, Spinner, StateScene } from '../components/ui';
import { useNavigate } from 'react-router-dom';
import { expiryLine } from '../../../shared/downloads';
import { fmtBytes, getEngine, getQueue } from '../downloads';
import { OfflinePlayer, remainingLabel, useDownloads } from '../downloads/ui';
import { expiryOf, resumeDownload, useQueue } from '../downloads/TitleDownloads';
import type { LocalDownload } from '../downloads/store';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { MetalPill } from '../fx/Libs';

const stateLine = (d: LocalDownload): string => {
  if (d.status === 'downloading' || d.status === 'queued') return `Downloading ${Math.round(d.progress * 100)}%`;
  if (d.status === 'paused') return d.reason === 'space' ? `Paused at ${Math.round(d.progress * 100)}%: out of space` : `Paused at ${Math.round(d.progress * 100)}%`;
  if (d.status === 'error') return d.error ?? 'Download failed';
  const left = remainingLabel(d).replace(/ left$/, '');
  return d.rec.firstPlayedAt ? `Leaves in ${left}` : `Watch within ${left}`;
};

export function DownloadsPage() {
  const { source, toast, settings } = useApp();
  const expiry = expiryOf(settings);
  const nav = useNavigate();
  const { items, ready, supported, reload } = useDownloads();
  const queue = useQueue();
  // the one being saved has its own row already
  const waiting = queue.items.filter((q) => !items.some((d) => d.rec.titleId === q.title.id && (d.rec.episodeId ?? '') === (q.episodeId ?? '')));
  const [play, setPlay] = useState<LocalDownload | null>(null);
  const [ask, setAsk] = useState<LocalDownload | 'all' | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener('online', on);
    addEventListener('offline', off);
    return () => (removeEventListener('online', on), removeEventListener('offline', off));
  }, []);
  useEffect(() => {
    void (navigator as unknown as { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }).storage?.estimate?.().then((e) => setUsage({ used: e.usage ?? 0, quota: e.quota ?? 0 })).catch(() => undefined);
  }, [items.length]);
  useInitialFocus(items.length ? 'DL-0' : waiting.length ? 'DL-W0' : ready && supported ? 'DL-EMPTY-movies' : !supported ? 'DL-UNSUPPORTED-home' : null, [items.length, waiting.length > 0, ready, supported]);
  const total = items.reduce((n, d) => n + (d.bytesDone || 0), 0);
  const del = async (d: LocalDownload | 'all') => {
    const e = getEngine(source);
    // the dialog and the rows go at once; the bytes are cleared behind them
    setAsk(null);
    await Promise.all([d === 'all' ? getQueue(source).cancel(queue.items.map((q) => q.key)) : undefined, ...(d === 'all' ? items : [d]).map((x) => e.remove(x.rec.id))]);
    reload();
    toast(d === 'all' ? 'All downloads deleted' : `${d.rec.title} deleted`, 'ok');
  };
  return (
    <div className="page downloads-page" data-testid="downloads-page">
      <h1 className="page-title">Downloads</h1>
      <p className="muted page-sub">Saved on this device so you can watch without <span style={{ whiteSpace: 'nowrap' }}>Wi-Fi</span>. {expiryLine(expiry.keepDays, expiry.afterPlayHours)}</p>
      {!online && <div className="dl-offline-banner" data-testid="offline-banner">You’re offline. Your downloads still play.</div>}
      {!supported ? (
        <>
          <p className="muted">Downloads need a browser or app that can store files. Install the app from your browser’s menu, or use the Fire TV / phone app.</p>
          <FocusSection focusKey="DL-UNSUPPORTED" className="state-actions" row>
            <Focusable className="btn btn-pill" focusKey="DL-UNSUPPORTED-home" onEnter={() => nav('/')} testId="downloads-home">Back to Home</Focusable>
          </FocusSection>
        </>
      ) : !ready ? (
        <Spinner />
      ) : items.length + waiting.length === 0 ? (
        <div className="dl-empty" data-testid="downloads-empty">
          <StateScene kind="downloads" />
          <h2>Nothing downloaded yet</h2>
          <p className="muted">Open a movie or show and choose Download.</p>
          <FocusSection focusKey="DL-EMPTY" className="state-actions" row>
            <Focusable className="btn btn-capsule btn-solid" focusKey="DL-EMPTY-movies" onEnter={() => nav('/movies')} testId="downloads-browse-movies">
              Browse movies
            </Focusable>
            <Focusable className="btn btn-capsule" focusKey="DL-EMPTY-shows" onEnter={() => nav('/shows')} testId="downloads-browse-shows">
              Browse shows
            </Focusable>
          </FocusSection>
        </div>
      ) : (
        <>
          <div className="dl-summary muted">
            {[items.length ? `${items.length} ${items.length === 1 ? 'download' : 'downloads'} · ${fmtBytes(total)}` : '', waiting.length ? `${waiting.length} waiting` : ''].filter(Boolean).join(' · ')}
            {usage?.quota ? ` · ${fmtBytes(usage.used)} of ${fmtBytes(usage.quota)} used on this device` : ''}
          </div>
          <FocusSection focusKey="DL" className="dl-list">
            {items.map((d, i) => {
              const ready = d.status === 'done';
              return (
                <div key={d.rec.id} className="dl-item" data-testid={`download-${d.rec.id}`}>
                  <div className="dl-poster">{d.rec.poster && <img src={d.rec.poster} alt="" loading="lazy" />}</div>
                  <div className="dl-info">
                    <strong className="dl-title">{d.rec.title}</strong>
                    {d.rec.subtitle && <span className="muted">{d.rec.subtitle}</span>}
                    <span className={`dl-state${d.status === 'error' ? ' bad' : ''}`}>{stateLine(d)}</span>
                    {(d.status === 'downloading' || d.status === 'queued') && <div className="dl-bar"><i style={{ transform: `scaleX(${Math.round(d.progress * 100) / 100})` }} /></div>}
                  </div>
                  <div className="dl-actions">
                    {ready && (
                      <MetalPill><Focusable focusKey={`DL-${i}`} className="btn btn-pill btn-primary" onEnter={() => setPlay(d)} testId={`download-play-${d.rec.id}`} label={`Play ${d.rec.title}`}>
                        <Icon name="play" size={16} /> Play
                      </Focusable></MetalPill>
                    )}
                    {d.status === 'downloading' && (
                      <Focusable focusKey={`DL-${i}`} className="btn btn-pill" onEnter={() => getEngine(source).pause(d.rec.id)} label="Pause">
                        Pause
                      </Focusable>
                    )}
                    {(d.status === 'paused' || d.status === 'error') && (
                      <Focusable focusKey={`DL-${i}`} className="btn btn-pill" onEnter={() => void resumeDownload(source, d.rec.id, toast)} testId={`download-resume-${d.rec.id}`} label={`Resume ${d.rec.title}`}>
                        {d.status === 'error' ? 'Try again' : 'Resume'}
                      </Focusable>
                    )}
                    <Focusable focusKey={ready || d.status === 'downloading' || d.status === 'paused' || d.status === 'error' ? undefined : `DL-${i}`} className="btn btn-circle" onEnter={() => setAsk(d)} testId={`download-delete-${d.rec.id}`} label={`Delete ${d.rec.title}`}>
                      <Icon name="close" size={18} />
                    </Focusable>
                  </div>
                </div>
              );
            })}
            {waiting.map((q, i) => (
              <div key={q.key} className="dl-item" data-testid={`download-waiting-${i}`}>
                <div className="dl-poster">{q.poster && <img src={q.poster} alt="" loading="lazy" />}</div>
                <div className="dl-info">
                  <strong className="dl-title">{q.title.title}</strong>
                  {q.label && <span className="muted">{q.label}</span>}
                  <span className="dl-state">{queue.phases.get(q.key) === 'preparing' ? 'Preparing' : queue.phases.get(q.key) === 'starting' ? 'Starting' : 'Waiting'}</span>
                </div>
                <div className="dl-actions">
                  <Focusable focusKey={`DL-W${i}`} className="btn btn-circle" onEnter={() => void getQueue(source).cancel([q.key])} testId={`download-cancel-${i}`} label={`Cancel ${q.title.title}${q.label ? ` ${q.label}` : ''}`}>
                    <Icon name="close" size={18} />
                  </Focusable>
                </div>
              </div>
            ))}
          </FocusSection>
          <Focusable className="btn btn-pill dl-clear" onEnter={() => setAsk('all')} testId="downloads-clear">
            Delete all downloads
          </Focusable>
        </>
      )}
      <Modal open={!!ask} onClose={() => setAsk(null)} title={ask === 'all' ? 'Delete all downloads?' : ask ? `Delete ${ask.rec.title}?` : ''} focusKey="DL-DEL">
        <p className="muted">It’s removed from this device. You can download it again any time you’re online.</p>
        <FocusSection focusKey="DL-DEL-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setAsk(null)}>
            Keep
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => ask && void del(ask)} testId="download-delete-confirm">
            Delete
          </Focusable>
        </FocusSection>
      </Modal>
      {play && <OfflinePlayer d={play} onClose={() => (setPlay(null), reload())} />}
    </div>
  );
}
