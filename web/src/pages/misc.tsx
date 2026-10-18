// Smaller pages: Genre, My List, Sports, Live guide, Downloads.
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { proc } from '../art/procedural';
import { RowView, TitleGrid } from '../components/cards';
import { Icon } from '../components/Icon';
import { Art, AvailabilityMark, EmptyState, ErrorNote, ProgressBar, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { pageKeys } from '../data/pages';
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
      <h1 className="page-title">Sports</h1>
      <p className="muted page-sub">Events come from Sportarr leagues you follow. Replays and upcoming events play on demand.</p>
      <FocusSection focusKey="SPORTS-tools" className="page-tools" row>
        <Focusable className="chip" onEnter={() => setSettings({ ...settings, spoilerFree: !settings.spoilerFree })} testId="spoiler-toggle" selected={!settings.spoilerFree}>
          <Icon name="eye" size={16} /> Scores {settings.spoilerFree ? 'hidden' : 'shown'}
        </Focusable>
        {mvIds.length > 1 && (
          <Focusable
            className="chip"
            onEnter={() => nav(`/multiview?ids=${mvIds.map(encodeURIComponent).join(',')}`)}
            testId="multiview-open"
          >
            <Icon name="grid4" size={16} /> Multiview
          </Focusable>
        )}
      </FocusSection>
      {!data.length && <p className="empty">No sports on this profile.</p>}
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

export function DownloadsPage() {
  const { source } = useApp();
  const nav = useNavigate();
  // live mode has no offline downloader (FEATURES.md: known gap) — say what Get does instead of an empty list
  if (source.mode === 'live') {
    return (
      <div className="page downloads-page" data-testid="downloads-page">
        <h1 className="page-title">Downloads</h1>
        <EmptyState
          title="Offline downloads aren’t available here"
          body="Titles you Get are saved to your NAS and play from there — they show as Preparing, then Ready, on their own pages and in My List."
          primary={{ label: 'Open My List', onEnter: () => nav('/mylist'), testId: 'downloads-mylist' }}
          testId="downloads-live"
        />
      </div>
    );
  }
  return <DownloadsList />;
}

function DownloadsList() {
  const { source } = useApp();
  const nav = useNavigate();
  const [list, setList] = useState(source.getDownloads());
  useEffect(() => {
    const t = setInterval(() => setList([...source.getDownloads()]), 500);
    return () => clearInterval(t);
  }, [source]);
  useInitialFocus(list.length ? 'DL-0' : null, [list.length > 0]);
  return (
    <div className="page downloads-page" data-testid="downloads-page">
      <h1 className="page-title">Downloads</h1>
      <p className="muted page-sub">For phones and tablets: watch offline, progress syncs back when you reconnect.</p>
      {list.length === 0 && <EmptyState title="Nothing downloaded yet" body="On a phone or tablet, use the download button on a movie or episode to watch it offline." testId="downloads-empty" />}
      <FocusSection focusKey="DOWNLOADS" className="downloads">
        {list.map((d, i) => (
          <div key={d.titleId + (d.episodeId ?? '')} className="download">
            <Focusable as="div" focusKey={`DL-${i}`} className="download-main" onEnter={() => d.state === 'done' && nav(`/play/${d.titleId}${d.episodeId ? `?episode=${d.episodeId}` : ''}`)}>
              <span className="card-title">{d.label}</span>
              <span className="card-caption">
                {d.sizeMb} MB · {d.state === 'done' ? 'Downloaded' : d.state === 'queued' ? 'Queued' : `${Math.round(d.progress * 100)}%`}
              </span>
              {d.state !== 'done' && <ProgressBar value={d.progress} />}
            </Focusable>
            <Focusable className="btn btn-icon" label="Delete download" onEnter={() => (source.removeDownload(d.titleId, d.episodeId), setList([...source.getDownloads()]))}>
              <Icon name="trash" size={18} />
            </Focusable>
          </div>
        ))}
      </FocusSection>
      {list.some((d) => d.state === 'done') && <p className="muted">Downloaded titles stay playable offline.</p>}
    </div>
  );
}
