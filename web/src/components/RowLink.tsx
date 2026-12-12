import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';

/**
 * Data rows (box scores, standings, leaders, injuries, game logs): only the name goes one level deeper, never the whole row
 * (friend's notes, 11 Dec 2026). The name carries a dotted underline so it reads as a link; the rest of the row is plain data you can
 * read, select and scroll past without opening anything. With no target the name is plain text and takes no D-pad stop.
 */
export function RowLink({ to, onOpen, children, className = '', testId, label, focusKey }: {
  /** in-app path to open */
  to?: string;
  /** or an action (used when the target is not a path) */
  onOpen?: () => void;
  children: ReactNode;
  className?: string;
  testId?: string;
  label?: string;
  focusKey?: string;
}) {
  const nav = useNavigate();
  if (!to && !onOpen) return <span className={className}>{children}</span>;
  return (
    <Focusable as="span" focusKey={focusKey} className={`row-link ${className}`.trim()} onEnter={() => (to ? nav(to) : onOpen?.())} testId={testId} label={label}>
      {children}
    </Focusable>
  );
}
