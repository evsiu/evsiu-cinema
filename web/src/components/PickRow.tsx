// A setting's row. On / Off switches in place; more than two choices open a list with the current one ticked, and one press picks and closes it
// (it used to step to the next value on every press: a language could take 16).
import { useState, type ReactNode } from 'react';
import { Focusable, setFocus } from '../nav/spatial';
import { Icon } from './Icon';
import { Modal } from './ui';
import '../styles/pick-list.css';

export interface PickOption<V> {
  v: V;
  label: string;
  /** one quiet line under the choice, in the list */
  hint?: string;
}

/** the list itself: one column that scrolls, the current choice ticked and focused */
export function PickList<V>({ id, title, open, options, value, onPick, onClose }: { id: string; title: string; open: boolean; options: PickOption<V>[]; value: V; onPick: (v: V) => void; onClose: () => void }) {
  const at = Math.max(0, options.findIndex((o) => o.v === value));
  return (
    <Modal open={open} onClose={onClose} title={title} focusKey={`PICK-${id}`} className="pick-sheet" preferred={`PICK-${id}-${at}`}>
      <div className="pick-list" data-scroll="" role="radiogroup" aria-label={title} data-testid={`pick-${id}`}>
        {options.map((o, i) => (
          <Focusable key={String(o.v)} focusKey={`PICK-${id}-${i}`} className={`pick-opt${i === at ? ' on' : ''}`} role="radio" selected={i === at} onEnter={() => onPick(o.v)} testId={`pick-${id}-${String(o.v)}`} label={o.label}>
            <span className="pick-label">
              {o.label}
              {o.hint && <small>{o.hint}</small>}
            </span>
            {i === at && <Icon name="check" size={20} />}
          </Focusable>
        ))}
      </div>
    </Modal>
  );
}

export function PickRow<V>({ id, label, hint, options, value, onPick, valueProps, says }: { id: string; label: string; hint?: ReactNode; /** the hint always shows, not only on the row in focus (a name that doesn't say what it does) */ says?: boolean; options: PickOption<V>[]; value: V; onPick: (v: V) => void; /** data-* on the value (tests, diagnostics) */ valueProps?: Record<string, string | number> }) {
  const [open, setOpen] = useState(false);
  const i = Math.max(0, options.findIndex((o) => o.v === value));
  const cur = options[i]!;
  const back = () => setTimeout(() => setFocus(`SET-${id}`), 0);
  return (
    <>
      <Focusable focusKey={`SET-${id}`} className={`setting${says ? ' setting-says' : ''}`} onEnter={() => (options.length > 2 ? setOpen(true) : onPick(options[(i + 1) % options.length]!.v))} testId={`setting-${id}`} label={`${label}: ${cur.label}`}>
        <span className="setting-label">
          {label}
          {hint && <small>{hint}</small>}
        </span>
        <span className="setting-val" {...valueProps}>
          {cur.label} <Icon name="chevronRight" size={16} />
        </span>
      </Focusable>
      {options.length > 2 && <PickList id={id} title={label} open={open} options={options} value={cur.v} onClose={() => (setOpen(false), back())} onPick={(v) => { setOpen(false); if (v !== value) onPick(v); back(); }} />}
    </>
  );
}
