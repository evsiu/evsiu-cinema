// Play pressed with no network: instead of a spinner that never ends, "This needs a connection", and the copy saved on this device when there is
// one. The moment the network is back the play goes on by itself. (A play that is already running is never interrupted by this.)
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { isOnline } from '../app/online';
import { Focusable, FocusSection, useBackHandler, useInitialFocus } from '../nav/spatial';
import type { LocalDownload } from '../downloads/store';
import { usePlayRoute } from './PlayDock';

const SavedPlayer = lazy(() => import('../downloads/ui').then((m) => ({ default: m.OfflinePlayer })));

export function OfflineGate({ children }: { children: ReactNode }) {
  const [stopped, setStopped] = useState(() => !isOnline());
  useEffect(() => {
    if (!stopped) return;
    const on = () => setStopped(false);
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [stopped]);
  return stopped ? <NeedsConnection onTry={() => setStopped(false)} /> : <>{children}</>;
}

function NeedsConnection({ onTry }: { onTry: () => void }) {
  const { source } = useApp();
  const route = usePlayRoute();
  const id = route?.id ?? '';
  const episode = route?.qs.get('episode') ?? '';
  /** undefined while looking */
  const [saved, setSaved] = useState<LocalDownload | null | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    let live = true;
    void import('../downloads')
      .then((m) => (m.supportsDownloads(source) ? m.getEngine(source).list() : []))
      .then((l) => l.find((d) => d.status === 'done' && d.rec.titleId === id && (!episode || d.rec.episodeId === episode)) ?? null)
      .catch(() => null)
      .then((d) => live && setSaved(d));
    return () => void (live = false);
  }, [source, id, episode]);
  const back = () => route?.nav(-1);
  useBackHandler(() => (back(), true), !playing);
  useInitialFocus(saved === undefined ? null : saved ? 'OFFP-saved' : 'OFFP-downloads', [saved === undefined]);
  if (playing && saved) return <Suspense fallback={null}><SavedPlayer d={saved} onClose={back} /></Suspense>;
  return (
    <div className="player-page offline-gate" data-testid="needs-connection" data-boundary="">
      <h1>This needs a connection</h1>
      <p>{saved ? 'There’s a copy saved on this device.' : 'You’re offline. It starts by itself once you’re back online.'}</p>
      <FocusSection focusKey="OFFP" className="state-actions" row>
        {saved && <Focusable className="btn btn-pill btn-primary" focusKey="OFFP-saved" onEnter={() => setPlaying(true)} testId="offline-play-saved">Play the saved copy</Focusable>}
        <Focusable className="btn btn-pill" focusKey="OFFP-downloads" onEnter={() => route?.nav('/downloads', { replace: true })} testId="offline-open-downloads">Downloads</Focusable>
        <Focusable className="btn btn-pill" onEnter={onTry} testId="offline-try">Try again</Focusable>
        <Focusable className="btn btn-pill" onEnter={back} testId="offline-back">Back</Focusable>
      </FocusSection>
    </div>
  );
}
