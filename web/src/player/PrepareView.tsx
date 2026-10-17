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

export function PrepareView({ title, events, onLeave }: { title: TitleDetail; events: PrepareEvent[]; onLeave: () => void }) {
  useInitialFocus('PREP-leave', []);
  const last = events[events.length - 1];
  const tier = last?.tier ?? title.availability.tier ?? 'usenet';
  const steps = tier === 'torrent' ? TORRENT : USENET;
  const reached = new Set(events.map((e) => e.step));
  const activeIdx = Math.max(0, ...steps.map((s, i) => (reached.has(s.step) ? i : -1)));
  const progress = last?.progress ?? title.availability.progress ?? 0.02;
  const eta = last?.etaSec;
  return (
    <div className="prepare" data-testid="prepare" data-step={last?.step ?? 'requested'}>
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
          <span className="kicker">Preparing</span>
          <h1 className="prepare-title">{title.title}</h1>
          <p className="prepare-msg" data-testid="prepare-msg">
            {last?.message ?? 'Sending request…'}
          </p>
          <p className="prepare-tier">
            <span className={`tier-pill ${tier}`}>{tier === 'torrent' ? 'Tier 1 · Torrent (qBittorrent)' : 'Tier 0 · Usenet via NzbDav'}</span>
            {eta ? <span className="muted"> · about {eta < 60 ? `${eta} s` : `${Math.round(eta / 60)} min`} left</span> : null}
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
            <Focusable className="btn" focusKey="PREP-leave" onEnter={onLeave} testId="prepare-leave">
              <Icon name="bell" size={18} /> Notify me when it’s ready
            </Focusable>
          </FocusSection>
          <p className="muted small">Playback starts automatically. You can leave; it keeps preparing.</p>
        </div>
      </div>
    </div>
  );
}
