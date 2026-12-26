// The versions of a film (theatrical, extended, director's cut) under the title page's buttons. Drawn only when there is a choice.
import type { TitleCut } from '../../../shared/types';
import { formatRuntime } from '../../../shared/resume';
import { Focusable, FocusSection } from '../nav/spatial';
import { Icon } from './Icon';
import '../styles/cuts.css';

export function cutNow(cuts: TitleCut[] | undefined, id: string | undefined): TitleCut | undefined {
  return cuts && cuts.length > 1 ? cuts.find((c) => c.id === id) ?? cuts[0] : undefined;
}

export function CutPicker({ cuts, value, onPick }: { cuts?: TitleCut[]; value?: string; onPick: (id: string) => void }) {
  const now = cutNow(cuts, value);
  if (!now) return null;
  return (
    <FocusSection focusKey="TITLE-cuts" className="cuts" row top testId="title-cuts">
      <span className="cuts-h">Version</span>
      {cuts!.map((c) => (
        <Focusable key={c.id} className={`tmenu-chip cut${c === now ? ' on' : ''}`} selected={c === now} label={`Version: ${c.label}`} onEnter={() => onPick(c.id)} testId={`cut-${c.id}`}>
          {c === now && <Icon name="check" size={16} />}
          <span>{c.label}</span>
          {c.runtimeMin ? <span className="cut-len">{formatRuntime(c.runtimeMin)}</span> : null}
        </Focusable>
      ))}
    </FocusSection>
  );
}
