// The mini player (docked above the bottom bar / at the bottom of the screen) and the full Now Playing sheet:
// big cover with an ambient glow in its colour, scrubber, transport, lyrics (synced when the file has them), the queue, sleep timer.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MUSIC_API, type MusicLyrics } from '../../../shared/music';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Focusable, FocusSection } from '../nav/spatial';
import { fmtTime, music, useMusic } from './engine';
import { Bars, Cover, useAccent } from './ui';

function Scrub({ pos, dur, onSeek }: { pos: number; dur: number; onSeek: (s: number) => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const v = drag ?? pos;
  return (
    <div className="m-scrub">
      <span className="m-t">{fmtTime(v)}</span>
      <input type="range" min={0} max={Math.max(1, dur)} step={0.5} value={Math.min(v, dur || v)} aria-label="Seek" style={{ ['--p' as string]: `${dur ? (v / dur) * 100 : 0}%` }} onChange={(e) => setDrag(Number(e.target.value))} onPointerUp={() => { if (drag != null) onSeek(drag); setDrag(null); }} onKeyUp={() => { if (drag != null) onSeek(drag); setDrag(null); }} data-testid="music-scrub" />
      <span className="m-t">{fmtTime(dur)}</span>
    </div>
  );
}

function Transport({ big }: { big?: boolean }) {
  const m = useMusic();
  return (
    <div className={`m-transport${big ? ' big' : ''}`}>
      <button type="button" className={`m-icon${m.shuffle ? ' on' : ''}`} aria-label="Shuffle" aria-pressed={m.shuffle} onClick={() => music.setShuffle(!m.shuffle)}><Icon name="shuffle" size={big ? 22 : 18} /></button>
      <button type="button" className="m-icon" aria-label="Previous" onClick={() => music.prev()} data-testid="music-prev"><Icon name="prev" size={big ? 26 : 20} /></button>
      <button type="button" className="m-play" aria-label={m.playing ? 'Pause' : 'Play'} onClick={() => music.toggle()} data-testid="music-toggle">
        {m.loading && !m.playing ? <span className="m-spin" /> : <Icon name={m.playing ? 'pause' : 'play'} size={big ? 30 : 22} />}
      </button>
      <button type="button" className="m-icon" aria-label="Next" onClick={() => music.next()} data-testid="music-next"><Icon name="next" size={big ? 26 : 20} /></button>
      <button type="button" className={`m-icon${m.repeat !== 'off' ? ' on' : ''}`} aria-label={`Repeat ${m.repeat}`} onClick={() => music.cycleRepeat()}><Icon name={m.repeat === 'one' ? 'repeat1' : 'repeat'} size={big ? 22 : 18} /></button>
    </div>
  );
}

export function MiniPlayer() {
  const m = useMusic();
  const t = m.queue[m.index];
  const accent = useAccent(t?.art);
  const { source } = useApp();
  useEffect(() => {
    music.restore();
    music.onPlayed((id) => void source.musicApi(MUSIC_API.played, { method: 'POST', body: { id } }).catch(() => undefined));
  }, [source]);
  if (!t || m.open) return null;
  return (
    <div className="m-mini glass glass-dark" data-testid="music-mini" style={accent ? ({ ['--m-accent' as string]: accent } as React.CSSProperties) : undefined}>
      <div className="m-mini-bar" style={{ width: `${m.duration ? (m.position / m.duration) * 100 : 0}%` }} />
      <button type="button" className="m-mini-info" onClick={() => music.setOpen(true)} aria-label="Open player" data-testid="music-open">
        <Cover src={t.art} seed={t.album || t.title} className="m-mini-art" />
        <span className="m-row-text"><span className="m-row-title">{t.title}</span><span className="m-row-sub">{t.artist}</span></span>
      </button>
      <div className="m-mini-ctl">
        <button type="button" className="m-icon m-hide-s" aria-label="Previous" onClick={() => music.prev()}><Icon name="prev" size={20} /></button>
        <button type="button" className="m-play sm" aria-label={m.playing ? 'Pause' : 'Play'} onClick={() => music.toggle()}>{m.loading && !m.playing ? <span className="m-spin" /> : <Icon name={m.playing ? 'pause' : 'play'} size={20} />}</button>
        <button type="button" className="m-icon" aria-label="Next" onClick={() => music.next()}><Icon name="next" size={20} /></button>
      </div>
    </div>
  );
}

type Tab = 'lyrics' | 'queue';
export function NowPlaying() {
  const m = useMusic();
  const { source } = useApp();
  const nav = useNavigate();
  const t = m.queue[m.index];
  const accent = useAccent(t?.art);
  const [tab, setTab] = useState<Tab>('queue');
  const [lyr, setLyr] = useState<MusicLyrics | null>(null);
  const [sleep, setSleep] = useState(false);
  const lineRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!t || !m.open) return;
    let live = true;
    setLyr(null);
    void source.musicApi<MusicLyrics>(MUSIC_API.lyrics(t.id)).then((l) => live && setLyr(l)).catch(() => live && setLyr({ synced: false, lines: [] }));
    return () => { live = false; };
  }, [t?.id, m.open, source]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!m.open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') music.setOpen(false); };
    document.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, [m.open]);
  const cur = lyr?.synced ? lyr.lines.reduce((n, l, i) => ((l.t ?? 0) <= m.position + 0.3 ? i : n), 0) : -1;
  useEffect(() => lineRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), [cur]);
  if (!t || !m.open) return null;
  return (
    <div className="m-full" role="dialog" aria-modal="true" aria-label="Now playing" data-testid="music-full" style={accent ? ({ ['--m-accent' as string]: accent } as React.CSSProperties) : undefined}>
      <div className="m-full-glow" aria-hidden="true" />
      <header className="m-full-top">
        <button type="button" className="icon-btn glass" aria-label="Close player" onClick={() => music.setOpen(false)} data-testid="music-close"><Icon name="chevronDown" size={22} /></button>
        <span className="m-full-ctx">{m.context ? `Playing from ${m.context}` : 'Now playing'}</span>
        <button type="button" className={`icon-btn glass${m.sleepAt ? ' on' : ''}`} aria-label="Sleep timer" onClick={() => setSleep(!sleep)}><Icon name="timer" size={20} /></button>
      </header>
      {sleep && (
        <div className="m-sleep glass glass-dark" role="menu">
          {[15, 30, 45, 60].map((n) => <button key={n} type="button" role="menuitem" onClick={() => { music.setSleep(n); setSleep(false); }}>{n} min</button>)}
          <button type="button" role="menuitem" onClick={() => { music.setSleep(null); setSleep(false); }}>{m.sleepAt ? 'Turn off' : 'Cancel'}</button>
        </div>
      )}
      <div className="m-full-body">
        <section className="m-full-main">
          <Cover src={t.art} seed={t.album || t.title} className={`m-full-art${m.playing ? ' playing' : ''}`} />
          <div className="m-full-title">
            <div>
              <h2>{t.title}</h2>
              <p>
                {t.artistId ? <button type="button" className="m-link" onClick={() => { music.setOpen(false); nav(`/music/artist/${t.artistId}`); }}>{t.artist}</button> : t.artist}
                {t.albumId && <> · <button type="button" className="m-link" onClick={() => { music.setOpen(false); nav(`/music/album/${t.albumId}`); }}>{t.album}</button></>}
              </p>
            </div>
            <button type="button" className={`m-icon${t.fav ? ' on' : ''}`} aria-label="Like" onClick={() => { const on = !t.fav; music.setFav(t.id, on); void source.musicApi(MUSIC_API.fav, { method: 'POST', body: { id: t.id, on } }).catch(() => music.setFav(t.id, !on)); }}><Icon name="heart" size={22} style={t.fav ? { fill: 'currentColor' } : undefined} /></button>
          </div>
          <Scrub pos={m.position} dur={m.duration || t.durationSec} onSeek={music.seek} />
          <Transport big />
          <div className="m-vol">
            <button type="button" className="m-icon" aria-label={m.muted ? 'Unmute' : 'Mute'} onClick={() => music.toggleMute()}><Icon name={m.muted || !m.volume ? 'mute' : 'audio'} size={18} /></button>
            <input type="range" min={0} max={1} step={0.02} value={m.muted ? 0 : m.volume} onChange={(e) => music.setVolume(Number(e.target.value))} aria-label="Volume" style={{ ['--p' as string]: `${(m.muted ? 0 : m.volume) * 100}%` }} />
            {t.codec && <span className="m-codec">{t.codec.toUpperCase()}{t.bitrateKbps ? ` · ${t.bitrateKbps} kbps` : ''}</span>}
          </div>
          {m.error && <p className="m-err" role="alert">{m.error}</p>}
        </section>
        <section className="m-full-side">
          <FocusSection focusKey="MFULL-tabs" className="m-tabs sg-seg glass-seg" row>
            <Focusable className={`seg${tab === 'queue' ? ' on' : ''}`} onEnter={() => setTab('queue')} selected={tab === 'queue'}><Icon name="queue" size={16} /> Up next</Focusable>
            <Focusable className={`seg${tab === 'lyrics' ? ' on' : ''}`} onEnter={() => setTab('lyrics')} selected={tab === 'lyrics'}><Icon name="lyrics" size={16} /> Lyrics</Focusable>
          </FocusSection>
          {tab === 'lyrics' ? (
            <div className="m-lyrics" data-testid="music-lyrics">
              {!lyr ? <p className="muted">Loading…</p> : !lyr.lines.length ? <p className="muted">No lyrics for this song.</p> : lyr.lines.map((l, i) => (
                <p key={i} ref={i === cur ? lineRef : undefined} className={i === cur ? 'now' : i < cur ? 'past' : ''} onClick={() => l.t != null && music.seek(l.t)}>{l.text || '♪'}</p>
              ))}
            </div>
          ) : (
            <ol className="m-queue" data-testid="music-queue">
              {m.queue.map((q, i) => (
                <li key={`${q.id}-${i}`} className={i === m.index ? 'here' : i < m.index ? 'done' : ''}>
                  <button type="button" className="m-q-main" onClick={() => music.jump(i)}>
                    <span className="m-num">{i === m.index ? <Bars on={m.playing} /> : i + 1}</span>
                    <Cover src={q.art} seed={q.album || q.title} className="m-row-art" />
                    <span className="m-row-text"><span className="m-row-title">{q.title}</span><span className="m-row-sub">{q.artist}</span></span>
                    <span className="m-row-time">{fmtTime(q.durationSec)}</span>
                  </button>
                  {i !== m.index && <button type="button" className="m-icon" aria-label="Remove from queue" onClick={() => music.removeAt(i)}><Icon name="close" size={16} /></button>}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
