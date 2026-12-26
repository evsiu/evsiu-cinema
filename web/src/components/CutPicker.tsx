// Which version of the film Play starts (theatrical, extended, director's cut): one glass capsule beside Play that opens a menu, the
// season picker's twin (Edison, 26 Dec 2026). Drawn only when there is a choice.
import { useEffect, useRef, useState } from 'react';
import type { TitleCut } from '../../../shared/types';
import { formatRuntime } from '../../../shared/resume';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { Icon } from './Icon';
import { AvailabilityMark } from './ui';
import '../styles/cuts.css';

export function CutPicker({ cuts, now, onPick }: { cuts: TitleCut[]; now: TitleCut; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    setTimeout(() => setFocus('TITLE-cut'), 0);
  };
  useBackHandler(() => (close(), true), open);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div className="cut-picker" ref={wrap}>
      <Focusable
        className={`btn btn-pill season-btn cut-btn${open ? ' open' : ''}`}
        focusKey="TITLE-cut"
        onEnter={() => {
          setOpen(!open);
          if (!open) setTimeout(() => setFocus(`CUTMENU-${now.id}`), 30);
        }}
        testId="cut-select"
        label={`Version: ${now.label}. Choose another`}
        title="Version"
      >
        <span className="cut-word">{now.label}</span>
        <Icon name="chevronDown" size={18} />
      </Focusable>
      {open && (
        <FocusSection focusKey="CUTMENU" className="season-menu cut-menu glass" testId="cut-menu" boundary>
          {cuts.map((c) => (
            <Focusable key={c.id} focusKey={`CUTMENU-${c.id}`} className={`season-opt${c === now ? ' on' : ''}`} selected={c === now} onEnter={() => (onPick(c.id), close())} testId={`cut-${c.id}`}>
              <span>
                {c.label}
                {c.runtimeMin ? <span className="cut-len">{formatRuntime(c.runtimeMin)}</span> : null}
              </span>
              {c === now ? <Icon name="check" size={16} /> : c.availability?.state === 'preparing' ? <AvailabilityMark a={c.availability} compact /> : null}
            </Focusable>
          ))}
        </FocusSection>
      )}
    </div>
  );
}
