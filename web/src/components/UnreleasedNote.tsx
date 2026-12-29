// "Not released yet": the one place the web turns TitleSummary.unreleased / Episode.unreleased (shared/release-gate.ts, set by the BFF)
// into UI. Play / Get / Download controls (never the + My List button) of an unreleased title are greyed (Focusable `unavailable`: still focusable
// and readable on a TV, aria-disabled, never runs its action), and a press says why: never a silent no-op.
// The day is said ONCE per title: on the button of a page or banner, on the badge of a tile (Edison, 28 Dec 2026: "we really don't need it
// repeated 3 times").
// Plain flex / opacity only (Chromium 85 / Fire TV).
import { useMemo } from 'react';
import { comingBadge, unreleasedLabel, type UnreleasedInfo } from '../../../shared/release-gate';
import { useApp } from '../app/context';

type Gated = { unreleased?: UnreleasedInfo } | undefined | null;

/** the reason to show while `x` is not out ('' once it is, or when it never was gated) */
export const gateLabel = (x: Gated, now: number = Date.now()): string => unreleasedLabel(x, now);

/**
 * Props for a Focusable that plays / gets `x`: `{ unavailable, onBlocked }` while unreleased, `{}` otherwise.
 * The press explains itself with a toast; the day already stands on the control or its tile.
 */
export type GateProps = { unavailable?: string; onBlocked?: () => void };
export function gateProps(label: string, toast: (text: string, kind?: 'info' | 'ok' | 'err') => void): GateProps {
  return label ? { unavailable: label, onBlocked: () => toast('Not out yet', 'info') } : {};
}

export function useGate(x: Gated): { label: string; props: GateProps } {
  const { toast } = useApp();
  const label = gateLabel(x);
  return { label, props: useMemo(() => gateProps(label, toast), [label, toast]) };
}

/** the small "Coming Nov 20" badge on a tile / card (nothing once the title is out) */
export function ComingBadge({ x }: { x: Gated }) {
  const text = comingBadge(x);
  return text ? (
    <span className="coming-badge" data-testid="coming-badge">
      {/* a small poster on a phone has room for the day alone (three lines of badge covered its picture) */}
      {/\d/.test(text) ? <><span className="cb-word">Coming </span>{text.replace('Coming ', '')}</> : text}
    </span>
  ) : null;
}
