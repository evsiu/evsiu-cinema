// Sports v2 (Settings › Sports › Use Sports v2, off by default): the Sports tab is only the list of leagues with how many games are live,
// no Home / Watch / Leagues switch. Everything else is meant to grow out from the league rows; the v1 page (pages/misc.tsx) stays as it is.
import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { LeagueRows } from './sportsRows';
import { aroundLeagues, useAround } from './sportsLive';
import '../styles/sports-b5.css';
import '../styles/sports-v2-page.css';

export function SportsPageV2() {
  const { settings } = useApp();
  // today's games across the big leagues: the rows' live counts and next games (the same fetch v1's Leagues view reads)
  const leagues = useMemo(() => aroundLeagues(settings.favoriteTeams), [settings.favoriteTeams]);
  const around = useAround(leagues);
  // Edit: reorder the rows, and remove or add leagues
  const [editing, setEditing] = useState(false);
  useInitialFocus('LR-list');
  return (
    <div className="page sports-page sx2 sports-v2" data-testid="sports-page">
      <div className="sp-titlebar">
        <h1 className="page-title">Sports</h1>
        <FocusSection focusKey="SPORTS-tools" className="sp-tools" row>
          <Focusable className={`chip icon lr-reorder-chip${editing ? ' on' : ''}`} onEnter={() => setEditing(!editing)} testId="lr-edit" selected={editing} label={editing ? 'Done editing' : 'Edit leagues'} title={editing ? 'Done' : 'Edit leagues'}>
            <Icon name={editing ? 'check' : 'edit'} size={18} />
            <span className="sp-tool-label">{editing ? 'Done' : 'Edit'}</span>
          </Focusable>
        </FocusSection>
      </div>
      <LeagueRows around={around.data} hide={settings.spoilerFree} editing={editing} setEditing={setEditing} v2 />
    </div>
  );
}
