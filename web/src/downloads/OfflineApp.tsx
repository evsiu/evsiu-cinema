// Shown instead of "Reconnecting…" when the server can't be reached and this device has downloads: the downloads list and
// player, with no server and no app context. The start-up loop keeps trying in the background and replaces this screen
// by itself when the server answers.
import { useEffect, useState } from 'react';
import { DownloadEngine } from './engine';
import { CacheFiles, IdbMeta, type LocalDownload } from './store';
import { OfflinePlayer, remainingLabel } from './ui';

const offline = (): Promise<never> => Promise.reject(new Error('offline'));
export const offlineEngine = (): DownloadEngine =>
  new DownloadEngine({
    api: { create: offline, session: offline, complete: offline, failed: offline, played: offline, renew: offline, revoke: offline, list: offline },
    meta: new IdbMeta(),
    files: new CacheFiles(),
    fetchText: offline,
    fetchBuf: offline,
  });

/** true when this device holds at least one finished, still-valid download */
export async function hasOfflineDownloads(): Promise<boolean> {
  try {
    if (typeof indexedDB === 'undefined') return false;
    const e = offlineEngine();
    await e.sweep();
    return (await e.list()).some((d) => d.status === 'done');
  } catch {
    return false;
  }
}

export function OfflineApp() {
  const [engine] = useState(offlineEngine);
  const [items, setItems] = useState<LocalDownload[]>([]);
  const [play, setPlay] = useState<LocalDownload | null>(null);
  const load = () => void engine.sweep().then(() => engine.list()).then((l) => setItems(l.filter((d) => d.status === 'done')));
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="page downloads-page offline-app" data-testid="offline-app">
      <h1 className="page-title">You’re offline</h1>
      <p className="muted page-sub">Your cinema server isn’t reachable; it keeps trying in the background. Your downloads still play.</p>
      <div className="dl-list">
        {items.map((d) => (
          <div key={d.rec.id} className="dl-item" data-testid={`download-${d.rec.id}`}>
            <div className="dl-poster">{d.rec.poster && <img src={d.rec.poster} alt="" />}</div>
            <div className="dl-info">
              <strong className="dl-title">{d.rec.title}</strong>
              {d.rec.subtitle && <span className="muted">{d.rec.subtitle}</span>}
              <span className="dl-state">{d.rec.firstPlayedAt ? 'Leaves in ' : 'Watch within '}{remainingLabel(d).replace(/ left$/, '')}</span>
            </div>
            <div className="dl-actions">
              {/* the Play glass + metal ring of the main app (plain span: this offline bundle stays free of the fx chunk) */}
              <span className="metal-pill">
                <button className="btn btn-pill btn-primary" autoFocus={items[0] === d} onClick={() => setPlay(d)} data-testid={`download-play-${d.rec.id}`}>
                  Play
                </button>
              </span>
            </div>
          </div>
        ))}
      </div>
      {play && <OfflinePlayer d={play} engine={engine} onClose={() => { setPlay(null); load(); }} />}
    </div>
  );
}
