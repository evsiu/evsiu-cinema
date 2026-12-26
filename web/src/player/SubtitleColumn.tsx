// The subtitle half of the player's Language menu: Off, one row per language, the other versions behind one row, and "Subtitle options"
// (when they show by themselves, their size and their look), which act on the picture behind the menu at once.
import { useEffect, useState } from 'react';
import { mainSubtitles, plainTrackName } from '../../../shared/subtitle-list';
import { subtitleMode } from '../../../shared/title-prefs';
import type { Settings, Track } from '../../../shared/types';
import { Icon } from '../components/Icon';
import { Focusable, setFocus } from '../nav/spatial';

const MODES = [['needed', 'Only when I need them'], ['always', 'Always'], ['off', 'Off']] as const;
const SIZES = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']] as const;
const LOOKS = [['plain', 'Plain'], ['shadow', 'Shadow'], ['box', 'Boxed']] as const;

export function SubtitleColumn({ rows, note, sub, live, onPick, settings, setSettings, first }: { /** in the order to list them (shared/track-order.ts) */ rows: Track[]; /** what this copy lacks in your language */ note?: string; sub: number; live: boolean; onPick: (t: Track | null) => void; settings: Settings; setSettings: (s: Settings) => void; /** this column opens the panel: the focus starts here */ first?: boolean }) {
  const { main, others } = mainSubtitles(rows);
  const [all, setAll] = useState(() => others.some((t) => t.index === sub));
  const [options, setOptions] = useState<boolean | null>(null);
  // into the options and back out: the focus follows (not on the first paint: the panel places it then)
  useEffect(() => {
    if (options === null) return;
    const t = setTimeout(() => setFocus(options ? 'SUBOPT-back' : 'SUB-options'), 0);
    return () => clearTimeout(t);
  }, [options]);
  const row = (t: Track) => (
    <Focusable key={t.index} className={`vp-opt${sub === t.index ? ' on' : ''}`} onEnter={() => onPick(t)} selected={sub === t.index} testId={`sub-${t.language}${t.format && t.format !== 'vtt' ? `-${t.format}` : ''}`}>
      {plainTrackName(t.label)}
    </Focusable>
  );
  if (options) {
    const pick = <K extends 'subtitleMode' | 'subtitleSize' | 'subtitleStyle'>(key: K, cur: string, list: readonly (readonly [string, string])[]) =>
      list.map(([v, label]) => (
        <Focusable key={v} className={`vp-opt${cur === v ? ' on' : ''}`} selected={cur === v} onEnter={() => setSettings({ ...settings, [key]: v } as Settings)} testId={`${key}-${v}`}>
          {label}
        </Focusable>
      ));
    return (
      <div className="vp-panel-col" data-testid="subtitle-options">
        <Focusable className="vp-opt" focusKey="SUBOPT-back" onEnter={() => setOptions(false)} testId="subopt-back"><Icon name="back" size={16} /> Subtitles</Focusable>
        <h3>Show by themselves</h3>
        {pick('subtitleMode', subtitleMode(settings), MODES)}
        <h3>Size</h3>
        {pick('subtitleSize', settings.subtitleSize, SIZES)}
        <h3>Look</h3>
        {pick('subtitleStyle', settings.subtitleStyle, LOOKS)}
      </div>
    );
  }
  return (
    <div className="vp-panel-col">
      <h3>Subtitles</h3>
      <Focusable focusKey={first ? 'PANEL-first' : undefined} className={`vp-opt${sub === -1 ? ' on' : ''}`} onEnter={() => onPick(null)} selected={sub === -1} testId="sub-off">
        Off
      </Focusable>
      {note && <p className="vp-note" data-testid="sub-lang-note">{note}</p>}
      {rows.length === 0 && <p className="vp-note">{live ? 'This channel has no subtitles to turn on.' : 'No subtitles for this title.'}</p>}
      {main.map(row)}
      {others.length > 0 && (
        <Focusable className="vp-opt vp-opt-more" onEnter={() => setAll(!all)} testId="sub-others" label={`Other versions, ${all ? 'shown' : 'hidden'}`}>
          Other versions <Icon name={all ? 'chevronDown' : 'chevronRight'} size={16} />
        </Focusable>
      )}
      {all && others.map(row)}
      {!live && (
        <Focusable className="vp-opt vp-opt-more" focusKey="SUB-options" onEnter={() => setOptions(true)} testId="sub-options">
          Subtitle options <Icon name="chevronRight" size={16} />
        </Focusable>
      )}
    </div>
  );
}
