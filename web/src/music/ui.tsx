// Shared pieces of the Music tab: covers, track rows, shelves, cards.
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { MusicAlbum, MusicArtist, MusicPlaylist, MusicTrack } from '../../../shared/music';
import { Icon } from '../components/Icon';
import { Focusable, FocusSection } from '../nav/spatial';
import { fmtTime, music, useMusic } from './engine';

const hue = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 11);
/** a cover: the picture, or a quiet gradient disc made from the title when there is none */
export function Cover({ src, seed, round, className = '' }: { src?: string; seed: string; round?: boolean; className?: string }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  const h = hue(seed);
  return (
    <span className={`m-cover${round ? ' round' : ''} ${className}`} style={{ background: `linear-gradient(135deg, hsl(${h} 45% 34%), hsl(${(h + 50) % 360} 40% 18%))` }}>
      {src && !bad ? <img src={src} alt="" loading="lazy" draggable={false} onError={() => setBad(true)} /> : <Icon name={round ? 'people' : 'disc'} size={28} />}
    </span>
  );
}

const ACCENTS = new Map<string, string>();
/** the cover's dominant colour (an average of its lit pixels), for the ambient glow of the page / player */
export function useAccent(src?: string): string {
  const [c, setC] = useState(() => (src && ACCENTS.get(src)) || '');
  useEffect(() => {
    if (!src) return setC('');
    const hit = ACCENTS.get(src);
    if (hit) return setC(hit);
    let live = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 12;
        const x = cv.getContext('2d')!;
        x.drawImage(img, 0, 0, 12, 12);
        const d = x.getImageData(0, 0, 12, 12).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i]!, d[i + 1]!, d[i + 2]!), mn = Math.min(d[i]!, d[i + 1]!, d[i + 2]!);
          const w = 0.15 + (mx - mn) / 255; // saturated pixels count more than grey ones
          r += d[i]! * w; g += d[i + 1]! * w; b += d[i + 2]! * w; n += w;
        }
        const col = `${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)}`;
        ACCENTS.set(src, col);
        if (live) setC(col);
      } catch { /* tainted canvas: no accent */ }
    };
    img.src = src;
    return () => { live = false; };
  }, [src]);
  return c;
}

export function Bars({ on }: { on: boolean }) {
  return <span className={`m-bars${on ? ' on' : ''}`} aria-hidden="true"><i /><i /><i /><i /></span>;
}

export const sum = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;
export function longTime(sec: number) {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`;
}

export function toggleFav(call: (path: string, init: { method: 'POST'; body: unknown }) => Promise<unknown>, t: MusicTrack, on: boolean) {
  return call('/api/music/fav', { method: 'POST', body: { id: t.id, on } });
}

/** a song row: tap plays the list from here; the heart likes; the + puts it in the queue */
export function TrackRow({ t, list, index, context, fav, onFav, showArt = true, showAlbum = true, numbered, fk }: { t: MusicTrack; list: MusicTrack[]; index: number; context: string; fav: boolean; onFav: (t: MusicTrack, on: boolean) => void; showArt?: boolean; showAlbum?: boolean; numbered?: boolean; fk: string }) {
  const m = useMusic();
  const nav = useNavigate();
  const here = m.queue[m.index]?.id === t.id;
  return (
    <div className={`m-row${here ? ' here' : ''}`} data-testid="music-track">
      <Focusable focusKey={fk} className="m-row-main" onEnter={() => (here ? music.toggle() : music.playList(list, index, context))} label={`${t.title}, ${t.artist}`}>
        <span className="m-num">{here ? <Bars on={m.playing} /> : numbered ? t.trackNo ?? index + 1 : <Icon name="play" size={14} />}</span>
        {showArt && <Cover src={t.art} seed={t.album || t.title} className="m-row-art" />}
        <span className="m-row-text">
          <span className="m-row-title">{t.title}</span>
          <span className="m-row-sub">{t.artist}</span>
        </span>
        {showAlbum && <span className="m-row-album">{t.album}</span>}
        {t.codec && /flac|alac|wav/i.test(t.codec) && <span className="m-lossless" title="Lossless">Lossless</span>}
        <span className="m-row-time">{fmtTime(t.durationSec)}</span>
      </Focusable>
      <button type="button" className={`m-icon${fav ? ' on' : ''}`} aria-label={fav ? 'Unlike' : 'Like'} aria-pressed={fav} onClick={() => onFav(t, !fav)}>
        <Icon name="heart" size={18} style={fav ? { fill: 'currentColor' } : undefined} />
      </button>
      <button type="button" className="m-icon" aria-label="Play next" title="Play next" onClick={() => music.playNext(t)}>
        <Icon name="plus" size={18} />
      </button>
      {t.artistId && <button type="button" className="m-icon m-hide-s" aria-label="Go to artist" onClick={() => nav(`/music/artist/${t.artistId}`)}><Icon name="people" size={18} /></button>}
    </div>
  );
}

export function Shelf({ title, children, id, more }: { title: string; children: ReactNode; id: string; more?: () => void }) {
  return (
    <section className="m-shelf" data-testid={`music-shelf-${id}`}>
      <div className="m-shelf-head">
        <h2>{title}</h2>
        {more && <button type="button" className="m-link" onClick={more}>See all</button>}
      </div>
      <FocusSection focusKey={`MS-${id}`} className="m-shelf-row" row>{children}</FocusSection>
    </section>
  );
}

export function AlbumCard({ a, fk }: { a: MusicAlbum; fk: string }) {
  const nav = useNavigate();
  return (
    <Focusable focusKey={fk} className="m-card" onEnter={() => nav(`/music/album/${a.id}`)} label={`${a.title}, ${a.artist}`} testId="music-album">
      <Cover src={a.art} seed={a.title} />
      <span className="m-card-title">{a.title}</span>
      <span className="m-card-sub">{[a.year, a.artist].filter(Boolean).join(' · ')}</span>
    </Focusable>
  );
}
export function ArtistCard({ a, fk }: { a: MusicArtist; fk: string }) {
  const nav = useNavigate();
  return (
    <Focusable focusKey={fk} className="m-card m-artist" onEnter={() => nav(`/music/artist/${a.id}`)} label={a.name} testId="music-artist">
      <Cover src={a.art} seed={a.name} round />
      <span className="m-card-title">{a.name}</span>
      <span className="m-card-sub">Artist</span>
    </Focusable>
  );
}
export function PlaylistCard({ p, fk }: { p: MusicPlaylist; fk: string }) {
  const nav = useNavigate();
  return (
    <Focusable focusKey={fk} className="m-card" onEnter={() => nav(`/music/playlist/${p.id}`)} label={p.name} testId="music-playlist">
      <Cover src={p.art} seed={p.name} />
      <span className="m-card-title">{p.name}</span>
      <span className="m-card-sub">{sum(p.trackCount)}</span>
    </Focusable>
  );
}
/** a song as a square card (Jump back in / On repeat): tap plays the shelf from there */
export function SongCard({ t, list, i, context, fk }: { t: MusicTrack; list: MusicTrack[]; i: number; context: string; fk: string }) {
  return (
    <Focusable focusKey={fk} className="m-card" onEnter={() => music.playList(list, i, context)} label={`${t.title}, ${t.artist}`} testId="music-song">
      <Cover src={t.art} seed={t.album || t.title} />
      <span className="m-card-title">{t.title}</span>
      <span className="m-card-sub">{t.artist}</span>
    </Focusable>
  );
}
