import { useEffect, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { availabilityLabel } from '../../../shared/availability';
import type { Availability } from '../../../shared/types';
import { useApp } from '../app/context';
import { friendlyError } from '../app/errors';

export { friendlyError };
import { Focusable, FocusSection, useBackHandler, useInitialFocus } from '../nav/spatial';

export { Art } from './art';

/** Coonley ring: hairline tracks + 6px value arc (concentric, after the Coonley Playhouse windows). */
export function CoonleyRing({ progress, size = 56, steps, label }: { progress: number; size?: number; steps?: number; label?: string }) {
  const r1 = 44;
  const r2 = 32;
  const r3 = 20;
  const c1 = 2 * Math.PI * r1;
  const c2 = 2 * Math.PI * r2;
  const p = Math.max(0, Math.min(1, progress));
  const stepFrac = steps ? Math.min(1, Math.floor(p * steps) / steps) : p;
  return (
    <svg className="coonley" width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={label ?? `Preparing ${Math.round(p * 100)}%`}>
      <circle cx="50" cy="50" r={r1} className="cr-track" />
      <circle cx="50" cy="50" r={r1} className="cr-value" strokeDasharray={`${c1 * p} ${c1}`} transform="rotate(-90 50 50)" />
      <circle cx="50" cy="50" r={r2} className="cr-track" />
      <circle cx="50" cy="50" r={r2} className="cr-value cr-thin" strokeDasharray={`${c2 * stepFrac} ${c2}`} transform="rotate(-90 50 50)" />
      <circle cx="50" cy="50" r={r3} className="cr-track" />
      <circle cx="50" cy="50" r={8} className="cr-core" />
    </svg>
  );
}

/** Availability is always mark + word, never colour alone. */
export function AvailabilityMark({ a, long, compact }: { a: Availability; long?: boolean; compact?: boolean }) {
  const label = availabilityLabel(a, long);
  return (
    <span className={`avail avail-${a.state}${compact ? ' compact' : ''}`} data-availability={a.state}>
      {a.state === 'preparing' ? (
        <CoonleyRing progress={a.progress ?? 0} size={compact ? 14 : 18} label={label} />
      ) : (
        <span className="avail-mark" aria-hidden="true" />
      )}
      <span className="avail-word">{label}</span>
    </span>
  );
}

export function Seal({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="seal" title={title}>
      {children}
    </span>
  );
}

export function Badge({ children, kind }: { children: ReactNode; kind?: 'outline' | 'solid' }) {
  return <span className={`badge ${kind ?? 'outline'}`}>{children}</span>;
}

export function ProgressBar({ value, className = '' }: { value: number; className?: string }) {
  return (
    <span className={`progress ${className}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </span>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="spinner" role="status" aria-label={label}>
      <CoonleyRing progress={0.3} size={48} label={label} />
    </div>
  );
}

/** Back (history) and Home actions every dead-end state offers; the first action takes focus on arrival (TV). */
function StateActions({ prefix, primary }: { prefix: string; primary?: { label: string; onEnter: () => void; testId?: string } }) {
  const nav = useNavigate();
  const first = primary ? `${prefix}-primary` : `${prefix}-back`;
  useInitialFocus(first, [first]);
  const back = () => (window.history.length > 1 ? nav(-1) : nav('/'));
  return (
    <FocusSection focusKey={prefix} className="state-actions" row>
      {primary && (
        <Focusable className="btn btn-capsule btn-solid" focusKey={`${prefix}-primary`} onEnter={primary.onEnter} testId={primary.testId}>
          {primary.label}
        </Focusable>
      )}
      <Focusable className={`btn btn-pill${primary ? '' : ' btn-solid'}`} focusKey={`${prefix}-back`} onEnter={back} testId={`${prefix.toLowerCase()}-back`}>
        Back
      </Focusable>
      <Focusable className="btn btn-pill" focusKey={`${prefix}-home`} onEnter={() => nav('/')} testId={`${prefix.toLowerCase()}-home`}>
        Home
      </Focusable>
    </FocusSection>
  );
}

export function ErrorNote({ error, retry }: { error: Error; retry?: () => void }) {
  const { profile } = useApp();
  const f = friendlyError(error, !!profile?.isKids);
  const canRetry = retry && f.kind !== 'blocked' && f.kind !== 'missing';
  return (
    <div className={`page state-page error-note state-${f.kind}`} role="alert" data-testid="error-note" data-error-kind={f.kind}>
      <span className="state-mark" aria-hidden="true" />
      <h1 className="state-title">{f.title}</h1>
      <p className="state-body">{f.body}</p>
      <StateActions prefix="ERR" primary={canRetry ? { label: 'Try again', onEnter: retry, testId: 'error-retry' } : undefined} />
    </div>
  );
}

/** An empty page (nothing downloaded, nothing to show): a sentence, then actions that always lead somewhere. */
export function EmptyState({ title, body, primary, testId = 'empty-state' }: { title: string; body?: string; primary?: { label: string; onEnter: () => void; testId?: string }; testId?: string }) {
  return (
    <div className="state-page empty-state" data-testid={testId}>
      <span className="state-mark" aria-hidden="true" />
      <h2 className="state-title">{title}</h2>
      {body && <p className="state-body">{body}</p>}
      <StateActions prefix="EMPTY" primary={primary} />
    </div>
  );
}

export function Modal({ open, onClose, children, title, className = '', focusKey = 'MODAL' }: { open: boolean; onClose: () => void; children: ReactNode; title?: string; className?: string; focusKey?: string }) {
  useBackHandler(() => {
    onClose();
  }, open);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="modal-scrim" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <FocusSection focusKey={focusKey} boundary className={`modal glass glass-dark ${className}`}>
        <div onClick={(e) => e.stopPropagation()}>
          {title && <h2 className="modal-title">{title}</h2>}
          {children}
        </div>
      </FocusSection>
    </div>
  );
}

export function Toasts({ toasts }: { toasts: { id: number; text: string; kind?: string }[] }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast glass glass-dark ${t.kind ?? ''}`}>
          {t.kind && <span className={`avail-mark mark-${t.kind}`} aria-hidden="true" />}
          {t.text}
        </div>
      ))}
    </div>
  );
}
