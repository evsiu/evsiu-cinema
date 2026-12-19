// Downloads: what is saved on THIS device, how long each copy lasts, and Play / Delete. Works with no network.
import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Modal, Spinner, StateScene } from '../components/ui';
import { useNavigate } from 'react-router-dom';
import { fmtBytes, getEngine } from '../downloads';
import { OfflinePlayer, remainingLabel, useDownloads } from '../downloads/ui';
import { resumeDownload } from '../downloads/TitleDownloads';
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
  const { source, toast } = useApp();
  const nav = useNavigate();
  const { items, ready, supported, reload } = useDownloads();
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
  useInitialFocus(items.length ? 'DL-0' : ready && supported ? 'DL-EMPTY-movies' : !supported ? 'DL-UNSUPPORTED-home' : null, [items.length, ready, supported]);
  const total = items.reduce((n, d) => n + (d.bytesDone || 0), 0);
  const del = async (d: LocalDownload | 'all') => {
    const e = getEngine(source);
    for (const x of d === 'all' ? items : [d]) await e.remove(x.rec.id);
    setAsk(null);
    reload();
    toast(d === 'all' ? 'All downloads deleted' : `${d.rec.title} deleted`, 'ok');
  };
  return (
    <div className="page downloads-page" data-testid="downloads-page">
      <h1 className="page-title">Downloads</h1>
      <p className="muted page-sub">Saved on this device so you can watch without <span style={{ whiteSpace: 'nowrap' }}>Wi-Fi</span>. Each copy stops working on its own — 14 days after you save it, or 48 hours after you start watching — and nothing stays on the server.</p>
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
      ) : items.length === 0 ? (
        <div className="dl-empty" data-testid="downloads-empty">
          <StateScene kind="downloads" />
          <h2>Nothing downloaded yet</h2>
          <p className="muted">Open a movie or episode and choose ⋯ → Download.</p>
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
            {items.length} {items.length === 1 ? 'download' : 'downloads'} · {fmtBytes(total)}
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
                    {d.status === 'paused' && (
                      <Focusable focusKey={`DL-${i}`} className="btn btn-pill" onEnter={() => void resumeDownload(source, d.rec.id, toast)} testId={`download-resume-${d.rec.id}`} label={`Resume ${d.rec.title}`}>
                        Resume
                      </Focusable>
                    )}
                    <Focusable focusKey={ready || d.status === 'downloading' || d.status === 'paused' ? undefined : `DL-${i}`} className="btn btn-circle" onEnter={() => setAsk(d)} testId={`download-delete-${d.rec.id}`} label={`Delete ${d.rec.title}`}>
                      <Icon name="close" size={18} />
                    </Focusable>
                  </div>
                </div>
              );
            })}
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
