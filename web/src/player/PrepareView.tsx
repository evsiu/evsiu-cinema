import { useEffect, useState } from 'react';
import { prepareVerdict, type Stamped } from '../../../shared/prepare-budget';
import type { PrepareEvent, PrepareStep, TitleDetail } from '../../../shared/types';
import { Icon } from '../components/Icon';
import { Art, CoonleyRing } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';

const USENET: { step: PrepareStep; label: string }[] = [
  { step: 'requested', label: 'Requested' },
  { step: 'searching', label: 'Searching indexers' },
  { step: 'found', label: 'Release found' },
  { step: 'mounted', label: 'Mounted via NzbDav' },
  { step: 'library', label: 'Added to library' },
  { step: 'ready', label: 'Ready to play' },
];
const TORRENT: { step: PrepareStep; label: string }[] = [
  { step: 'requested', label: 'Requested' },
  { step: 'searching', label: 'Searching indexers' },
  { step: 'found', label: 'Torrent found' },
  { step: 'downloading', label: 'Downloading' },
  { step: 'library', label: 'Added to library' },
  { step: 'ready', label: 'Ready to play' },
];

interface Props {
  title: TitleDetail;
  events: PrepareEvent[];
  /** the same events with arrival times (time budget, shared/prepare-budget.ts) */
  stamps?: Stamped[];
  onLeave: () => void;
  /** register "tell me when it's ready" (BFF watch + in-app / Web Push), then leave */
  onNotify?: () => void;
}

export function PrepareView({ title, events, stamps, onLeave, onNotify }: Props) {
  useInitialFocus('PREP-notify', []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  const last = events[events.length - 1];
  const tier = last?.tier ?? title.availability.tier ?? 'usenet';
  const steps = tier === 'torrent' ? TORRENT : USENET;
  const reached = new Set(events.map((e) => e.step));
  const activeIdx = Math.max(0, ...steps.map((s, i) => (reached.has(s.step) ? i : -1)));
  const progress = last?.progress ?? title.availability.progress ?? 0.02;
  const eta = last?.etaSec;
  const verdict = prepareVerdict(stamps ?? events.map((e) => ({ e, at: now })), now);
  const waiting = verdict.state !== 'ok';
  return (
    <div className="prepare" data-testid="prepare" data-step={last?.step ?? 'requested'} data-stage={last?.stage ?? ''} data-verdict={verdict.state}>
      <div className="prepare-bg" aria-hidden="true">
        <Art image={title.backdrop} eager />
        <div className="prepare-veil" />
      </div>
      <div className="prepare-card">
        <div className="prepare-ring">
          <CoonleyRing progress={progress} size={168} steps={steps.length - 1} label={`Preparing ${title.title}, ${Math.round(progress * 100)}%`} />
          <span className="prepare-pct" data-testid="prepare-pct">
            {Math.round(progress * 100)}%
          </span>
        </div>
        <div className="prepare-text">
          <span className="kicker">{verdict.state === 'stuck' ? 'Waiting on your NAS' : verdict.state === 'slow' ? 'Taking longer than usual' : 'Preparing'}</span>
          <h1 className="prepare-title">{title.title}</h1>
          <p className="prepare-msg" data-testid="prepare-msg" role="status" aria-live="polite">
            {last?.message ?? 'Sending request…'}
          </p>
          {verdict.state === 'slow' && (
            <p className="prepare-msg muted" data-testid="prepare-verdict" data-state="slow">
              {verdict.reason} You don’t have to wait here: we’ll tell you when it’s ready.
            </p>
          )}
          {verdict.state === 'stuck' && (
            <p className="prepare-msg muted" data-testid="prepare-verdict" data-state="stuck">
              This won’t start on its own soon. Leave it with us: the NAS keeps trying and we’ll tell you the moment it’s ready.
            </p>
          )}
          <p className="prepare-tier">
            <span className={`tier-pill ${tier}`}>{tier === 'torrent' ? 'Tier 1 · Torrent (qBittorrent)' : 'Tier 0 · Usenet via NzbDav'}</span>
            {eta && !waiting ? <span className="muted"> · about {eta < 60 ? `${eta} s` : `${Math.round(eta / 60)} min`} left</span> : null}
          </p>
          <ol className="prepare-steps">
            {steps.map((s, i) => (
              <li key={s.step} className={i < activeIdx || last?.step === 'ready' ? 'done' : i === activeIdx ? 'active' : ''} data-testid={`step-${s.step}`}>
                <span className="step-mark" aria-hidden="true">
                  {i < activeIdx || last?.step === 'ready' ? <Icon name="check" size={14} /> : null}
                </span>
                {s.label}
              </li>
            ))}
          </ol>
          <FocusSection focusKey="PREP" className="prepare-actions" row>
            <Focusable className={`btn${waiting ? ' btn-primary' : ''}`} focusKey="PREP-notify" onEnter={onNotify ?? onLeave} testId={onNotify ? 'prepare-notify' : 'prepare-leave'}>
              <Icon name="bell" size={18} /> Notify me when it’s ready
            </Focusable>
            {onNotify && (
              <Focusable className="btn" focusKey="PREP-leave" onEnter={onLeave} testId="prepare-leave">
                Back
              </Focusable>
            )}
          </FocusSection>
          <p className="muted small">{waiting ? 'You can leave; it keeps preparing on the NAS.' : 'Playback starts automatically. You can leave; it keeps preparing.'}</p>
        </div>
      </div>
    </div>
  );
}
