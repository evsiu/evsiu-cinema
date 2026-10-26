// Smaller pages: Genre, My List, Sports, Live guide.
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { proc } from '../art/procedural';
import { RowView, TitleGrid } from '../components/cards';
import { Icon } from '../components/Icon';
import { Art, AvailabilityMark, ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { pageKeys } from '../data/pages';
import { SportsHub } from './sportsHub';
import { multiviewIdFor, sportsEventAction } from '../../../shared/live/guide';
import type { SportsEvent } from '../../../shared/types';

export function GenrePage() {
  const { id } = useParams();
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.getGenre(id!), [id], `genre:${id}`);
  useInitialFocus(data?.rows[0] ? `ROW-${data.rows[0].id}-0` : null, [id, !!data]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  return (
    <div className="page genre-page" data-testid="genre-page">
      <header className="genre-head">
        <Art image={proc(data.genre.seed, data.genre.name, 'backdrop')} className="genre-bg" eager />
        <div className="scrim-bottom" />
        <h1 className="page-title">{data.genre.name}</h1>
      </header>
      <div className="rows">
        {data.rows.map((r, i) => (
          <RowView key={r.id} row={r} index={i} />
        ))}
      </div>
    </div>
  );
}

export function MyListPage() {
  const { source, profile } = useApp();
  const { data, error, reload } = useData(() => source.getMyList(), [profile?.id], pageKeys.mylist());
  useInitialFocus(data?.length ? 'MYLIST-0' : null, [!!data]);
  return (
    <div className="page mylist-page" data-testid="mylist-page">
      <h1 className="page-title">My List</h1>
      <p className="muted page-sub">Titles on your NAS are saved as Jellyfin favorites; on-demand titles go to your Seerr watchlist.</p>
      {data ? <TitleGrid items={data} focusPrefix="MYLIST" empty="Add titles with + and they will wait for you here." /> : error ? <ErrorNote error={error} retry={reload} /> : <Spinner />}
    </div>
  );
}

export function SportsPage() {
  const { source, settings, setSettings, toast } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getSports(), [], pageKeys.sports());
  useInitialFocus(data?.length ? 'SPORT-0' : null, [!!data]);
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  // a live game tunes its channel, a recording plays, a fixture that isn't on the NAS says when it airs (no 400/409)
  const open = (e: SportsEvent) => {
    const a = sportsEventAction(e);
    if (a.kind === 'channel') nav(`/play/${encodeURIComponent(a.channelId)}?channel=1`);
    else if (a.kind === 'play') nav(`/play/${encodeURIComponent(a.titleId)}?event=1`);
    else toast(a.message, 'info');
  };
  // Multiview plays channel ids for live games and title ids for recordings — never a Sportarr fixture id
  const mvIds = [...new Set(data.filter((e) => e.status !== 'upcoming').map((e) => multiviewIdFor(e)).filter((x): x is string => !!x))];
  const groups = [
    { k: 'live', label: 'Live now' },
    { k: 'upcoming', label: 'Upcoming' },
    { k: 'replay', label: 'Replays' },
  ];
  let idx = 0;
  return (
    <div className="page sports-page" data-testid="sports-page">
      <div className="sp-titlebar">
        <h1 className="page-title">Sports</h1>
        <FocusSection focusKey="SPORTS-tools" className="sp-tools" row>
          <Focusable className="chip icon" onEnter={() => setSettings({ ...settings, spoilerFree: !settings.spoilerFree })} testId="spoiler-toggle" selected={!settings.spoilerFree} label={settings.spoilerFree ? 'Scores hidden. Show scores' : 'Scores shown. Hide scores'} title={settings.spoilerFree ? 'Scores hidden' : 'Scores shown'}>
            <Icon name="eye" size={18} />
            <span className="sp-tool-label">{settings.spoilerFree ? 'Scores hidden' : 'Scores shown'}</span>
          </Focusable>
          {mvIds.length > 1 && (
            <Focusable className="chip icon" onEnter={() => nav(`/multiview?ids=${mvIds.map(encodeURIComponent).join(',')}`)} testId="multiview-open" label="Multiview" title="Multiview">
              <Icon name="grid4" size={18} />
              <span className="sp-tool-label">Multiview</span>
            </Focusable>
          )}
        </FocusSection>
      </div>
      <SportsHub />
      {!!data.length && <h2 className="row-title sg-lib-title">From your library</h2>}
      {groups.map((g) => {
        const items = data.filter((e) => e.status === g.k);
        if (!items.length) return null;
        return (
          <FocusSection key={g.k} focusKey={`SPORTS-${g.k}`} className="row" row>
            <div className="row-head">
              <h2 className="row-title">{g.label}</h2>
            </div>
            <div className="row-track">
              {items.map((e) => {
                const i = idx++;
                return (
                  <Focusable key={e.id} as="div" focusKey={`SPORT-${i}`} className="card land-card event-card" onEnter={() => open(e)} testId={`event-${e.id}`}>
                    <div className="card-art land">
                      <Art image={e.art} />
                      <div className="land-scrim" />
                      {e.status === 'live' && <span className="live-pill">LIVE</span>}
                    </div>
                    <div className="card-meta">
                      <span className="card-caption">{e.league}</span>
                      <span className="card-title">{e.title}</span>
                      <span className="card-caption">
                        {new Date(e.startsAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                      </span>
                      {e.channel && (
                        <span className={`card-caption live-link${e.channel.live ? ' on' : ''}`} data-testid={`event-channel-${e.id}`}>
                          {e.channel.live ? '● Live on' : 'Airs on'} {e.channel.number} · {e.channel.name}
                        </span>
                      )}
                      {e.score && (
                        <span className={`card-caption score${settings.spoilerFree ? ' hidden' : ''}`} data-testid={`score-${e.id}`}>
                          {settings.spoilerFree ? 'Score hidden' : e.score}
                        </span>
                      )}
                      <AvailabilityMark a={e.availability} compact />
                    </div>
                  </Focusable>
                );
              })}
            </div>
          </FocusSection>
        );
      })}
    </div>
  );
}

