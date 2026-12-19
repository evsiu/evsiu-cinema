// Sports v2 (Settings › Sports › Use Sports v2, off by default): the Sports tab is the list of leagues with how many games are live, and
// (14 Dec 2026) a Recording view beside it: the household's recording rules (pages/sportsRecording.tsx). No Home / Watch switch; everything
// else is meant to grow out from the league rows. The v1 page (pages/misc.tsx) stays as it is.
import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { fadeSwap } from '../nav/pageFade';
import { usePageStateOf } from '../nav/restore';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { LeagueRows } from './sportsRows';
import { aroundLeagues, useAround } from './sportsLive';
import { SportsRecording } from './sportsRecording';
import '../styles/sports-b5.css';
import '../styles/sports-v2-page.css';

export function SportsPageV2() {
  const { settings, profile, source } = useApp();
  // Leagues | Recording (a kids profile records nothing: no Recording view)
  const canRecord = !profile?.isKids && !!source.getAutoRec;
  const [viewRaw, setView] = usePageStateOf<'leagues' | 'recording'>('view', 'leagues', true);
  const view = canRecord && viewRaw === 'recording' ? 'recording' : 'leagues';
  // today's games across the big leagues: the rows' live counts and next games (the same fetch v1's Leagues view reads)
  const leagues = useMemo(() => aroundLeagues(settings.favoriteTeams), [settings.favoriteTeams]);
  const around = useAround(leagues);
  // Edit: reorder the rows, and remove or add leagues
  const [editing, setEditing] = useState(false);
  // (the Recording view, restored on Back: its switch, since the league list isn't there)
  useInitialFocus(view === 'recording' ? 'SPORTS-view-recording' : 'LR-list', [view]);
  return (
    <div className="page sports-page sx2 sports-v2" data-testid="sports-page">
      <div className="sp-titlebar">
        <h1 className="page-title">Sports</h1>
        {canRecord && (
          <FocusSection focusKey="SPORTS-view" className="sg-seg glass-seg sp-views" row>
            {(['leagues', 'recording'] as const).map((v) => (
              <Focusable key={v} focusKey={`SPORTS-view-${v}`} className={`seg${view === v ? ' on' : ''}`} selected={view === v} onEnter={() => fadeSwap(() => { setView(v); setEditing(false); })} testId={`sports-view-${v}`}>
                {v === 'leagues' ? 'Leagues' : 'Recording'}
              </Focusable>
            ))}
          </FocusSection>
        )}
        {view === 'leagues' && <FocusSection focusKey="SPORTS-tools" className="sp-tools" row>
          <Focusable className={`chip icon lr-reorder-chip${editing ? ' on' : ''}`} onEnter={() => setEditing(!editing)} testId="lr-edit" selected={editing} label={editing ? 'Done editing' : 'Edit leagues'} title={editing ? 'Done' : 'Edit leagues'}>
            <Icon name={editing ? 'check' : 'edit'} size={18} />
            <span className="sp-tool-label">{editing ? 'Done' : 'Edit'}</span>
          </Focusable>
        </FocusSection>}
      </div>
      {view === 'recording' ? <SportsRecording /> : <LeagueRows around={around.data} hide={settings.spoilerFree} editing={editing} setEditing={setEditing} v2 />}
    </div>
  );
}
