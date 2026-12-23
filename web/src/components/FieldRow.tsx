// A text field a remote can reach: the row is the D-pad's stop, OK puts the cursor in the field (which opens the TV's keyboard),
// Up / Down leave it again (nav/spatial.tsx lets them through). A bare <input> has no focus key, so a remote passes it by.
import type { ReactNode } from 'react';
import { Focusable } from '../nav/spatial';

export function FieldRow({ focusKey, className = '', children }: { focusKey: string; className?: string; children: ReactNode }) {
  return (
    <Focusable as="div" className={`field-row ${className}`} focusKey={focusKey} onEnter={() => document.querySelector<HTMLInputElement>(`[data-fk="${focusKey}"] input`)?.focus()}>
      {children}
    </Focusable>
  );
}
