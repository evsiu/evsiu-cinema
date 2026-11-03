// "Not released yet": the one place the web turns TitleSummary.unreleased / Episode.unreleased (shared/release-gate.ts, set by the BFF)
// into UI. Play / Get / Download controls (never the + My List button) of an unreleased title are greyed (Focusable `unavailable`: still focusable
// and readable on a TV, aria-disabled, never runs its action), with this note beside them and a toast on press: never a silent no-op.
// Plain flex / opacity only (Chromium 85 / Fire TV).
import { useMemo } from 'react';
import { comingBadge, unreleasedLabel, type UnreleasedInfo } from '../../../shared/release-gate';
import { useApp } from '../app/context';
import { Icon } from './Icon';

type Gated = { unreleased?: UnreleasedInfo } | undefined | null;

/** the reason to show while `x` is not out ('' once it is, or when it never was gated) */
export const gateLabel = (x: Gated, now: number = Date.now()): string => unreleasedLabel(x, now);

/**
 * Props for a Focusable that plays / gets `x`: `{ unavailable, onBlocked }` while unreleased, `{}` otherwise.
 * The press explains itself with a toast.
 */
export type GateProps = { unavailable?: string; onBlocked?: () => void };
export function gateProps(label: string, toast: (text: string, kind?: 'info' | 'ok' | 'err') => void): GateProps {
  return label ? { unavailable: label, onBlocked: () => toast(label, 'info') } : {};
}

export function useGate(x: Gated): { label: string; props: GateProps } {
  const { toast } = useApp();
  const label = gateLabel(x);
  return { label, props: useMemo(() => gateProps(label, toast), [label, toast]) };
}

/** the visible reason, next to / under a disabled control */
export function UnreleasedNote({ label, className = '', testId = 'unreleased-note' }: { label: string; className?: string; testId?: string }) {
  if (!label) return null;
  return (
    <span className={`unreleased-note ${className}`} data-testid={testId} role="note">
      <Icon name="clock" size={14} /> {label}
    </span>
  );
}

/** the small "Coming Nov 20" badge on a tile / card (nothing once the title is out) */
export function ComingBadge({ x }: { x: Gated }) {
  const text = comingBadge(x);
  return text ? (
    <span className="coming-badge" data-testid="coming-badge">
      {text}
    </span>
  ) : null;
}
