// Smaller pages: Genre, My List, Sports, Live guide.
import { setMyListItems } from '../data/myList';
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { RowView, TitleGrid } from '../components/cards';
import { Icon } from '../components/Icon';
import { matchesAll, PageFind } from '../components/PageFind';
import { EmptyState, ErrorNote, Spinner } from '../components/ui';
import { TasteMap } from '../components/TasteMap';
import '../styles/taste-map.css';
import { narrowRows } from '../components/FindBand';
import { ListHead } from '../components/ListHead';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { pageKeys } from '../data/pages';
import { LeagueRows } from './sportsRows';
import { aroundLeagues, HubHeadlines, SkeletonHero, SkeletonRows, useAround } from './sportsLive';
import { LiveStage } from './sportsStage';
import { stageItems } from '../../../shared/sports-live';
import { isAiringSport } from '../../../shared/sports-timeline';
import { SportsWatch, useSportsWatch } from './sportsWatch';
import { SportsHome } from './sportsHome';
import '../styles/sports-b5.css';
import { SportsTimeline } from '../components/SportsTimeline';
import { multiviewIdFor } from '../../../shared/live/guide';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { usePageState, usePageStateOf } from '../nav/restore';
import { fadeSwap } from '../nav/pageFade';
import LiveDock from '../components/LiveDock';

export function GenrePage() {
  const { id } = useParams();
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.getGenre(id!), [id], `genre:${id}`);
  const [find, setFind] = usePageState('find', '', true);
  // the page opens on its search capsule: the title and the first row stay in view (a focused first card grows over its row's name)
  useInitialFocus(data ? 'GENRE-find' : null, [id, !!data]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  return (
    <div className="page genre-page list-page" data-testid="genre-page">
      {(() => {
        const rows = narrowRows({ hero: [], rows: data.rows }, find).rows;
        return (
          <>
            <ListHead title={data.genre.name}>
              <PageFind value={find} onChange={setFind} placeholder={`Search ${data.genre.name}`} focusKey="GENRE-find" testId="genre-find" global={!!find.trim() && !rows.length} />
            </ListHead>
            <div className="rows">
              {rows.map((r, i) => (
                <RowView key={r.id} row={r} index={i} />
              ))}
            </div>
          </>
        );
      })()}
    </div>
  );
}

export function MyListPage() {
  const { source, profile } = useApp();
  const { data, error, reload } = useData(() => source.getMyList(), [profile?.id], pageKeys.mylist());
  // the page's answer is the freshest copy of the list: every + / ✓ follows it
  useEffect(() => void (data && profile && setMyListItems(profile.id, data)), [data, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [find, setFind] = usePageState('find', '', true);
  // List / Map are views of the one My List page: page state (remembered on Back and a tab return), not an address of their own
  const [viewRaw, setView] = usePageStateOf<'list' | 'map'>('view', 'list', true);
  const view: 'list' | 'map' = viewRaw === 'map' ? 'map' : 'list';
  const choose = (v: 'list' | 'map') => fadeSwap(() => setView(v));
  const shown = data ? data.filter((t) => matchesAll(find, `${t.title} ${t.genres.join(' ')} ${t.year || ''}`)) : data;
  useInitialFocus(view === 'map' ? 'MAP-canvas' : data?.length ? (data.length > 6 ? 'MYLIST-FIND' : 'MYLIST-0') : null, [!!data, view]);
  return (
    <div className={`page mylist-page list-page${view === 'map' ? ' mylist-map' : ''}`} data-testid="mylist-page">
      <ListHead title="My List">
        <FocusSection focusKey="MYLIST-view" className="sg-seg glass-seg tm-views" row>
          {(['list', 'map'] as const).map((v) => (
            <Focusable key={v} focusKey={`MYLIST-view-${v}`} className={`seg${view === v ? ' on' : ''}`} selected={view === v} onEnter={() => choose(v)} testId={`mylist-view-${v}`}>
              {v === 'list' ? 'List' : 'Map'}
            </Focusable>
          ))}
        </FocusSection>
        {view === 'list' && data && data.length > 6 && <PageFind value={find} onChange={setFind} placeholder="Find in My List" focusKey="MYLIST-FIND" testId="mylist-find" />}
      </ListHead>
      {view === 'map' ? (
        <MapView />
      ) : shown ? (
        <TitleGrid items={shown} focusPrefix="MYLIST" empty={find ? `Nothing in My List matches “${find}”.` : 'Add titles with + and they will wait for you here.'} />
      ) : error ? (
        <ErrorNote error={error} retry={reload} />
      ) : (
        <Spinner />
      )}
    </div>
  );
}

/** My List > Map: asks again while the first map of a profile is still being worked out */
function MapView() {
  const { source, profile } = useApp();
  const [tries, setTries] = useState(0);
  const { data, error, reload } = useData(() => source.getTasteMap(), [profile?.id, tries], `mylist:map:${tries}`);
  useEffect(() => {
    if (!data || data.ready) return;
    const t = setTimeout(() => setTries((n) => n + 1), 3000);
    return () => clearTimeout(t);
  }, [data]);
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data || !data.ready) return <Spinner />;
  if (!data.nodes.length) return <EmptyState title="Watch or add a few titles and your map grows here." scene="list" testId="taste-map-empty" />;
  return <TasteMap data={data} />;
}

type View = 'home' | 'watch' | 'scores';

export function SportsPage() {
  const { source, version, settings, setSettings } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getSports(), [], pageKeys.sports());
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [version], 'live:guide:sports');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [version], 'live:recordings');
  const [find, setFind] = usePageState('find', '', true);
  const watch = useSportsWatch(guide.data, rec.data, data);
  // today's games across the big leagues: one fetch shared by the stage (live scores), the hero carousel and the directory
  const leagues = useMemo(() => aroundLeagues(settings.favoriteTeams), [settings.favoriteTeams]);
  const around = useAround(leagues);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  // the badge counts channels that are showing sport right now (a sports programme or a live event on them), not every channel in the sports group (that read as "94 live")
  // (shared/sports-timeline isAiringSport: the same test the rail's "N live" uses, so the tab and the rail never disagree)
  const liveNowCount = watch.onNow.filter((x) => isAiringSport(x.p)).length;
  const stage = useMemo(() => stageItems(watch.onNow, around.data ?? [], guide.data ?? [], favs), [watch.onNow, around.data, guide.data, favs]);
  // Watch opens first when there is something to watch (live now, recorded, scheduled); otherwise the scores
  const [reorder, setReorder] = useState(false);
  const [picked, setPicked] = useState<View | null>(() => {
    try {
      const v = sessionStorage.getItem('evsiu.sports.view');
      return v === 'home' || v === 'watch' || v === 'scores' ? v : null;
    } catch {
      return null;
    }
  });
  const loaded = !!data && !!guide.data && !!rec.data;
  const view: View = picked ?? 'home';
  const choose = (v: View) =>
    fadeSwap(() => {
      setPicked(v);
      setReorder(false);
      try {
        sessionStorage.setItem('evsiu.sports.view', v);
      } catch {
        /* private mode */
      }
    });
  useInitialFocus(loaded ? `SPORTS-view-${view}` : null, [loaded]);
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data)
    return (
      <div className="page sports-page sx2" data-testid="sports-page">
        <div className="sp-titlebar"><h1 className="page-title">Sports</h1></div>
        <div className="sx-pulse"><SkeletonHero /><SkeletonRows n={6} /></div>
      </div>
    );
  // Multiview plays channel ids for live games and title ids for recordings — never a Sportarr fixture id
  const mvIds = [...new Set([...data.filter((e) => e.status !== 'upcoming').map((e) => multiviewIdFor(e)).filter((x): x is string => !!x), ...watch.onNow.map((x) => x.c.id)])];
  return (
    <div className="page sports-page sx2" data-testid="sports-page">
      <LiveDock shortcut={false} />
      <div className="sp-titlebar">
        <h1 className="page-title">Sports</h1>
        <FocusSection focusKey="SPORTS-view" className="sg-seg glass-seg sp-views" row>
          {(['home', 'watch', 'scores'] as const).map((v) => (
            <Focusable key={v} focusKey={`SPORTS-view-${v}`} className={`seg${view === v ? ' on' : ''}`} selected={view === v} onEnter={() => choose(v)} testId={`sports-view-${v}`}>
              {v === 'watch' ? <>Watch{liveNowCount > 0 && <span className="sw-badge">{liveNowCount} live</span>}</> : v === 'home' ? 'Home' : 'Leagues'}
            </Focusable>
          ))}
        </FocusSection>
        <FocusSection focusKey="SPORTS-tools" className="sp-tools" row>
          <PageFind value={find} onChange={setFind} placeholder="Search games & channels" focusKey="SPORTS-find" testId="sports-find" scope="live" jumpAfterMs={0} tvOpens="live" />
          <Focusable className="chip icon" onEnter={() => setSettings({ ...settings, spoilerFree: !settings.spoilerFree })} testId="spoiler-toggle" selected={!settings.spoilerFree} label={settings.spoilerFree ? 'Scores hidden. Show scores' : 'Scores shown. Hide scores'} title={settings.spoilerFree ? 'Scores hidden' : 'Scores shown'}>
            <Icon name={settings.spoilerFree ? 'eyeOff' : 'eye'} size={18} />
            <span className="sp-tool-label">{settings.spoilerFree ? 'Scores hidden' : 'Scores shown'}</span>
          </Focusable>
          {view === 'scores' && (
            <Focusable className={`chip icon lr-reorder-chip${reorder ? ' on' : ''}`} onEnter={() => setReorder(!reorder)} testId="lr-reorder" selected={reorder} label={reorder ? 'Done reordering' : 'Reorder leagues'} title={reorder ? 'Done' : 'Reorder leagues'}>
              <Icon name={reorder ? 'check' : 'reorder'} size={18} />
              <span className="sp-tool-label">{reorder ? 'Done' : 'Reorder'}</span>
            </Focusable>
          )}
          {mvIds.length > 1 && (
            <Focusable className="chip icon" onEnter={() => nav(`/multiview?ids=${mvIds.slice(0, 4).map(encodeURIComponent).join(',')}`)} testId="multiview-open" label="Multiview" title="Multiview">
              <Icon name="grid4" size={18} />
              <span className="sp-tool-label">Multiview</span>
            </Focusable>
          )}
        </FocusSection>
      </div>
      {view === 'home' ? (
        <SportsHome around={around.data} hide={settings.spoilerFree} onWatch={() => choose('watch')} onLeagues={() => choose('scores')} />
      ) : view === 'watch' ? (
        <>
          <SportsTimeline channels={guide.data} rec={rec.data} chips previews={stage.length === 0} title="Timeline" reload={() => { guide.reload(); rec.reload(); }} idPrefix="HUB" />
          <LiveStage items={stage} hide={settings.spoilerFree} />
          <SportsWatch guide={guide.data} rec={rec.data} events={data} />
        </>
      ) : (
        <>
          <LeagueRows around={around.data} hide={settings.spoilerFree} editing={reorder} setEditing={setReorder} />
          <div className="s4-hubnews-wrap"><HubHeadlines leagues={leagues} /></div>
        </>
      )}
    </div>
  );
}

