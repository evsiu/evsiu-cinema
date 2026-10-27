// The Music tab: Home · Albums · Artists · Songs · Playlists, search, and the album / artist / playlist pages.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams, useLocation } from 'react-router-dom';
import { MUSIC_API, type MusicAlbum, type MusicAlbumPage, type MusicArtist, type MusicArtistPage, type MusicHome, type MusicPlaylist, type MusicPlaylistPage, type MusicSearch, type MusicTrack } from '../../../shared/music';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { music } from '../music/engine';
import { AlbumCard, ArtistCard, Cover, PlaylistCard, Shelf, SongCard, TrackRow, longTime, sum, useAccent } from '../music/ui';
import '../styles/music.css';

const SECTIONS = [
  { path: '/music', label: 'Home' },
  { path: '/music/albums', label: 'Albums' },
  { path: '/music/artists', label: 'Artists' },
  { path: '/music/songs', label: 'Songs' },
  { path: '/music/playlists', label: 'Playlists' },
];

/** favourites live in one place so every row and the player agree */
function useFavs() {
  const { source } = useApp();
  const [over, setOver] = useState<Record<string, boolean>>({});
  const isFav = (t: MusicTrack) => over[t.id] ?? t.fav;
  const toggle = (t: MusicTrack, on: boolean) => {
    setOver((o) => ({ ...o, [t.id]: on }));
    music.setFav(t.id, on);
    void source.musicApi(MUSIC_API.fav, { method: 'POST', body: { id: t.id, on } }).catch(() => (setOver((o) => ({ ...o, [t.id]: !on })), music.setFav(t.id, !on)));
  };
  return { isFav, toggle };
}

function Head({ title, sub }: { title: string; sub?: string }) {
  const nav = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState('');
  return (
    <header className="m-head">
      <div>
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      <FocusSection focusKey="MUSIC-nav" className="m-nav sg-seg glass-seg" row>
        {SECTIONS.map((s) => (
          <Focusable key={s.path} className={`seg${loc.pathname === s.path ? ' on' : ''}`} onEnter={() => nav(s.path)} selected={loc.pathname === s.path} testId={`music-tab-${s.label.toLowerCase()}`}>
            {s.label}
          </Focusable>
        ))}
      </FocusSection>
      <form className="m-search" role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav(`/music/search?q=${encodeURIComponent(q.trim())}`); }}>
        <Icon name="search" size={18} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Songs, albums, artists" aria-label="Search music" data-testid="music-search" enterKeyHint="search" />
      </form>
    </header>
  );
}

function Empty() {
  return (
    <div className="state-page empty-state" data-testid="music-empty">
      <span className="state-mark" aria-hidden="true" />
      <h2 className="state-title">No music on your NAS yet</h2>
      <p className="state-body">Add a Music library in Jellyfin pointing at your music folder (Dashboard → Libraries → Add → Music), let it scan, and it appears here.</p>
    </div>
  );
}

export function MusicHomePage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.musicApi<MusicHome>(MUSIC_API.home), [profile?.id]);
  useInitialFocus(data && !data.empty ? 'MUSIC-nav' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <div className="page"><Spinner label="Loading music" /></div>;
  return (
    <div className="page music-page" data-testid="page-music">
      <Head title="Music" sub={data.empty ? undefined : `${data.counts.albums} albums · ${data.counts.artists} artists${data.counts.songs ? ` · ${data.counts.songs} songs` : ''}`} />
      {data.empty ? <Empty /> : data.rows.map((r) => (
        <Shelf key={r.id} id={r.id} title={r.title} more={r.id === 'new' ? () => nav('/music/albums') : r.id === 'artists' ? () => nav('/music/artists') : r.id === 'playlists' ? () => nav('/music/playlists') : r.id === 'faves' ? () => nav('/music/songs?fav=1') : undefined}>
          {r.kind === 'albums' && r.albums!.map((a) => <AlbumCard key={a.id} a={a} fk={`MA-${r.id}-${a.id}`} />)}
          {r.kind === 'artists' && r.artists!.map((a) => <ArtistCard key={a.id} a={a} fk={`MR-${r.id}-${a.id}`} />)}
          {r.kind === 'playlists' && r.playlists!.map((p) => <PlaylistCard key={p.id} p={p} fk={`MP-${r.id}-${p.id}`} />)}
          {r.kind === 'tracks' && r.tracks!.map((t, i) => <SongCard key={t.id} t={t} list={r.tracks!} i={i} context={r.title} fk={`MT-${r.id}-${t.id}`} />)}
        </Shelf>
      ))}
    </div>
  );
}

export function MusicAlbumsPage() {
  const { source } = useApp();
  const [sort, setSort] = useState<'name' | 'added' | 'year' | 'artist'>('name');
  const { data, error, reload } = useData(() => source.musicApi<MusicAlbum[]>(`${MUSIC_API.albums}?sort=${sort}&limit=200`), [sort]);
  useInitialFocus(data ? 'MUSIC-nav' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  return (
    <div className="page music-page" data-testid="page-music-albums">
      <Head title="Albums" />
      <FocusSection focusKey="MUSIC-sort" className="m-sort" row>
        {(['name', 'artist', 'year', 'added'] as const).map((s) => (
          <Focusable key={s} className={`chip${sort === s ? ' on' : ''}`} onEnter={() => setSort(s)} selected={sort === s}>{{ name: 'A–Z', artist: 'Artist', year: 'Newest', added: 'Recently added' }[s]}</Focusable>
        ))}
      </FocusSection>
      {!data ? <Spinner label="Loading albums" /> : !data.length ? <Empty /> : <FocusSection focusKey="MUSIC-grid" className="m-grid">{data.map((a) => <AlbumCard key={a.id} a={a} fk={`MG-${a.id}`} />)}</FocusSection>}
    </div>
  );
}

export function MusicArtistsPage() {
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.musicApi<MusicArtist[]>(`${MUSIC_API.artists}?limit=300`), []);
  useInitialFocus(data ? 'MUSIC-nav' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  return (
    <div className="page music-page" data-testid="page-music-artists">
      <Head title="Artists" />
      {!data ? <Spinner label="Loading artists" /> : !data.length ? <Empty /> : <FocusSection focusKey="MUSIC-grid" className="m-grid">{data.map((a) => <ArtistCard key={a.id} a={a} fk={`MG-${a.id}`} />)}</FocusSection>}
    </div>
  );
}

export function MusicPlaylistsPage() {
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.musicApi<MusicPlaylist[]>(MUSIC_API.playlists), []);
  useInitialFocus(data ? 'MUSIC-nav' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  return (
    <div className="page music-page" data-testid="page-music-playlists">
      <Head title="Playlists" />
      {!data ? <Spinner label="Loading playlists" /> : !data.length ? <p className="muted">No playlists yet. Make one in Jellyfin and it shows up here.</p> : <FocusSection focusKey="MUSIC-grid" className="m-grid">{data.map((p) => <PlaylistCard key={p.id} p={p} fk={`MG-${p.id}`} />)}</FocusSection>}
    </div>
  );
}

function TrackList({ tracks, context, numbered, showAlbum = true, showArt = true }: { tracks: MusicTrack[]; context: string; numbered?: boolean; showAlbum?: boolean; showArt?: boolean }) {
  const { isFav, toggle } = useFavs();
  return (
    <FocusSection focusKey="MUSIC-tracks" className="m-tracks">
      {tracks.map((t, i) => <TrackRow key={`${t.id}-${i}`} t={t} list={tracks} index={i} context={context} fav={isFav(t)} onFav={toggle} numbered={numbered} showAlbum={showAlbum} showArt={showArt} fk={`MTR-${i}`} />)}
    </FocusSection>
  );
}

export function MusicSongsPage() {
  const { source } = useApp();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const fav = sp.get('fav') === '1';
  const [sort, setSort] = useState<'name' | 'plays' | 'added'>('name');
  const { data, error, reload } = useData(() => source.musicApi<MusicTrack[]>(`${MUSIC_API.songs}?sort=${sort}${fav ? '&fav=1' : ''}&limit=200`), [sort, fav]);
  useInitialFocus(data ? 'MUSIC-nav' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  return (
    <div className="page music-page" data-testid="page-music-songs">
      <Head title={fav ? 'Liked songs' : 'Songs'} />
      <FocusSection focusKey="MUSIC-sort" className="m-sort" row>
        <Focusable className={`chip${!fav ? ' on' : ''}`} onEnter={() => nav('/music/songs')}>All</Focusable>
        <Focusable className={`chip${fav ? ' on' : ''}`} onEnter={() => nav('/music/songs?fav=1')}>Liked</Focusable>
        {(['name', 'plays', 'added'] as const).map((s) => (
          <Focusable key={s} className={`chip${sort === s ? ' on' : ''}`} onEnter={() => setSort(s)} selected={sort === s}>{{ name: 'A–Z', plays: 'Most played', added: 'Recently added' }[s]}</Focusable>
        ))}
      </FocusSection>
      {!data ? <Spinner label="Loading songs" /> : !data.length ? <p className="muted">{fav ? 'Tap the heart on a song and it lands here.' : 'No songs yet.'}</p> : <TrackList tracks={data} context={fav ? 'Liked songs' : 'Songs'} />}
    </div>
  );
}

export function MusicSearchPage() {
  const { source } = useApp();
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '';
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const { data, error } = useData(() => source.musicApi<MusicSearch>(`${MUSIC_API.search}?q=${encodeURIComponent(q)}`), [q]);
  useEffect(() => {
    const t = setTimeout(() => text !== q && setSp(text ? { q: text } : {}, { replace: true }), 300);
    return () => clearTimeout(t);
  }, [text, q, setSp]);
  const none = data && !data.tracks.length && !data.albums.length && !data.artists.length && !data.playlists.length;
  return (
    <div className="page music-page" data-testid="page-music-search">
      <header className="m-head">
        <h1 className="page-title">Search</h1>
        <label className="m-search wide"><Icon name="search" size={18} /><input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Songs, albums, artists, playlists" aria-label="Search music" data-testid="music-search-input" /></label>
      </header>
      {error && <ErrorNote error={error} />}
      {none && <p className="muted" data-testid="music-search-none">Nothing matches “{q}”.</p>}
      {data && !!data.artists.length && <Shelf id="s-artists" title="Artists">{data.artists.map((a) => <ArtistCard key={a.id} a={a} fk={`SA-${a.id}`} />)}</Shelf>}
      {data && !!data.albums.length && <Shelf id="s-albums" title="Albums">{data.albums.map((a) => <AlbumCard key={a.id} a={a} fk={`SB-${a.id}`} />)}</Shelf>}
      {data && !!data.playlists.length && <Shelf id="s-pl" title="Playlists">{data.playlists.map((p) => <PlaylistCard key={p.id} p={p} fk={`SP-${p.id}`} />)}</Shelf>}
      {data && !!data.tracks.length && <section className="m-shelf"><div className="m-shelf-head"><h2>Songs</h2></div><TrackList tracks={data.tracks} context={`Search · ${q}`} /></section>}
    </div>
  );
}

/** the big top of an album / artist / playlist page, glowing in the cover's colour */
function Hero({ art, seed, round, kicker, title, meta, children, onPlay, onShuffle, onRadio }: { art?: string; seed: string; round?: boolean; kicker: string; title: string; meta?: string; children?: React.ReactNode; onPlay: () => void; onShuffle: () => void; onRadio?: () => void }) {
  const accent = useAccent(art);
  const nav = useNavigate();
  return (
    <section className="m-hero" style={accent ? ({ ['--m-accent' as string]: accent } as React.CSSProperties) : undefined}>
      <button type="button" className="m-back icon-btn glass" aria-label="Back" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/music'))}><Icon name="back" size={20} /></button>
      <Cover src={art} seed={seed} round={round} className="m-hero-art" />
      <div className="m-hero-text">
        <span className="m-kicker">{kicker}</span>
        <h1 className="m-hero-title">{title}</h1>
        {meta && <p className="m-hero-meta">{meta}</p>}
        {children}
        <FocusSection focusKey="MHERO-actions" className="m-hero-actions" row>
          <Focusable focusKey="MHERO-play" className="btn btn-capsule btn-solid" onEnter={onPlay} testId="music-play"><Icon name="play" size={18} /> Play</Focusable>
          <Focusable focusKey="MHERO-shuffle" className="btn btn-pill" onEnter={onShuffle} testId="music-shuffle"><Icon name="shuffle" size={18} /> Shuffle</Focusable>
          {onRadio && <Focusable focusKey="MHERO-radio" className="btn btn-pill" onEnter={onRadio} testId="music-radio"><Icon name="bars" size={18} /> Radio</Focusable>}
        </FocusSection>
      </div>
    </section>
  );
}

export function MusicAlbumPage() {
  const { id = '' } = useParams();
  const { source } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.musicApi<MusicAlbumPage>(MUSIC_API.album(id)), [id]);
  useInitialFocus(data ? 'MHERO-play' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <div className="page"><Spinner label="Loading album" /></div>;
  const { album: a, tracks } = data;
  const radio = async () => music.playList(await source.musicApi<MusicTrack[]>(MUSIC_API.mix(a.id)), 0, `${a.title} radio`);
  const discs = new Set(tracks.map((t) => t.disc ?? 1)).size;
  return (
    <div className="page music-page" data-testid="page-music-album">
      <Hero art={a.art} seed={a.title} kicker="Album" title={a.title} meta={[a.year, sum(tracks.length), longTime(tracks.reduce((n, t) => n + t.durationSec, 0))].filter(Boolean).join(' · ')} onPlay={() => music.playList(tracks, 0, `Album · ${a.title}`)} onShuffle={() => music.playList(tracks, 0, `Album · ${a.title}`, { shuffle: true })} onRadio={() => void radio()}>
        {a.artistId && <button type="button" className="m-link strong" onClick={() => nav(`/music/artist/${a.artistId}`)}>{a.artist}</button>}
      </Hero>
      {discs > 1 && <p className="muted">{discs} discs</p>}
      <TrackList tracks={tracks} context={`Album · ${a.title}`} numbered showAlbum={false} showArt={false} />
    </div>
  );
}

export function MusicPlaylistPage() {
  const { id = '' } = useParams();
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.musicApi<MusicPlaylistPage>(MUSIC_API.playlist(id)), [id]);
  useInitialFocus(data ? 'MHERO-play' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <div className="page"><Spinner label="Loading playlist" /></div>;
  const { playlist: p, tracks } = data;
  return (
    <div className="page music-page" data-testid="page-music-playlist">
      <Hero art={p.art} seed={p.name} kicker="Playlist" title={p.name} meta={`${sum(tracks.length)} · ${longTime(tracks.reduce((n, t) => n + t.durationSec, 0))}`} onPlay={() => music.playList(tracks, 0, `Playlist · ${p.name}`)} onShuffle={() => music.playList(tracks, 0, `Playlist · ${p.name}`, { shuffle: true })} />
      <TrackList tracks={tracks} context={`Playlist · ${p.name}`} />
    </div>
  );
}

export function MusicArtistPage() {
  const { id = '' } = useParams();
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.musicApi<MusicArtistPage>(MUSIC_API.artist(id)), [id]);
  useInitialFocus(data ? 'MHERO-play' : null, [data === undefined]);
  const [more, setMore] = useState(false);
  const all = useMemo(() => data?.top ?? [], [data]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <div className="page"><Spinner label="Loading artist" /></div>;
  const { artist: a } = data;
  const radio = async () => music.playList(await source.musicApi<MusicTrack[]>(MUSIC_API.mix(a.id)), 0, `${a.name} radio`);
  const albums = data.albums.filter((x) => x.trackCount > 1 || data.albums.length < 4);
  return (
    <div className="page music-page" data-testid="page-music-artist">
      <Hero art={a.art} seed={a.name} round kicker="Artist" title={a.name} meta={`${data.albums.length} ${data.albums.length === 1 ? 'album' : 'albums'}`} onPlay={() => music.playList(all, 0, a.name)} onShuffle={() => music.playList(all, 0, a.name, { shuffle: true })} onRadio={() => void radio()} />
      {!!all.length && <section className="m-shelf"><div className="m-shelf-head"><h2>Popular</h2></div><TrackList tracks={all} context={a.name} showAlbum /></section>}
      {!!albums.length && <Shelf id="a-albums" title="Albums">{albums.map((x) => <AlbumCard key={x.id} a={x} fk={`AA-${x.id}`} />)}</Shelf>}
      {data.overview && (
        <section className="m-about"><h2>About</h2><p className={more ? '' : 'clamp'}>{data.overview.replace(/<[^>]+>/g, '')}</p><button type="button" className="m-link" onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</button></section>
      )}
      {!!data.similar.length && <Shelf id="a-similar" title="Fans also like">{data.similar.map((x) => <ArtistCard key={x.id} a={x} fk={`AS-${x.id}`} />)}</Shelf>}
    </div>
  );
}
